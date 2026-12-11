/**
 * Consider all and Check all leave High and Urgent reminders (RULE
 * REM-BULK-SKIPS-HIGH, src/lib/bulk-consider.ts; Trent 2026-12-10: "when you
 * consider all, high-priority things can't be bulk considered like that.
 * They'd have to be manually checked off.").
 *
 * A Morning with a High, a Medium and a Low reminder:
 * - /reminders: the period's Consider all confirms with what stays ("Consider
 *   2 · 1 High stays for you"); after it the High still waits at the top of
 *   Morning, the Medium and the Low are considered, and the High is
 *   considered by its own tap.
 * - the dashboard card: Check all picks all but the High and says so ("1 High
 *   left for you"); a tap picks the High by hand; the card's Consider all
 *   leaves it and its toast says so.
 *
 * Both clocks are pinned to 10:00 in the user's zone (rm-day-move.spec.ts's
 * way): Morning (09:00) has opened. Waiting quota prompts in Morning, if any,
 * are swept too, so the counts are read from the server. Invented titles.
 */

import {
  test,
  expect,
  uniqueTitle,
  remindersCardOn,
  holdUntil,
  mostRecent,
  pinClocks,
  trashOpenReminders,
} from './fixtures'
import type { Page } from '@playwright/test'

const TZ = process.env.E2E_TZ || 'America/Chicago'
test.use({ timezoneId: TZ })

const PIN = mostRecent(10, 0, TZ)
const pinnedAt = (hour: number, minute = 0) => PIN.set({ hour, minute }).toUTC().toISO() as string

/** The E2E user's API token, seeded in globalSetup.ts (rm-day-move.spec.ts's sign-in). */
const E2E_TOKEN = 'a'.repeat(64)

async function signIn(page: Page) {
  const res = await page.request.post('/api/auth/session-from-token', {
    headers: { Authorization: `Bearer ${E2E_TOKEN}` },
  })
  expect(res.ok(), await res.text()).toBeTruthy()
}

async function morningSlot(page: Page): Promise<{ id: number }> {
  const res = await page.request.get('/api/time-slots')
  expect(res.ok()).toBeTruthy()
  const list = (await res.json()).data.time_slots as { id: number; label: string }[]
  return list.find((s) => s.label === 'Morning')!
}

/** Every reminder the running test made, deleted by id after it (considered ones too). */
let made: number[] = []

/** A one-off reminder at 09:30 on the pinned day (Morning's), of this priority. */
async function morningReminder(page: Page, title: string, priority: number): Promise<number> {
  const res = await page.request.post('/api/tasks', {
    data: { title, is_reminder: true, priority, due_at: pinnedAt(9, 30) },
  })
  expect(res.ok()).toBeTruthy()
  const id = (await res.json()).data.id as number
  made.push(id)
  return id
}

interface Group {
  slot: { id: number; label: string } | null
  reminders: { id: number }[]
  prompts: { considered: boolean; done: boolean }[]
}

async function groups(page: Page): Promise<Group[]> {
  const res = await page.request.get('/api/reminders')
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.groups as Group[]
}

/** The period a reminder waits in today, by the server; null once considered. */
async function periodOf(page: Page, id: number): Promise<string | null> {
  const g = (await groups(page)).find((x) => x.reminders.some((r) => r.id === id))
  return g ? (g.slot?.label ?? 'Anytime') : null
}

/** Morning's waiting quota prompts: a Consider all takes them too. */
async function morningPrompts(page: Page, slotId: number): Promise<number> {
  const g = (await groups(page)).find((x) => x.slot?.id === slotId)
  return (g?.prompts ?? []).filter((p) => !p.considered && !p.done).length
}

const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })

test.describe.configure({ mode: 'serial' })

test.beforeEach(async ({ page }) => {
  await pinClocks(page, PIN)
  await signIn(page)
  // No reminder but the test's own: the counts below are exact.
  await trashOpenReminders(page)
  made = []
})

// Deleted by id, considered or not: a considered one-off is done, and left on
// the pinned day it would count in another spec's "N of M" (a High left
// waiting, in rm-day-move's Check all; a considered one, in
// tq-segments-always's "0 of 2 reminders").
test.afterEach(async ({ page }) => {
  if (made.length) await page.request.post('/api/tasks/bulk/delete', { data: { ids: made } })
  made = []
})

test.describe('REM-BULK-SKIPS-HIGH', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('/reminders: Consider all leaves the High at the top, waiting; the rest are considered', async ({
    page,
  }) => {
    const morning = await morningSlot(page)
    // Made Low first: the High sits first because of its priority.
    const low = await morningReminder(page, uniqueTitle('Tidy the potting bench'), 1)
    const medium = await morningReminder(page, uniqueTitle('Stretch for five minutes'), 2)
    const highTitle = uniqueTitle('Water the tomatoes')
    const high = await morningReminder(page, highTitle, 3)
    const count = 2 + (await morningPrompts(page, morning.id))

    await page.goto('/reminders')
    const section = page.locator(`[data-slot-key="${morning.id}"]`)
    await expect(section.locator('li[data-reminder-id]').first()).toHaveAttribute(
      'data-reminder-id',
      String(high),
    )

    await section.getByRole('button', { name: `Consider all ${count} in Morning` }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText(`Consider ${count} in Morning?`)
    await expect(dialog.locator('[data-consider-all-stays]')).toHaveText(
      `Consider ${count} · 1 High stays for you`,
    )
    await dialog.getByRole('button', { name: `Consider ${count}`, exact: true }).click()
    await expect(toast(page, `Considered ${count} · 1 High stays for you`)).toBeVisible()

    await expect.poll(() => periodOf(page, medium)).toBeNull()
    await expect.poll(() => periodOf(page, low)).toBeNull()
    expect(await periodOf(page, high)).toBe('Morning')
    // Still listed, first, unconsidered; with only it left there is no sweep.
    await expect(section.locator('li[data-reminder-id]')).toHaveCount(1)
    await expect(section.locator('li[data-reminder-id]').first()).toHaveAttribute(
      'data-reminder-id',
      String(high),
    )
    await expect(section.getByRole('button', { name: /^Consider all/ })).toHaveCount(0)

    // Considered one by one: its own circle.
    await section.getByRole('button', { name: `Mark "${highTitle}" as considered` }).click()
    await expect.poll(() => periodOf(page, high)).toBeNull()
  })

  test('the card: Check all leaves the High (and says so); Consider all leaves it too', async ({
    page,
  }) => {
    const morning = await morningSlot(page)
    const high = await morningReminder(page, uniqueTitle('Check the smoke alarm'), 3)
    await morningReminder(page, uniqueTitle('Stretch for five minutes'), 2)
    await morningReminder(page, uniqueTitle('Tidy the potting bench'), 1)
    const prompts = await morningPrompts(page, morning.id)
    const n = 3 + prompts

    await page.goto('/')
    await remindersCardOn(page, morning.id, { showMore: false })
    const panel = page.locator('[data-reminders-panel]')

    await panel.locator('[data-queue-select-toggle]:visible').click()
    const line = panel.locator('[data-check-all-line]:visible')
    await expect(line).toHaveText(`0 of ${n}·Check all`)
    await line.getByRole('button', { name: 'Check all' }).click()
    await expect(line).toHaveText(`${n - 1} of ${n}·Uncheck all`)
    // What it left, on its own line under the header.
    await expect(panel.locator('[data-check-all-note]')).toHaveText('1 High left for you')
    await expect(page.locator('[data-selection-sheet]')).toContainText(`${n - 1} selected`)
    // Picked by hand, the High joins; Uncheck all then clears every row.
    await panel.locator(`li[data-reminder-id="${high}"]`).click()
    await expect(line).toHaveText(`${n} of ${n}·Uncheck all`)
    await expect(panel.locator('[data-check-all-note]')).toHaveCount(0)
    await line.getByRole('button', { name: 'Uncheck all' }).click()
    await expect(line).toHaveText(`0 of ${n}·Check all`)
    await panel.locator('[data-queue-select-toggle]:visible').click()

    await panel
      .getByRole('button', { name: 'Consider all in Morning' })
      .locator('visible=true')
      .click()
    await expect(toast(page, `Considered ${n - 1} · 1 High stays for you`)).toBeVisible()
    await expect
      .poll(async () =>
        (await groups(page)).find((g) => g.slot?.id === morning.id)!.reminders.map((r) => r.id),
      )
      .toEqual([high])
    expect(await periodOf(page, high)).toBe('Morning')
    // Only the High waits: Select stays, Consider all is not offered.
    await expect(panel.locator('[data-queue-select-toggle]:visible')).toBeVisible()
    await expect(
      panel.getByRole('button', { name: 'Consider all in Morning' }).locator('visible=true'),
    ).toHaveCount(0)
  })
})

test.describe('REM-BULK-SKIPS-HIGH on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('/reminders: Check all’s note has its own line; Consider all so far takes a hand-picked High along', async ({
    page,
  }) => {
    const morning = await morningSlot(page)
    const urgent = await morningReminder(page, uniqueTitle('Call the vet back'), 4)
    const picked = await morningReminder(page, uniqueTitle('Water the tomatoes'), 3)
    const other = await morningReminder(page, uniqueTitle('Check the smoke alarm'), 3)
    const low = await morningReminder(page, uniqueTitle('Tidy the potting bench'), 1)
    await morningReminder(page, uniqueTitle('Refill the bird feeder'), 0)
    const n = 5 + (await morningPrompts(page, morning.id))

    await page.goto('/reminders')
    const section = page.locator(`[data-slot-key="${morning.id}"]`)
    const row = (id: number) => section.locator(`li[data-reminder-id="${id}"]`)
    await row(low).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await holdUntil(row(low), () => expect(row(low)).toHaveAttribute('aria-selected', 'true'))
    const line = section.locator('[data-check-all-line]:visible')
    await line.getByRole('button', { name: 'Check all' }).click()
    await expect(line).toHaveText(`${n - 3} of ${n}·Uncheck all`)
    const note = section.locator('[data-check-all-note]')
    await expect(note).toHaveText('1 Urgent and 2 High left for you')
    // Its own line, under the header row: the period's name keeps its room.
    const header = await section.getByRole('button', { name: /^Morning\b/ }).boundingBox()
    const noteBox = await note.boundingBox()
    // Below the header row's middle: a line of its own, not beside the name.
    expect(noteBox!.y).toBeGreaterThan(header!.y + header!.height / 2)
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }))
    expect(widths.scroll).toBeLessThanOrEqual(widths.client)

    // One High picked by hand: Consider all so far takes it along.
    await row(picked).click()
    await expect(note).toHaveText('1 Urgent and 1 High left for you')
    await page.getByRole('button', { name: /waiting so far/ }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog.locator('[data-consider-all-stays]')).toContainText(
      '1 Urgent and 1 High stay for you',
    )
    await dialog.getByRole('button', { name: /^Consider \d+$/ }).click()
    await expect.poll(() => periodOf(page, picked)).toBeNull()
    await expect.poll(() => periodOf(page, low)).toBeNull()
    expect(await periodOf(page, urgent)).toBe('Morning')
    expect(await periodOf(page, other)).toBe('Morning')
  })
})
