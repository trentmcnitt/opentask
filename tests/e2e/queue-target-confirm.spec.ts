/**
 * THE TASK QUEUE'S SELECT BAR ASKS BEFORE MOVING UPCOMING TARGETS (Trent,
 * 2026-12-09; RULE SEL-MOVE-ASK, `src/lib/defer-selection.ts`). Its Target was
 * already a pick (`targetMany`); now, with targets still ahead, it asks first:
 * Cancel sends nothing and keeps the picks, Move sends the one pick and the
 * toast says how many moved earlier.
 *
 * Its own user (`queue@opentask.local`, the switch on), lean rows, a phone.
 * Two tasks targeted tomorrow, their targets set 10 days ago, so both are in
 * Upcoming's Tomorrow today (as up-heads-up.spec.ts). "1 hour" is earlier
 * than both at any hour. Unique titles; every task trashed in `finally`.
 */
import path from 'path'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'
import { test, expect, openTaskDay, uniqueTitle } from './fixtures'
import type { Page } from '@playwright/test'

const TZ = process.env.E2E_TZ || 'America/Chicago'

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Username').fill('queue@opentask.local')
  await page.getByLabel('Password').fill('testpass123')
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL('/', { timeout: 10_000 })
}

/** A task targeted tomorrow at `time` whose target was set 10 days ago: in Upcoming's Tomorrow. */
async function tomorrowTask(page: Page, title: string, time: string): Promise<number> {
  const tomorrow = await openTaskDay(page, 1)
  const res = await page.request.post('/api/tasks', {
    data: {
      title: uniqueTitle(title),
      target_at: DateTime.fromISO(`${tomorrow}T${time}`, { zone: TZ }).toUTC().toISO(),
    },
  })
  expect(res.ok()).toBeTruthy()
  const id = (await res.json()).data.id as number
  const db = new Database(path.join(process.cwd(), 'data', 'test-e2e.db'))
  try {
    const ago = new Date(Date.now() - 10 * 86_400_000).toISOString()
    db.prepare(
      'UPDATE tasks SET new_ended_at = created_at, target_set_at = ?, created_at = ? WHERE id = ?',
    ).run(ago, ago, id)
  } finally {
    db.close()
  }
  return id
}

async function dueAt(page: Page, id: number): Promise<string | null> {
  return (await (await page.request.get(`/api/tasks/${id}`)).json()).data.due_at
}

const card = (page: Page) => page.locator('[data-tasks-panel]')
const row = (page: Page, id: number) => card(page).locator(`[data-segment-task="${id}"]`)
const queueBar = (page: Page) => page.locator('[data-queue-selection-bar]')
const confirm = (page: Page) => page.locator('[data-move-confirm]')

/** The queue bar's Target → 1 hour (a sheet of buttons at a phone's width). */
async function targetInAnHour(page: Page) {
  await queueBar(page).getByRole('button', { name: 'Target' }).click()
  const menu = page
    .getByRole('dialog', { name: 'Target · 2 tasks' })
    .or(page.getByRole('menu', { name: 'Target · 2 tasks options' }))
  await menu
    .getByRole('button', { name: /^1 hour/ })
    .or(menu.getByRole('menuitem', { name: /^1 hour/ }))
    .click()
}

test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 375, height: 812 } })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('opentask_task_rows', 'lean')
    window.localStorage.setItem('opentask_dashboard_mode', 'all')
  })
  await signIn(page)
  const res = await page.request.post('/api/test/task-queue', { data: { enabled: true } })
  expect(res.ok()).toBeTruthy()
})
test.afterAll(async ({ request }) => {
  await request.post('/api/test/task-queue', { data: { enabled: false } })
})

test('Target on two Upcoming rows asks; Cancel keeps the picks, Move pulls both in', async ({
  page,
}) => {
  const ids = [
    await tomorrowTask(page, 'Water the ferns', '10:00'),
    await tomorrowTask(page, 'Book the tire swap', '14:00'),
  ]
  const before = await Promise.all(ids.map((id) => dueAt(page, id)))
  try {
    await page.goto('/?tasks=upcoming')
    await expect(row(page, ids[0])).toBeVisible()
    await card(page).locator('[data-queue-select-toggle]:visible').click()
    for (const id of ids) await row(page, id).locator('[data-pick-box]').click()
    await expect(queueBar(page)).toContainText('2 selected')

    const sent: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'POST') return
      if (/\/api\/(tasks\/bulk\/|task-segments\/|undo)/.test(r.url())) sent.push(r.url())
    })

    // Cancel: nothing sent, the picks kept, the page still live.
    await targetInAnHour(page)
    await expect(confirm(page)).toBeVisible()
    await expect(confirm(page)).toContainText('Move 2 targets that haven’t come yet?')
    for (const id of ids) {
      await expect(confirm(page).locator(`[data-move-line="${id}"]`)).toContainText('(earlier)')
    }
    // The page's keys stay out while it is open (Backspace would trash).
    for (const key of ['Backspace', 'Delete', 'ControlOrMeta+z']) await page.keyboard.press(key)
    await expect(confirm(page)).toBeVisible()
    await confirm(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(confirm(page)).toHaveCount(0)
    expect(sent).toEqual([])
    await expect(queueBar(page)).toContainText('2 selected')
    for (const id of ids) {
      await expect(row(page, id).locator('[data-pick-box]')).toHaveAttribute('aria-checked', 'true')
    }

    // Move 2: one pick for both, earlier.
    await targetInAnHour(page)
    const request = page.waitForRequest(
      (r) => r.url().endsWith('/api/task-segments/target-today') && r.method() === 'POST',
    )
    await confirm(page).locator('[data-move-all]').click()
    const body = (await request).postDataJSON() as { ids: number[]; at: string }
    expect([...body.ids].sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b))
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: /^Targeted 2 tasks/ })
    await expect(toast).toContainText('Targeted 2 tasks · 2 moved earlier')
    for (const [i, id] of ids.entries()) {
      await expect
        .poll(async () => Date.parse((await dueAt(page, id))!))
        .toBeLessThan(Date.parse(before[i]!))
    }
  } finally {
    await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
  }
})
