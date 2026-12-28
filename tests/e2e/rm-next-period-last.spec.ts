/**
 * NEXT PERIOD AFTER THE LAST PERIOD HAS OPENED (RULE RM-MOVE-NEXT, RULE
 * RM-MOVE-SWEEP; Trent, 2026-12-10: "You can't move things past the last
 * period. Only up to the last period.").
 *
 * The E2E user's periods end with Evening (20:30). Both clocks are pinned to
 * 21:30 in the user's zone — the most recent 21:30 at or before real now, as
 * rm-day-move.spec.ts pins 10:00 — so Evening, the day's last period, has
 * opened and no period opens later today:
 * - /reminders: the select bar's verb reads "Next period · Evening" and a tap
 *   moves the selection into Evening; one already in Evening stays (the
 *   others go). All of it in Evening: the verb is dimmed, a tap moves nothing,
 *   the hint says why, and the hold still opens the menu.
 * - The dashboard's Reminders card: an earlier period's page shows the sweep,
 *   "Next period · Evening", and it moves the page into Evening; Evening's own
 *   page has none.
 * - An open, UNFINISHED period comes first (Trent, 2026-12-27: "it goes to the
 *   next unfinished period, not to the next period that has not happened
 *   yet"): at 21:30, and at 17:00 with Evening still to open.
 *
 * Every reminder is made here and trashed by id after each test (moved ones
 * included). The card's sweep also moves whatever else waits on its page, so
 * that test undoes it. Invented titles only.
 */

import {
  test,
  expect,
  uniqueTitle,
  holdUntil,
  remindersCardOn,
  mostRecent,
  pinClocks,
} from './fixtures'
import type { Page } from '@playwright/test'

const TZ = process.env.E2E_TZ || 'America/Chicago'
test.use({ timezoneId: TZ })

const PIN = mostRecent(21, 30, TZ)
/** HH:MM on the pinned day, as a UTC ISO instant. */
const pinnedAt = (hour: number, minute = 0) => PIN.set({ hour, minute }).toUTC().toISO() as string

/** The E2E user's API token, seeded in globalSetup.ts (rm-day-move.spec.ts says why not the form). */
const E2E_TOKEN = 'a'.repeat(64)

async function signIn(page: Page) {
  const res = await page.request.post('/api/auth/session-from-token', {
    headers: { Authorization: `Bearer ${E2E_TOKEN}` },
  })
  expect(res.ok(), await res.text()).toBeTruthy()
}

interface Slot {
  id: number
  label: string
}

async function slots(page: Page): Promise<Record<string, Slot>> {
  const res = await page.request.get('/api/time-slots')
  expect(res.ok()).toBeTruthy()
  const list = (await res.json()).data.time_slots as Slot[]
  return Object.fromEntries(list.map((s) => [s.label, s]))
}

/** Every reminder a test makes, trashed after it whatever happened to it. */
let made: number[] = []

/** A one-off reminder at `hour`:`minute` on the pinned day. */
async function reminder(page: Page, title: string, hour: number, minute = 30): Promise<number> {
  const res = await page.request.post('/api/tasks', {
    data: { title, is_reminder: true, due_at: pinnedAt(hour, minute) },
  })
  expect(res.ok()).toBeTruthy()
  const id = (await res.json()).data.id as number
  made.push(id)
  return id
}

interface Group {
  slot: { id: number; label: string } | null
  reminders: { id: number }[]
  prompts: { prompt_key: string; considered: boolean; done: boolean }[]
}

async function groups(page: Page): Promise<Group[]> {
  const res = await page.request.get('/api/reminders')
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.groups as Group[]
}

/** The period a reminder is waiting in today, by the server. */
async function periodOf(page: Page, id: number): Promise<string | null> {
  const g = (await groups(page)).find((x) => x.reminders.some((r) => r.id === id))
  return g ? (g.slot?.label ?? 'Anytime') : null
}

const toast = (page: Page, text: string | RegExp) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })
const bar = (page: Page) => page.locator('[data-selection-sheet]')

/** Consider everything waiting in `label`'s period; the undo entry, null with nothing waiting. */
async function finish(page: Page, label: string): Promise<number | null> {
  const g = (await groups(page)).find((x) => x.slot?.label === label)!
  const ids = g.reminders.map((r) => r.id)
  const prompts = g.prompts.filter((p) => !p.considered && !p.done).map((p) => p.prompt_key)
  if (ids.length + prompts.length === 0) return null
  const res = await page.request.post('/api/tasks/bulk/complete', { data: { ids, prompts } })
  expect(res.ok(), await res.text()).toBeTruthy()
  return (await res.json()).data.undo_id as number
}

/**
 * Undo `finish`es, newest first. Soft, and never throwing: this runs in a
 * `finally`, where a throw would replace the test's own error.
 */
async function putBack(page: Page, undos: (number | null)[]) {
  for (const id of [...undos].reverse()) {
    if (id === null) continue
    const status = await page.request
      .post('/api/undo', { data: { id } })
      .then((res) => res.status())
      .catch((err: unknown) => String(err))
    expect.soft(status, `put back undo entry ${id}`).toBe(200)
  }
}

/** On /reminders, select `ids` (a hold on the first, then clicks). */
async function select(page: Page, ids: number[]) {
  const [first, ...rest] = ids.map((id) => page.locator(`li[data-reminder-id="${id}"]`))
  await first.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await holdUntil(first, () => expect(first).toHaveAttribute('aria-selected', 'true'))
  for (const row of rest) {
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await row.click()
  }
  await expect(bar(page)).toContainText(`${ids.length} selected`)
}

test.describe.configure({ mode: 'serial' })

test.beforeEach(async ({ page }) => {
  made = []
  await pinClocks(page, PIN)
  await signIn(page)
})

test.afterEach(async ({ page }) => {
  if (made.length) await page.request.post('/api/tasks/bulk/delete', { data: { ids: made } })
})

test.describe('the select bar on /reminders', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('"Next period · Evening" moves the selection into Evening; Undo puts it back', async ({
    page,
  }) => {
    const a = await reminder(page, uniqueTitle('Rinse the paintbrushes'), 16)
    const b = await reminder(page, uniqueTitle('Top up the bird feeder'), 12)
    await page.goto('/reminders')
    await select(page, [a, b])
    const verb = bar(page).locator('[data-bar-later]')
    await expect(verb).toHaveText('Next period · Evening')
    await expect(verb).toHaveAccessibleName('Move to Evening for today (hold for other periods)')

    await verb.click()
    await expect(bar(page)).toHaveCount(0)
    const t = toast(page, 'Moved 2 to Evening for today')
    await expect(t).toBeVisible()
    await expect.poll(() => periodOf(page, a)).toBe('Evening')
    await expect.poll(() => periodOf(page, b)).toBe('Evening')

    await t.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => periodOf(page, a)).toBe('Afternoon')
    await expect.poll(() => periodOf(page, b)).toBe('Midday')
  })

  test('one already in Evening stays; the other goes', async ({ page }) => {
    const title = uniqueTitle('Bring in the recycling bin')
    const a = await reminder(page, title, 16)
    const b = await reminder(page, uniqueTitle('Set out tomorrow’s clothes'), 20, 45)
    await expect.poll(() => periodOf(page, b)).toBe('Evening')
    await page.goto('/reminders')
    await select(page, [a, b])
    const verb = bar(page).locator('[data-bar-later]')
    await expect(verb).toHaveText('Next period · Evening')
    await verb.click()
    await expect(toast(page, `Moved “${title}” to Evening for today`)).toBeVisible()
    await expect.poll(() => periodOf(page, a)).toBe('Evening')
    expect(await periodOf(page, b)).toBe('Evening')
  })

  test('all in Evening: the verb is dimmed, a tap moves nothing, the hold still opens the menu', async ({
    page,
  }) => {
    const a = await reminder(page, uniqueTitle('Charge the torch'), 20, 45)
    await page.goto('/reminders')
    await select(page, [a])
    const verb = bar(page).locator('[data-bar-later]')
    await expect(verb).toHaveText('Next period')
    await expect(verb).toHaveAttribute('aria-disabled', 'true')
    await expect(bar(page).locator('[data-selection-hint]')).toHaveText(
      'Next period: already in Evening, the last period',
    )
    // aria-disabled: Playwright won't click it unforced; the tap must do nothing.
    await verb.click({ force: true })
    await expect(bar(page)).toContainText('1 selected')
    expect(await periodOf(page, a)).toBe('Evening')

    await holdUntil(verb, () => expect(page.getByRole('dialog', { name: 'Today' })).toBeVisible())
    const menu = page.getByRole('dialog', { name: 'Today' })
    await expect(menu.getByRole('button')).toHaveText([
      /^Early morning/,
      /^Morning/,
      /^Midday/,
      /^Afternoon/,
    ])
    await page.keyboard.press('Escape')
    expect(await periodOf(page, a)).toBe('Evening')
  })
})

/**
 * Trent, 2026-12-27: in the third period, the first period's items go to the
 * second while it is unfinished, then to the third, then to the next to open.
 * At 17:00 Morning, Midday and Afternoon are open and Evening is not. Whatever
 * the seed has waiting there is considered and put back by its own undo entry.
 */
test('the first unfinished period: Midday, then Afternoon once it is done, then Evening', async ({
  page,
}) => {
  const day = mostRecent(17, 0, TZ)
  await pinClocks(page, day)
  const due = (hour: number) => day.set({ hour, minute: 30 }).toUTC().toISO() as string
  const make = async (title: string, hour: number, priority = 0) => {
    const res = await page.request.post('/api/tasks', {
      data: { title: uniqueTitle(title), is_reminder: true, due_at: due(hour), priority },
    })
    expect(res.ok()).toBeTruthy()
    const id = (await res.json()).data.id as number
    made.push(id)
    return id
  }
  const a = await make('Oil the hinges', 9)
  // High only: it counts as unfinished too.
  const b = await make('Descale the kettle', 12, 3)
  const c = await make('Label the jars', 16)
  expect(await Promise.all([a, b, c].map((id) => periodOf(page, id)))).toEqual([
    'Morning',
    'Midday',
    'Afternoon',
  ])
  const undos: (number | null)[] = []
  const verb = bar(page).locator('[data-bar-later]')
  try {
    await page.goto('/reminders')
    await select(page, [a])
    await expect(verb).toHaveText('Next period · Midday')
    await expect(verb).toHaveAccessibleName('Move to Midday for today (hold for other periods)')

    undos.push(await finish(page, 'Midday'))
    await page.reload()
    await select(page, [a])
    await expect(verb).toHaveText('Next period · Afternoon')

    undos.push(await finish(page, 'Afternoon'))
    await page.reload()
    await select(page, [a])
    // Everything open after it is finished: the next to open, unnamed.
    await expect(verb).toHaveText('Next period')
    await expect(verb).toHaveAccessibleName('Move to Evening for today (hold for other periods)')
    await verb.click()
    const t = toast(page, /to Evening for today/)
    await expect(t).toBeVisible()
    await expect.poll(() => periodOf(page, a)).toBe('Evening')
    await t.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => periodOf(page, a)).toBe('Morning')
  } finally {
    await putBack(page, undos)
  }
})

/**
 * A PERIOD OPENING MOVES THE BUTTON, with no change in the data. /reminders is
 * open from 11:50 with Midday finished and an Afternoon reminder waiting: a
 * Morning item's next is Midday, still to open. At 16:30, two openings later,
 * Midday is open and finished and Afternoon open and unfinished: the word, the
 * accessible name and the press all go to Afternoon. No reminders refetch gets
 * through in between, so only the surface's clock can have changed them.
 */
for (const [surface, name] of [
  ['the select bar', (to: string) => `Move to ${to} for today (hold for other periods)`],
  [
    'the Morning header’s sweep',
    (to: string) => new RegExp(`^Move (all \\d+|the one) in Morning to ${to} for today`),
  ],
] as const)
  test(`two periods open while the page sits: ${surface} follows, and the press lands there`, async ({
    page,
  }) => {
    const start = mostRecent(11, 50, TZ)
    await pinClocks(page, start)
    const make = async (title: string, hour: number) => {
      const due_at = start.set({ hour, minute: 30 }).toUTC().toISO()
      const res = await page.request.post('/api/tasks', {
        data: { title: uniqueTitle(title), is_reminder: true, due_at },
      })
      expect(res.ok()).toBeTruthy()
      const id = (await res.json()).data.id as number
      made.push(id)
      return id
    }
    const a = await make('Tighten the shelf', 9)
    await make('Wax the drawer runners', 16)
    const undos: (number | null)[] = []
    try {
      undos.push(await finish(page, 'Midday'))
      const s = await slots(page)
      let lastAnswer = Date.now()
      page.on('response', (r) => {
        if (r.url().includes('/api/')) lastAnswer = Date.now()
      })
      await page.goto('/reminders')
      const bySelectBar = surface === 'the select bar'
      if (bySelectBar) await select(page, [a])
      const button = bySelectBar
        ? bar(page).locator('[data-bar-later]')
        : page.locator(`[data-slot-key="${s.Morning.id}"] [data-next-period-sweep]:visible`)
      await expect(button).toHaveAccessibleName(name('Midday'))
      await expect(button).toHaveText('Next period')

      // The page refetches as its sync stream connects, and each answer redraws
      // the button whatever the clock says: jump only once it has gone quiet.
      await expect.poll(() => Date.now() - lastAnswer).toBeGreaterThan(1500)
      // Left unanswered, not aborted: a failed refetch would redraw the page.
      await page.route(/\/api\/reminders\?/, () => {})
      await page.clock.fastForward('04:40:00')
      await expect(button).toHaveAccessibleName(name('Afternoon'))
      await expect(button).toContainText('Afternoon', { useInnerText: true })
      await button.click()
      await expect(toast(page, /to Afternoon for today/)).toBeVisible()
      await expect.poll(() => periodOf(page, a)).toBe('Afternoon')
      // Everything the press moved, put back.
      const status = await page.request.get('/api/undo/status')
      undos.push((await status.json()).data.newest_undoable_id as number)
    } finally {
      await putBack(page, undos)
    }
  })

test.describe('the dashboard’s Reminders card', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('an unfinished period after it comes before Evening: Midday’s sweep goes to Afternoon', async ({
    page,
  }) => {
    const s = await slots(page)
    const a = await reminder(page, uniqueTitle('Polish the brass'), 12)
    const b = await reminder(page, uniqueTitle('Restring the blinds'), 16)
    await page.goto('/')
    const card = await remindersCardOn(page, s.Midday.id, { showMore: false })
    const sweep = card.locator('[data-next-period-sweep]:visible')
    await expect(sweep).toHaveText('→ Afternoon', { useInnerText: true })
    await expect(sweep).toHaveAttribute('title', 'Next period · Afternoon · hold for other periods')
    await sweep.click()
    const t = toast(page, /to Afternoon for today/)
    await expect(t).toBeVisible()
    await expect.poll(() => periodOf(page, a)).toBe('Afternoon')
    expect(await periodOf(page, b)).toBe('Afternoon')
    await t.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => periodOf(page, a)).toBe('Midday')
  })

  test('an earlier page’s sweep: "Next period · Evening" moves it into Evening; Evening’s own page has none', async ({
    page,
  }) => {
    const s = await slots(page)
    const a = await reminder(page, uniqueTitle('Water the tomato plants'), 16)
    const before = (await groups(page)).find((g) => g.slot?.id === s.Afternoon.id)!
    const moving =
      before.reminders.length + before.prompts.filter((p) => !p.considered && !p.done).length
    await page.goto('/')
    const card = await remindersCardOn(page, s.Afternoon.id, { showMore: false })
    const sweep = card.locator('[data-next-period-sweep]:visible')
    // Short on a phone's actions line, the full words in its name and title.
    await expect(sweep).toHaveText('→ Evening', { useInnerText: true })
    await expect(sweep).toHaveAttribute('title', 'Next period · Evening · hold for other periods')
    await expect(sweep).toHaveAccessibleName(
      /^Move (all \d+|the one) in Afternoon to Evening for today/,
    )
    await sweep.click()
    const t = toast(
      page,
      moving === 1 ? /^Moved “.*” to Evening for today/ : `Moved ${moving} to Evening for today`,
    )
    await expect(t).toBeVisible()
    await expect.poll(() => periodOf(page, a)).toBe('Evening')
    // The page's other items go back where they were.
    await t.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => periodOf(page, a)).toBe('Afternoon')

    // Evening, the last period, has something waiting and no sweep of its own.
    await reminder(page, uniqueTitle('Lock the back gate'), 20, 45)
    await page.reload()
    await remindersCardOn(page, s.Evening.id, { showMore: false })
    await expect(card.locator('[data-queue-select-toggle]:visible')).toBeVisible()
    await expect(card.locator('[data-next-period-sweep]:visible')).toHaveCount(0)
  })
})
