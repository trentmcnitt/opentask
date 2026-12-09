/**
 * TARGET ON A SELECTION IS A PICK, AND MOVING AN UPCOMING TARGET ASKS FIRST
 * (Trent, 2026-12-09; RULE SEL-MOVE-ASK, `src/lib/defer-selection.ts`).
 *
 * Two tasks with targets still ahead — one already at the time picked, one
 * later than it — are selected on the dashboard, and the selection bar's
 * Target → Tomorrow is pressed. Before 12-09 that went through Defer and came
 * back "Nothing to defer: 2 already later". Now a confirmation lists the move
 * ("… → tomorrow 8:30 AM (earlier)") and notes the one already there; while
 * it is open the page's keys (Backspace, Cmd+A, Cmd+Z) do nothing; Move sends
 * one pick — `bulk/snooze` with `include_task_ids` and no `source` — for the
 * moving task only, and the toast says "Targeted 1 task · 1 moved earlier · 1
 * already there", with Undo. Cancel sends nothing and keeps the selection.
 *
 * THE CLOCKS ARE PINNED (`pinClocks`, the browser's Date fixed): "Tomorrow"
 * is worked out in the browser at the press, and the spec works the same
 * instant out from the same pin (`computeSnoozeTime`), so the task "already
 * there" is exactly there. The pin is the most recent 10:30 at or before real
 * now. The other task's target is two OpenTask days on, so every choice is
 * earlier than it and still today or later. Unique titles; trashed after.
 */

import {
  test,
  expect,
  cmdClickRow,
  uniqueTitle,
  waitForPrefsLoaded,
  withPreferences,
  mostRecent,
  pinClocks,
  unpinClocks,
  serverDayStart,
} from './fixtures'
import type { Page } from '@playwright/test'
import { DateTime } from 'luxon'
import { addDays, openTaskDayOf } from '@/lib/opentask-day'
import { computeSnoozeTime } from '@/lib/snooze'

const TZ = process.env.E2E_TZ || 'America/Chicago'
const PIN = mostRecent(10, 30, TZ)

const row = (page: Page, id: number) => page.locator(`#task-row-${id}`)
const bar = (page: Page) => page.locator('[data-selection-sheet]')
const confirm = (page: Page) => page.locator('[data-move-confirm]')
const millis = (iso: string | null) => (iso ? DateTime.fromISO(iso).toMillis() : null)

async function createTask(page: Page, title: string, due_at: string): Promise<number> {
  const res = await page.request.post('/api/tasks', { data: { title, priority: 1, due_at } })
  expect(res.ok(), await res.text()).toBeTruthy()
  return (await res.json()).data.id as number
}

async function dueAt(page: Page, id: number): Promise<string | null> {
  const res = await page.request.get(`/api/tasks/${id}`)
  return (await res.json()).data.due_at as string | null
}

interface Probes {
  /** Targeted exactly where "Tomorrow" lands: a no-op, noted. */
  there: number
  /** Targeted two days on at noon: moves earlier, listed. */
  later: number
  /** Where "Tomorrow" lands (ISO). */
  tomorrow: string
  laterDue: string
}

async function withProbes(page: Page, body: (p: Probes) => Promise<void>) {
  await pinClocks(page, PIN, { browser: 'fixed' })
  const ids: number[] = []
  try {
    const prefs = (await (await page.request.get('/api/user/preferences')).json()).data as {
      morning_time: string
    }
    const dayStart = await serverDayStart(page)
    const tomorrow = computeSnoozeTime(
      'tomorrow',
      TZ,
      prefs.morning_time,
      dayStart,
      [],
      PIN.toJSDate(),
    )
    const day2 = addDays(openTaskDayOf(PIN.toJSDate(), TZ, dayStart), 2)
    const laterDue = DateTime.fromISO(`${day2}T12:00`, { zone: TZ }).toUTC().toISO()!
    const there = await createTask(page, uniqueTitle('Call the plumber'), tomorrow)
    ids.push(there)
    const later = await createTask(page, uniqueTitle('Renew the parking permit'), laterDue)
    ids.push(later)
    await withPreferences(page, { default_grouping: 'unified' }, async () => {
      await waitForPrefsLoaded(page, () => page.goto('/'), row(page, later))
      await body({ there, later, tomorrow, laterDue })
    })
  } finally {
    if (ids.length > 0) await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
    await unpinClocks(page.request)
  }
}

/** Select both, then the bar's Target → Tomorrow. */
async function targetTomorrow(page: Page, p: Probes) {
  await cmdClickRow(row(page, p.there))
  await cmdClickRow(row(page, p.later))
  await expect(bar(page)).toContainText('2 selected')
  await targetAgain(page)
}

/** The bar's Target → Tomorrow, on the selection as it is. */
async function targetAgain(page: Page) {
  await bar(page).locator('[data-bar-target]').click()
  // A dropdown on a desktop, a bottom sheet on a phone.
  const menu = page
    .getByRole('menu', { name: 'Target · 2 tasks options' })
    .or(page.getByRole('dialog', { name: 'Target · 2 tasks' }))
  await menu
    .getByRole('menuitem', { name: /^Tomorrow/ })
    .or(menu.getByRole('button', { name: /^Tomorrow/ }))
    .click()
}

/** Any write the page sends (a press, or a key, that must send nothing). */
function watchWrites(page: Page): string[] {
  const sent: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'POST') return
    const url = r.url()
    if (/\/api\/(tasks\/bulk\/|task-segments\/|undo|redo)/.test(url)) sent.push(url)
  })
  return sent
}

const isSnooze = (r: { url(): string; method(): string }) =>
  r.url().endsWith('/api/tasks/bulk/snooze') && r.method() === 'POST'

test.describe('Target on a selection', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('asks before moving an upcoming target; the page keys stay out; Move picks, with Undo', async ({
    authenticatedPage: page,
  }) => {
    await withProbes(page, async (p) => {
      const sent = watchWrites(page)
      await targetTomorrow(page, p)

      // The confirmation, before anything is sent.
      await expect(confirm(page)).toBeVisible()
      await expect(confirm(page)).toContainText('Move a target that hasn’t come yet?')
      const line = confirm(page).locator(`[data-move-line="${p.later}"]`)
      await expect(line).toContainText('Renew the parking permit')
      await expect(line).toContainText('→ tomorrow')
      await expect(line).toContainText('(earlier)')
      await expect(confirm(page).locator('[data-move-notes]')).toContainText(
        /Call the plumber .* is already at tomorrow/,
      )
      await expect(confirm(page).locator('[data-move-past-only]')).toHaveCount(0)
      await expect(confirm(page).locator('[data-move-all]')).toHaveText('Move 1')
      await page.screenshot({
        path: '.tmp/screens/selection-target-confirm-1280.png',
        animations: 'disabled',
      })

      // The page's shortcuts stay out while it is open: Backspace and Delete
      // would trash the selection behind it, Cmd+A select all, Cmd+Z undo.
      for (const key of ['Backspace', 'Delete', 'ControlOrMeta+a', 'ControlOrMeta+z']) {
        await page.keyboard.press(key)
      }
      await expect(confirm(page)).toBeVisible()
      await expect(bar(page)).toContainText('2 selected')
      expect(sent).toEqual([])
      for (const id of [p.there, p.later]) {
        const res = await page.request.get(`/api/tasks/${id}`)
        expect((await res.json()).data.deleted_at).toBeNull()
      }

      // Move: one pick, the documented one (bulk/snooze, include_task_ids,
      // no source) — for the moving task only: the one already there is not
      // sent, so "Move 1" and "Targeted 1" agree.
      const request = page.waitForRequest(isSnooze)
      const answered = page.waitForResponse((r) => isSnooze(r.request()))
      await confirm(page).locator('[data-move-all]').click()
      const body = (await request).postDataJSON() as {
        ids: number[]
        include_task_ids: number[]
        until: string
        source?: string
      }
      expect((await answered).ok()).toBeTruthy()
      expect(body.ids).toEqual([p.later])
      expect(body.include_task_ids).toEqual([p.later])
      expect(body.source).toBeUndefined()
      expect(millis(body.until)).toBe(millis(p.tomorrow))
      await expect(confirm(page)).toHaveCount(0)

      const toast = page.locator('[data-sonner-toast]').filter({ hasText: /^Targeted 1 task/ })
      await expect(toast).toContainText('Targeted 1 task · 1 moved earlier · 1 already there')
      expect(millis(await dueAt(page, p.later))).toBe(millis(p.tomorrow))
      expect(millis(await dueAt(page, p.there))).toBe(millis(p.tomorrow))
      await expect(bar(page)).toHaveCount(0)

      // One undo entry puts the earlier move back.
      await toast.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(async () => millis(await dueAt(page, p.later))).toBe(millis(p.laterDue))
    })
  })

  test('Cancel and Escape send nothing and keep the selection', async ({
    authenticatedPage: page,
  }) => {
    await withProbes(page, async (p) => {
      const sent = watchWrites(page)
      await targetTomorrow(page, p)
      await expect(confirm(page)).toBeVisible()
      await confirm(page).getByRole('button', { name: 'Cancel' }).click()
      await expect(confirm(page)).toHaveCount(0)
      await expect(bar(page)).toContainText('2 selected')
      expect(sent).toEqual([])

      // Escape cancels too: the dialog stops its keys from reaching the page,
      // never its own dismiss.
      await targetAgain(page)
      await expect(confirm(page)).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(confirm(page)).toHaveCount(0)
      await expect(bar(page)).toContainText('2 selected')
      expect(sent).toEqual([])
      expect(millis(await dueAt(page, p.later))).toBe(millis(p.laterDue))
    })
  })
})

test.describe('Target on a selection on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('the sheet gives way to the confirmation; Cancel leaves the page live, Move picks', async ({
    authenticatedPage: page,
  }) => {
    await withProbes(page, async (p) => {
      await targetTomorrow(page, p)
      await expect(confirm(page)).toBeVisible()
      await expect(confirm(page).locator('[data-move-all]')).toBeInViewport()
      await page.screenshot({
        path: '.tmp/screens/selection-target-confirm-375.png',
        animations: 'disabled',
      })
      await confirm(page).getByRole('button', { name: 'Cancel' }).click()
      await expect(confirm(page)).toHaveCount(0)
      await expect(bar(page)).toContainText('2 selected')

      // Still live: the bar's Target opens again, and Move picks.
      await targetAgain(page)
      await confirm(page).locator('[data-move-all]').click()
      const toast = page.locator('[data-sonner-toast]').filter({ hasText: /^Targeted 1 task/ })
      await expect(toast).toContainText('Targeted 1 task · 1 moved earlier')
      await expect.poll(async () => millis(await dueAt(page, p.later))).toBe(millis(p.tomorrow))
      await expect(bar(page)).toHaveCount(0)
    })
  })
})
