import { test, expect, showAllNow, uniqueTitle } from './fixtures'
import type { Page } from '@playwright/test'
import { DateTime } from 'luxon'

/** The seeded user's zone (globalSetup.ts's `E2E_TZ` override). */
const TEST_TZ = process.env.E2E_TZ || 'America/Chicago'

/*
 * Each test checks the server, not just the toast, and ends by undoing through
 * the toast.
 *
 * The Undo is looked up inside the toast: the top bar has its own always-present
 * "Undo" button, so a page-wide `getByText('Undo')` passed whether or not the
 * toast ever appeared (plan §2 #15, 2026-09-25).
 *
 * Both tasks are the test's own (made here, trashed in `finally`): a seeded
 * task left done by a test that died before its Undo would be gone for every
 * later spec. Both are due later, so in Now (the dashboard's default view)
 * their rows are behind their projects' "+ N more" folds: each test lifts
 * them with Show all first (`showAllNow`).
 */

async function taskOf(page: Page, id: number) {
  return (await (await page.request.get(`/api/tasks/${id}`)).json()).data as {
    done: boolean
    due_at: string | null
  }
}

function toast(page: Page, message: string) {
  return page.locator('[data-sonner-toast]', { hasText: message })
}

test.describe('Mark done', () => {
  test('clicking done checkbox completes task and shows undo toast', async ({
    authenticatedPage: page,
  }) => {
    const title = uniqueTitle('Draft agenda')
    const dueAt = DateTime.now()
      .setZone(TEST_TZ)
      .plus({ days: 3 })
      .set({ hour: 10, minute: 0, second: 0, millisecond: 0 })
    const res = await page.request.post('/api/tasks', {
      data: { title, due_at: dueAt.toUTC().toISO(), priority: 2 },
    })
    expect(res.ok()).toBeTruthy()
    const id = (await res.json()).data.id as number
    try {
      expect((await taskOf(page, id)).done).toBe(false)
      await page.reload()
      await showAllNow(page)
      const doneBtn = page
        .locator(`#task-row-${id}`)
        .getByRole('button', { name: new RegExp(`mark "${title}" as done`, 'i') })
      await expect(doneBtn).toBeVisible({ timeout: 5000 })

      await doneBtn.click()

      const done = toast(page, 'Task completed')
      await expect(done).toBeVisible()
      await expect.poll(async () => (await taskOf(page, id)).done).toBe(true)

      // The toast's own Undo puts it back, on the server and on screen.
      await done.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(async () => (await taskOf(page, id)).done).toBe(false)
      await expect(doneBtn).toBeVisible()
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })

  test('marking recurring task done shows advancement toast', async ({
    authenticatedPage: page,
  }) => {
    // Its own task, created the way the app creates one. The seeded "Evening
    // review" is written straight into SQLite with a bare `FREQ=DAILY` and no
    // `anchor_time` — a shape the API never produces — and advancing it lands
    // on the next day's 00:00 rather than 21:00 (found 2026-09-25, once this
    // test started reading the server back).
    const title = uniqueTitle('Daily wind-down')
    const dueAt = DateTime.now()
      .setZone(TEST_TZ)
      .plus({ days: 1 })
      .set({ hour: 21, minute: 0, second: 0, millisecond: 0 })
    const res = await page.request.post('/api/tasks', {
      data: {
        title,
        due_at: dueAt.toUTC().toISO(),
        rrule: 'FREQ=DAILY',
        recurrence_mode: 'from_due',
        priority: 1,
        project_id: 2, // Routine (globalSetup.ts)
      },
    })
    expect(res.ok()).toBeTruthy()
    const id = (await res.json()).data.id as number
    try {
      const before = await taskOf(page, id)
      await page.reload()
      await showAllNow(page)
      const doneBtn = page
        .locator(`#task-row-${id}`)
        .getByRole('button', { name: new RegExp(`advance "${title}"`, 'i') })
      await expect(doneBtn).toBeVisible({ timeout: 10_000 })

      await doneBtn.click()

      const advanced = toast(page, 'Task advanced')
      await expect(advanced).toBeVisible()
      // Advanced one calendar day in the user's zone (so a DST change in
      // between doesn't matter), and still open — recurring tasks don't
      // disappear.
      const nextDay = DateTime.fromISO(before.due_at!).setZone(TEST_TZ).plus({ days: 1 }).toMillis()
      await expect
        .poll(async () => DateTime.fromISO((await taskOf(page, id)).due_at!).toMillis())
        .toBe(nextDay)
      expect((await taskOf(page, id)).done).toBe(false)
      await expect(page.locator(`#task-row-${id}`)).toBeVisible()

      await advanced.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(async () => (await taskOf(page, id)).due_at).toBe(before.due_at)
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })
})
