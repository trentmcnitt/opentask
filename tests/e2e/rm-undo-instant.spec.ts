/**
 * Undo on the Reminders surface is optimistic (Trent, 2026-10-29: "if I
 * consider something in the reminders and I undo it, it can take anywhere
 * from fairly quick to many seconds before it reappears";
 * `src/lib/reminder-undo.ts`).
 *
 * The network is held on purpose — every reminders refresh, and the undo
 * request itself, wait behind a gate the test opens only after it has seen the
 * row come back — so "back before any answer" is proven by ordering, not by a
 * time budget (a 300ms budget failed on a busy runner, and the 3s sleeps it
 * replaced cost ~17s a suite):
 * - the toast's Undo puts the row back with no request answered at all;
 * - the header's Undo puts it back as soon as `POST /api/undo` answers, without
 *   waiting for the (held) refresh;
 * - and the refresh, when it lands, keeps it there.
 */
import { DateTime } from 'luxon'
import { test, expect, backdateCreated, uniqueTitle, testNow } from './fixtures'
import type { Page, Route } from '@playwright/test'

const TEST_TZ = process.env.E2E_TZ || 'America/Chicago'

/** A moment a few minutes ago, today: a reminder there is in a slot that has started. */
function inStartedSlot(): string {
  // The server's clock (`testNow`): the pinned instant when a test pins one.
  const now = DateTime.fromJSDate(testNow()).setZone(TEST_TZ)
  const passed = now.minus({ minutes: 5 })
  const safe = passed.hasSame(now, 'day') ? passed : now.startOf('day').plus({ minutes: 1 })
  return safe.toUTC().toISO() as string
}

async function createReminder(page: Page, title: string, dueAt: string): Promise<number> {
  const res = await page.request.post('/api/tasks', {
    data: { is_reminder: true, title, due_at: dueAt },
  })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.id as number
}

interface Gate {
  /** Let every held request through, and stop holding new ones. */
  release: () => Promise<void>
}

/**
 * Hold every request matching `pattern` until `release()`. Whatever the page
 * shows while the gate is shut cannot have come from those requests' answers.
 * Each gate is released on its own, so the test decides which answer lands
 * first. The gate is added to `gates`, for the test's `finally` to release.
 */
async function hold(page: Page, pattern: string, gates: Gate[]): Promise<Gate> {
  let open!: () => void
  const shut = new Promise<void>((resolve) => (open = resolve))
  const handler = async (route: Route) => {
    await shut
    await route.continue().catch(() => undefined)
  }
  await page.route(pattern, handler)
  const gate = {
    release: async () => {
      open()
      await page.unroute(pattern, handler)
    },
  }
  gates.push(gate)
  return gate
}

async function releaseAll(page: Page, gates: Gate[]) {
  for (const gate of gates) await gate.release()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
}

/** The next reminders payload to answer. */
const refreshAnswered = (page: Page) =>
  page.waitForResponse((r) => r.url().includes('/api/reminders?'))

async function isDone(page: Page, id: number): Promise<boolean> {
  const res = await page.request.get(`/api/tasks/${id}`)
  return (await res.json()).data.done as boolean
}

const row = (page: Page, id: number) => page.locator(`li[data-reminder-id="${id}"]`)

test.describe('Reminders: undo puts a considered row back at once', () => {
  test("the toast's Undo: the row is back with no request answered", async ({
    authenticatedPage: page,
  }) => {
    const dueAt = inStartedSlot()
    const title = uniqueTitle('UI toast undo')
    const id = await createReminder(page, title, dueAt)
    const other = await createReminder(page, uniqueTitle('UI toast other'), dueAt)
    const gates: Gate[] = []
    try {
      await page.goto('/reminders')
      await expect(row(page, id)).toBeVisible()
      const refreshes = await hold(page, '**/api/reminders?*', gates)
      const undo = await hold(page, '**/api/undo', gates)

      await page.getByRole('button', { name: `Mark "${title}" as considered` }).click()
      await expect(row(page, id)).toHaveCount(0)
      await expect.poll(() => isDone(page, id)).toBe(true)

      await page.locator('[data-sonner-toast]').getByRole('button', { name: 'Undo' }).click()
      // Both gates are still shut: nothing has answered.
      await expect(row(page, id)).toBeVisible()

      // The server catches up behind it: the undo answers first, then the held
      // refreshes (asked of the server only now, so after the undo), and the
      // row stays.
      const undone = page.waitForResponse((r) => r.url().endsWith('/api/undo'))
      await undo.release()
      await undone
      expect(await isDone(page, id)).toBe(false)
      const refreshed = refreshAnswered(page)
      await refreshes.release()
      await refreshed
      await expect(row(page, id)).toBeVisible()
    } finally {
      await releaseAll(page, gates)
      await page.request.post('/api/tasks/bulk/delete', { data: { ids: [id, other] } })
    }
  })

  test("the header's Undo: the row is back when the undo answers, before the refresh", async ({
    authenticatedPage: page,
  }) => {
    const dueAt = inStartedSlot()
    const title = uniqueTitle('UI header undo')
    const id = await createReminder(page, title, dueAt)
    const other = await createReminder(page, uniqueTitle('UI header other'), dueAt)
    const gates: Gate[] = []
    try {
      await page.goto('/reminders')
      await expect(row(page, id)).toBeVisible()
      await hold(page, '**/api/reminders?*', gates)

      await page.getByRole('button', { name: `Mark "${title}" as considered` }).click()
      await expect(row(page, id)).toHaveCount(0)
      await expect.poll(() => isDone(page, id)).toBe(true)

      const undone = page.waitForResponse((r) => r.url().endsWith('/api/undo'))
      await page.getByRole('banner').getByRole('button', { name: /^Undo/ }).click()
      await undone
      // Every refresh is still held at its gate; the row is back already.
      await expect(row(page, id)).toBeVisible()
      expect(await isDone(page, id)).toBe(false)
    } finally {
      await releaseAll(page, gates)
      await page.request.post('/api/tasks/bulk/delete', { data: { ids: [id, other] } })
    }
  })

  test("a task segment row: the toast's Undo and the header's put it back at once", async ({
    authenticatedPage: page,
  }) => {
    // Trent, 2026-10-29: "undoing is quite laggy when I consider one of the
    // heads-up items" — the segment rows' undo (`useTaskSegments`).
    const id = (
      await (
        await page.request.post('/api/tasks', {
          data: { title: uniqueTitle('UI segment undo'), horizon: 'days' },
        })
      ).json()
    ).data.id as number
    backdateCreated([id], { inSegments: true })
    const waitingRow = page.locator(
      `[data-task-segments] [data-segment-task="${id}"][data-segment-state="waiting"]`,
    )
    const gates: Gate[] = []
    try {
      await page.goto('/reminders')
      await expect(waitingRow).toBeVisible()
      const refreshes = await hold(page, '**/api/reminders?*', gates)
      const undo = await hold(page, '**/api/undo', gates)

      // The toast's Undo: back to waiting before any request answers.
      await waitingRow.getByRole('button', { name: /as considered/ }).click()
      await expect(waitingRow).toHaveCount(0)
      await page.locator('[data-sonner-toast]').getByRole('button', { name: 'Undo' }).last().click()
      await expect(waitingRow).toBeVisible()
      const undone = page.waitForResponse((r) => r.url().endsWith('/api/undo'))
      await undo.release()
      await undone
      const refreshed = refreshAnswered(page)
      await refreshes.release()
      await refreshed
      await expect(waitingRow).toBeVisible()

      // The header's Undo: back as soon as the undo answers, before the refresh.
      await hold(page, '**/api/reminders?*', gates)
      await waitingRow.getByRole('button', { name: /as considered/ }).click()
      await expect(waitingRow).toHaveCount(0)
      const undoneAgain = page.waitForResponse((r) => r.url().endsWith('/api/undo'))
      await page.getByRole('banner').getByRole('button', { name: /^Undo/ }).click()
      await undoneAgain
      await expect(waitingRow).toBeVisible()
    } finally {
      await releaseAll(page, gates)
      await page.request.post('/api/tasks/bulk/delete', { data: { ids: [id] } })
    }
  })
})
