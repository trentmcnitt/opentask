/**
 * TARGET ON A SELECTION IS A PICK, AND MOVING AN UPCOMING TARGET ASKS FIRST
 * (Trent, 2026-12-09; RULE SEL-MOVE-ASK, `src/lib/defer-selection.ts`).
 *
 * Two tasks with targets still ahead — one already at the time picked, one
 * later than it — are selected on the dashboard, and the selection bar's
 * Target → Tomorrow is pressed. Before 12-09 that went through Defer and came
 * back "Nothing to defer: 2 already later". Now a confirmation lists the move
 * ("… → tomorrow 8:30 AM (earlier)") and notes the one already there; Move
 * sends one `target-today` pick for both, and the toast says "Targeted 2
 * tasks · 1 moved earlier", with Undo. Cancel sends nothing and keeps the
 * selection.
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

test.describe('Target on a selection', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('asks before moving an upcoming target; Move picks both, earlier included, with Undo', async ({
    authenticatedPage: page,
  }) => {
    await withProbes(page, async (p) => {
      const sent: string[] = []
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().includes('/api/tasks/bulk/')) sent.push(r.url())
        if (r.method() === 'POST' && r.url().includes('/api/task-segments/')) sent.push(r.url())
      })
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
      expect(sent).toEqual([])
      await page.screenshot({
        path: '.tmp/selection-target-confirm-1280.png',
        animations: 'disabled',
      })
      await page.setViewportSize({ width: 375, height: 812 })
      await expect(confirm(page).locator('[data-move-all]')).toBeInViewport()
      await page.screenshot({
        path: '.tmp/selection-target-confirm-375.png',
        animations: 'disabled',
      })
      await page.setViewportSize({ width: 1280, height: 800 })

      const request = page.waitForRequest(
        (r) => r.url().endsWith('/api/task-segments/target-today') && r.method() === 'POST',
      )
      const answered = page.waitForResponse(
        (r) =>
          r.url().endsWith('/api/task-segments/target-today') && r.request().method() === 'POST',
      )
      await confirm(page).locator('[data-move-all]').click()
      const body = (await request).postDataJSON() as { ids: number[]; at: string }
      expect((await answered).ok()).toBeTruthy()
      // One pick for both: the one already there too (the pick's stamps).
      expect([...body.ids].sort((a, b) => a - b)).toEqual([p.there, p.later].sort((a, b) => a - b))
      expect(millis(body.at)).toBe(millis(p.tomorrow))
      await expect(confirm(page)).toHaveCount(0)

      const toast = page.locator('[data-sonner-toast]').filter({ hasText: /^Targeted 2 tasks/ })
      await expect(toast).toContainText('Targeted 2 tasks · 1 moved earlier')
      expect(millis(await dueAt(page, p.later))).toBe(millis(p.tomorrow))
      expect(millis(await dueAt(page, p.there))).toBe(millis(p.tomorrow))
      await expect(bar(page)).toHaveCount(0)

      // One undo entry puts the earlier move back.
      await toast.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(async () => millis(await dueAt(page, p.later))).toBe(millis(p.laterDue))
    })
  })

  test('Cancel sends nothing and keeps the selection', async ({ authenticatedPage: page }) => {
    await withProbes(page, async (p) => {
      const sent: string[] = []
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().includes('/api/tasks/bulk/')) sent.push(r.url())
        if (r.method() === 'POST' && r.url().includes('/api/task-segments/')) sent.push(r.url())
      })
      await targetTomorrow(page, p)
      await expect(confirm(page)).toBeVisible()
      await confirm(page).getByRole('button', { name: 'Cancel' }).click()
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
      await confirm(page).getByRole('button', { name: 'Cancel' }).click()
      await expect(confirm(page)).toHaveCount(0)
      await expect(bar(page)).toContainText('2 selected')

      // Still live: the bar's Target opens again, and Move picks.
      await bar(page).locator('[data-bar-target]').click()
      const menu = page
        .getByRole('menu', { name: 'Target · 2 tasks options' })
        .or(page.getByRole('dialog', { name: 'Target · 2 tasks' }))
      await menu
        .getByRole('menuitem', { name: /^Tomorrow/ })
        .or(menu.getByRole('button', { name: /^Tomorrow/ }))
        .click()
      await confirm(page).locator('[data-move-all]').click()
      const toast = page.locator('[data-sonner-toast]').filter({ hasText: /^Targeted 2 tasks/ })
      await expect(toast).toContainText('Targeted 2 tasks · 1 moved earlier')
      await expect.poll(async () => millis(await dueAt(page, p.later))).toBe(millis(p.tomorrow))
      await expect(bar(page)).toHaveCount(0)
    })
  })
})
