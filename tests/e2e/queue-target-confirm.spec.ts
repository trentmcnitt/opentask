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
import {
  test,
  expect,
  openTaskDay,
  uniqueTitle,
  mostRecent,
  pinClocks,
  unpinClocks,
  serverDayStart,
} from './fixtures'
import { computeSnoozeTime } from '@/lib/snooze'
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
async function targetInAnHour(page: Page, count = 2) {
  await targetChoice(page, /^1 hour/, count)
}

/** The queue bar's Target → a menu choice (a sheet of buttons at a phone's width). */
async function targetChoice(page: Page, choice: RegExp, count = 2) {
  await queueBar(page).getByRole('button', { name: 'Target' }).click()
  const title = `Target · ${count} ${count === 1 ? 'task' : 'tasks'}`
  const menu = page
    .getByRole('dialog', { name: title })
    .or(page.getByRole('menu', { name: `${title} options` }))
  await menu
    .getByRole('button', { name: choice })
    .or(menu.getByRole('menuitem', { name: choice }))
    .click()
}

/** POSTs of the verbs a press or a key may send. */
function watchWrites(page: Page): string[] {
  const sent: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'POST') return
    if (/\/api\/(tasks\/bulk\/|task-segments\/|undo)/.test(r.url())) sent.push(r.url())
  })
  return sent
}

const isTargetToday = (r: { url(): string; method(): string }) =>
  r.url().endsWith('/api/task-segments/target-today') && r.method() === 'POST'

/** The card in select mode with `ids` picked. */
async function pickRows(page: Page, ids: number[]) {
  await page.goto('/?tasks=upcoming')
  await expect(row(page, ids[0])).toBeVisible()
  await card(page).locator('[data-queue-select-toggle]:visible').click()
  for (const id of ids) await row(page, id).locator('[data-pick-box]').click()
  await expect(queueBar(page)).toContainText(`${ids.length} selected`)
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

test('a picked row that leaves the card while the dialog is open: dropped, nothing stale sent', async ({
  page,
}) => {
  const ids = [
    await tomorrowTask(page, 'Water the ferns', '10:00'),
    await tomorrowTask(page, 'Book the tire swap', '14:00'),
  ]
  try {
    await pickRows(page, ids)
    const sent = watchWrites(page)
    await targetInAnHour(page)
    await expect(confirm(page)).toBeVisible()

    // Elsewhere (another device), the second task goes; the sync refresh
    // takes its row off the card while the dialog is open.
    await page.request.post('/api/tasks/bulk/delete', { data: { ids: [ids[1]] } })
    await expect(row(page, ids[1])).toHaveCount(0)
    await expect(confirm(page)).toHaveCount(0)
    expect(sent.filter((u) => !u.endsWith('/bulk/delete'))).toEqual([])

    // The next Target acts on the row still there, never the one that left
    // (one pick: no dialog).
    const request = page.waitForRequest(isTargetToday)
    await targetInAnHour(page, 1)
    expect(((await request).postDataJSON() as { ids: number[] }).ids).toEqual([ids[0]])
    await expect(confirm(page)).toHaveCount(0)
  } finally {
    await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
  }
})

test('every pick already at the time: sent at once, no dialog, marked', async ({ page }) => {
  // The browser's Date fixed on a pin, so its "Tomorrow" is the spec's.
  const pin = mostRecent(10, 30, TZ)
  await pinClocks(page, pin, { browser: 'fixed' })
  const ids: number[] = []
  try {
    const prefs = (await (await page.request.get('/api/user/preferences')).json()).data as {
      morning_time: string
    }
    const at = computeSnoozeTime(
      'tomorrow',
      TZ,
      prefs.morning_time,
      await serverDayStart(page),
      [],
      pin.toJSDate(),
    )
    const time = DateTime.fromISO(at).setZone(TZ).toFormat('HH:mm')
    ids.push(await tomorrowTask(page, 'Sweep the porch', time))
    ids.push(await tomorrowTask(page, 'Oil the hinges', time))
    await pickRows(page, ids)
    const sent = watchWrites(page)

    const request = page.waitForRequest(isTargetToday)
    await targetChoice(page, /^Tomorrow/)
    const body = (await request).postDataJSON() as { ids: number[]; at: string }
    expect([...body.ids].sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b))
    expect(Date.parse(body.at)).toBe(Date.parse(at))
    await expect(confirm(page)).toHaveCount(0)
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: '2 already there, marked' }),
    ).toBeVisible()
    expect(sent).toHaveLength(1)
  } finally {
    if (ids.length) await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
    await unpinClocks(page.request)
  }
})
