/**
 * The Reminders surface (REDESIGN-V03 §6)
 *
 * The behavioral suite (rm-reminders.test.ts) pins what a reminder IS — no
 * debt, no badge, slot-locked. These tests cover what only a browser can show:
 * that `/reminders` is a real page reachable from the nav, that it groups by
 * time slot, that completing an item drops it out of its slot without touching
 * the overdue count, and that both empty states read as deliberate rather than
 * broken. The last test guards the other direction — the dashboard's view
 * toggle went back to three groupings when this became a route.
 *
 * Reminders are created through the API rather than added to the shared seed,
 * and removed again afterwards, so these tests cannot perturb the counts other
 * specs assert on.
 */

import {
  test,
  expect,
  expectCancelOnTopLine,
  hideStraySegmentTasks,
  setPreferencesForTest,
  trashOpenReminders,
  uniqueTitle,
  waitForGetsSettled,
  waitForTaskCreate,
  mostRecent,
  pinClocks,
  testNow,
} from './fixtures'
import type { Locator, Page } from '@playwright/test'
import { DateTime } from 'luxon'

/**
 * The seeded test user's timezone — slot assignment is done in local time.
 * Must track `globalSetup.ts`'s `E2E_TZ` override (default America/Chicago):
 * this constant and the seeded user's actual DB timezone have to agree, or
 * "now" here and "now" as the app computes it diverge. Overriding both lets a
 * specific point in the local day (just after midnight, just after the last
 * slot) be reproduced without waiting for real Chicago time to reach it.
 */
const TEST_TZ = process.env.E2E_TZ || 'America/Chicago'

/** Today at HH:MM in the user's timezone, as a UTC ISO string. */
function todayAt(hour: number, minute = 0): string {
  return DateTime.fromJSDate(testNow())
    .setZone(TEST_TZ)
    .set({ hour, minute, second: 0, millisecond: 0 })
    .toUTC()
    .toISO() as string
}

/**
 * A due time guaranteed to land in an already-started slot — or in the
 * always-started "Anytime" bucket, if no slot has opened yet — used whenever
 * a test's point is "this is in a slot whose time has come" and does not care
 * which slot that is. A few minutes before "now" usually satisfies this: slot
 * assignment (`assignSlot`) picks the latest slot boundary at or before a
 * reminder's time of day, so whichever slot (or Anytime) a moment slightly
 * before now falls into has, by that same rule, already started relative to
 * now.
 *
 * USUALLY — not always: slot assignment reads only the time-of-day, with no
 * concept of "yesterday". In the first few minutes after local midnight,
 * `now.minus(minutesAgo)` wraps to ~23:5x *the previous calendar day*, which
 * assignment reads as 23:5x TODAY and slots into Evening (20:30) — a slot
 * that, at 00:0x, has very much not started. Guard it the same way this
 * file's very first cut at this problem did (see git blame): if subtracting
 * minutes crossed the local day boundary, fall back to a minute after local
 * midnight instead, which precedes every real slot's start and so always
 * lands in Anytime.
 *
 * Explicitly zoned in `TEST_TZ`. A bare `DateTime.now()` tracks the test
 * PROCESS's own default zone (`TZ`, or the machine's), not the seeded user's
 * — and the two can diverge (CI runs in UTC while the seeded user is
 * America/Chicago by default), which silently breaks "started" slot
 * assumptions built from it. This bit two tests in this file before being
 * pulled out here — see `TEST_TZ`'s own docs for why they have to agree.
 */
function inStartedSlot(minutesAgo = 5): string {
  // The server's clock (`testNow`): the pinned instant when a test pins one.
  const now = DateTime.fromJSDate(testNow()).setZone(TEST_TZ)
  const passed = now.minus({ minutes: minutesAgo })
  const safe = passed.hasSame(now, 'day') ? passed : now.startOf('day').plus({ minutes: 1 })
  return safe.toUTC().toISO() as string
}

/**
 * Every reminder this file makes through `createReminder`, until the test that
 * made it ends. Each test still trashes its own in `finally`; this is the net
 * for a test that times out, where `finally` never runs: the `afterEach` below
 * still does, so the retry starts without the last attempt's rows (the tests
 * here count a period's rows, and read its first row and its "all clear").
 */
const created: number[] = []

async function createReminder(page: Page, body: Record<string, unknown>): Promise<number> {
  const res = await page.request.post('/api/tasks', { data: { is_reminder: true, ...body } })
  expect(res.ok()).toBeTruthy()
  const json = await res.json()
  const id = json.data.id as number
  created.push(id)
  return id
}

/**
 * The open reminders titled `title`. A create that made two would leave the
 * second on the surface; each test starts with none (`trashOpenReminders`),
 * so a test that makes one can say "exactly this one" — the sweep would
 * otherwise hide a duplicate from every later count.
 */
async function openRemindersTitled(page: Page, title: string): Promise<number[]> {
  const res = await page.request.get('/api/tasks?done=false&kind=reminder&limit=1000')
  expect(res.ok()).toBeTruthy()
  return ((await res.json()).data.tasks as { id: number; title: string }[])
    .filter((t) => t.title === title)
    .map((t) => t.id)
}

async function deleteTasks(page: Page, ids: number[]): Promise<void> {
  for (const id of ids) {
    await page.request.delete(`/api/tasks/${id}`)
    const i = created.indexOf(id)
    if (i !== -1) created.splice(i, 1)
  }
}

// Only what a test left behind: `deleteTasks` takes what it trashes off the list.
test.afterEach(async ({ authenticatedPage: page }) => {
  await deleteTasks(page, created.splice(0))
})

/**
 * The toast's Undo, as opposed to the top bar's. Both are buttons named
 * "Undo"; the toast's lives inside sonner's toast element.
 */
function toastUndo(page: Page) {
  return page.locator('[data-sonner-toast]').getByRole('button', { name: 'Undo' })
}

/**
 * Open the surface and wait for its first fetch to resolve into a rendered state:
 * the headline or an empty-state heading. The loading skeleton has neither.
 */
async function openReminders(page: Page): Promise<void> {
  await page.goto('/reminders')
  await expect(
    page.getByRole('region', { name: 'Reminders' }).getByRole('heading').first(),
  ).toBeVisible()
}

/**
 * Open any slot that is folded.
 *
 * Since 2026-09-06 every slot starts open, so this is usually a no-op — it is
 * kept because a test may fold one deliberately, and because it states the
 * precondition the assertions after it depend on.
 *
 * Only a slot card's HEADER toggle counts — the first button of the
 * `[data-slot-key]` card's header row. The Reminders region holds other
 * `aria-expanded` buttons too: a slot's "Show N considered" footer, and the
 * task segments' cards and rows nested under the slots (2026-10-10). Counting
 * every folded button in the region (as this did until 2026-10-17) clicked
 * those as well: on a Saturday, the default check-in day, two stray tasks'
 * segment rows were on screen, the first click opened one row's menu (a modal
 * dropdown, which hides the rest of the page from the accessibility tree), and
 * the second click waited out the whole test timeout for a button it could no
 * longer see — so the test's `finally` cleanup never ran and every later test
 * saw its reminders (CI, 2026-10-17).
 */
async function openAllSlots(page: Page) {
  const folded = page
    .getByRole('region', { name: 'Reminders' })
    .locator('[data-slot-key] > div:first-child > button[aria-expanded="false"]')
  const n = await folded.count()
  for (let i = 0; i < n; i++) {
    // Re-query each time: opening a slot re-renders the list.
    await folded.first().click()
    await expect(folded).toHaveCount(n - i - 1)
  }
}

/**
 * Press and hold a row until it is selected — the gesture that replaced a click
 * for selecting (Trent, 2026-09-11), since a click now considers the thought.
 *
 * The hold is held open by an assertion rather than a timer: the row going
 * `aria-selected` IS the 400ms elapsing, so there is nothing to tune and
 * nothing to race. Releasing afterwards lets the browser synthesise its click,
 * which is exactly the path the hook has to swallow — if it ever stopped
 * swallowing it, every test using this would consider the row it just selected.
 */
async function longPressRow(page: Page, row: Locator): Promise<void> {
  // Centred, not merely "in view": a row at the viewport's bottom edge sits
  // under the phone's fixed tab bar, and the press would land on that.
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const box = await row.boundingBox()
  if (!box) throw new Error('the row is not on screen')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await page.mouse.up()
}

// No task segment but what a test makes: tasks other specs left behind would
// otherwise show under the slots on some days (a Saturday, the default
// check-in day) and not others — see `hideStraySegmentTasks`.
// No reminder but the test's own either: the headline, the slots' "N of M",
// "Consider all N" and the empty state count every reminder on the page
// (`trashOpenReminders`).
// Slot labels are read inside `[data-slot-group]`: the Just now card names a
// just-added reminder's period too (2026-11-12).
test.beforeEach(async ({ authenticatedPage: page }) => {
  hideStraySegmentTasks()
  await trashOpenReminders(page)
})

test.describe('Reminders surface', () => {
  test('is a top-level page reachable from the nav', async ({ authenticatedPage: page }) => {
    // Desktop sidebar carries every destination; the mobile tab bar is checked
    // implicitly by sharing the same href.
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByRole('link', { name: 'Reminders' }).click()

    await page.waitForURL('/reminders')
    // The same top bar as Tasks — logo, undo, menu — with this surface's own pills.
    await expect(page.getByRole('img', { name: 'OpenTask' })).toBeVisible()
    await expect(page.getByRole('banner').getByRole('button', { name: /^Undo/ })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Reminders' })).toBeVisible()
  })

  test('explains itself when the user has no reminders', async ({ authenticatedPage: page }) => {
    await openReminders(page)

    await expect(
      page.getByRole('heading', { name: 'Reminders are thoughts, not tasks' }),
    ).toBeVisible()
    // The hint has to be actionable without documentation.
    await expect(page.getByText(/turn on/i)).toBeVisible()
  })

  test('groups by time slot, orders by prominence, and stays out of the task list', async ({
    authenticatedPage: page,
  }) => {
    const tConsiderTheEveningWind = uniqueTitle('Consider the evening wind-down')
    const tMorningSupplements = uniqueTitle('Morning supplements')
    const tMorningFocusAfternoonMeetings = uniqueTitle('Morning = Focus, Afternoon = Meetings')
    const tAThoughtWithNo = uniqueTitle('A thought with no hour')
    const ids = [
      await createReminder(page, {
        title: tConsiderTheEveningWind,
        due_at: todayAt(20, 30),
      }),
      await createReminder(page, { title: tMorningSupplements, due_at: todayAt(7), priority: 3 }),
      await createReminder(page, {
        title: tMorningFocusAfternoonMeetings,
        due_at: todayAt(7),
      }),
      // An explicit `rrule: null` is a deliberate no-schedule thought. Omitting
      // it would put the reminder in the default slot (2026-09-28).
      await createReminder(page, { title: tAThoughtWithNo, rrule: null }),
    ]

    try {
      await openReminders(page)

      // Slot headers carry the label and the boundary time — visible whether the
      // slot is open or folded.
      await expect(
        page.locator('[data-slot-group]').getByText('Early morning', { exact: true }),
      ).toBeVisible()
      // The boundary time is read from the slot header itself: a bare
      // getByText('7:00 AM') also matched the sidebar's build stamp
      // ("v0.2.1 · Oct 26, 7:00 AM") when CI happened to build at 7:00 (10-26).
      await expect(page.getByRole('button', { name: /^Early morning · 7:00 AM\b/ })).toBeVisible()
      await expect(page.getByText('Evening', { exact: true })).toBeVisible()
      // Un-slotted reminders get an honest group rather than disappearing.
      await expect(
        page.locator('[data-slot-group]').getByText('Anytime', { exact: true }),
      ).toBeVisible()

      // Priority is prominence: the higher-priority thought sits first inside
      // its slot. Nothing else about it shouts.
      //
      // Scoped to the Early morning card itself, not the page's first row
      // overall: groups render started-slots-then-later-slots (see
      // `summarizeReminders`), and before 7 AM local no real slot has
      // started, so the always-started "Anytime" card — holding the
      // unrelated "A thought with no hour" — would be first on the page
      // instead. The ordering claim this assertion makes is about priority
      // WITHIN a slot, which this scoping tests regardless of the hour.
      await openAllSlots(page)
      const earlyMorning = page.locator('[data-slot-group="Early morning"]')
      await expect(earlyMorning.locator('li[data-reminder-id]').first()).toContainText(
        tMorningSupplements,
      )

      // A reminder row is a circle and a sentence — no snooze affordance, no
      // due chip, nothing that treats it as an obligation.
      await expect(
        page.getByRole('button', { name: new RegExp(`defer "${tMorningSupplements}"`, 'i') }),
      ).toHaveCount(0)
      await expect(
        page.getByRole('button', { name: `Mark "${tMorningSupplements}" as considered` }),
      ).toBeVisible()

      // §7.3: the dashboard is tasks. Reminders live only on their own page.
      await page.goto('/')
      await expect(page.getByText(tMorningSupplements)).toHaveCount(0)
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('completing an item drops it out, undoes, and never enters the counts', async ({
    authenticatedPage: page,
  }) => {
    const tBreatheBeforeReplying = uniqueTitle('Breathe before replying')
    const tStandUpAndStretch = uniqueTitle('Stand up and stretch')
    // The header's count badges are rendered from the same data as the overdue
    // badge, and only after the task list has loaded — so reading them is a
    // settled measurement, not a race against an effect.
    const counts = page.getByRole('group', { name: 'Task counts' })
    await expect(counts).toBeVisible()
    const countsBefore = (await counts.textContent()) ?? ''

    // Due a few minutes ago: ordinary tasks with this date would be overdue
    // and counted. A reminder never is — that is the §6 carve-out. Both share
    // one computed moment (rather than each calling `inStartedSlot()`) so
    // they land in the very same slot regardless of a minute rolling over, or
    // a slot boundary being crossed, between the two calls.
    const dueAt = inStartedSlot()
    const ids = [
      await createReminder(page, { title: tBreatheBeforeReplying, due_at: dueAt }),
      await createReminder(page, { title: tStandUpAndStretch, due_at: dueAt }),
    ]

    try {
      // Two reminders now exist and are past due; the dashboard must not notice.
      await page.reload()
      await expect(counts).toHaveText(countsBefore)

      await openReminders(page)
      await openAllSlots(page)
      await expect(
        page.getByRole('button', { name: `Mark "${tBreatheBeforeReplying}" as considered` }),
      ).toBeVisible()

      // The slot's counter counts up ("1 of 2"), never down: the slot's size
      // stays put and the considered count climbs, like the bar beside it.
      const slot = page.locator('[data-slot-group]', { hasText: tStandUpAndStretch })
      const counter = slot.locator('span[aria-label*="considered"]')
      await expect(counter).toHaveText('0 of 2')

      await page
        .getByRole('button', { name: `Mark "${tBreatheBeforeReplying}" as considered` })
        .click()
      await expect(counter).toHaveText('1 of 2')

      // Completed items leave the slot rather than burying the rest. Matched by
      // the row element rather than by page text: undo toasts quote the title
      // back, so bare text would match the toast as well as the row.
      const consideredRow = page.locator('li[data-reminder-id]', {
        hasText: tBreatheBeforeReplying,
      })
      await expect(consideredRow).toHaveCount(0)
      await expect(
        page.locator('li[data-reminder-id]', { hasText: tStandUpAndStretch }),
      ).toBeVisible()

      // Completion is the ordinary complete/undo pipeline, so undo is offered —
      // and the page has to carry that pipeline itself now that it is standalone.
      // The toast names what was considered; a bare "Considered" would also match
      // the slot header's "Considered all".
      await expect(page.getByText(`Considered “${tBreatheBeforeReplying}”`)).toBeVisible()

      // The considered one sits behind the slot's counter, checked, and its
      // circle puts it back — the direct route when a tap was a slip and the
      // undo stack has moved on.
      await slot.getByRole('button', { name: 'Show 1 considered' }).click()
      await expect(
        slot.locator('li[data-considered-id]', { hasText: tBreatheBeforeReplying }),
      ).toBeVisible()
      await slot.getByRole('button', { name: `Put back "${tBreatheBeforeReplying}"` }).click()
      await expect(consideredRow).toBeVisible()
      await expect(counter).toHaveText('0 of 2')
      await expect(page.getByText(`Put back “${tBreatheBeforeReplying}”`)).toBeVisible()
      await expect(slot.getByRole('button', { name: /^(Show|Hide) \d+ considered$/ })).toHaveCount(
        0,
      )
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('a tap anywhere on a row considers it, and Undo puts it back', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtToTap = uniqueTitle('A thought to tap away')
    const tAThoughtLeftAlone = uniqueTitle('A thought left alone')
    const ids = [
      await createReminder(page, { title: tAThoughtToTap, due_at: todayAt(7) }),
      await createReminder(page, { title: tAThoughtLeftAlone, due_at: todayAt(7) }),
    ]

    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = (title: string) => page.locator('li[data-reminder-id]', { hasText: title })

      // Trent, 2026-09-11: "I should be able to just tap reminders pretty much
      // anywhere to mark them done." The click lands on the title, not the
      // circle, and does what the circle does.
      await row(tAThoughtToTap).click()
      await expect(page).toHaveURL(/\/reminders/)
      await expect(row(tAThoughtToTap)).toHaveCount(0)
      await expect(row(tAThoughtLeftAlone)).toBeVisible()
      await expect(page.getByText(`Considered \u201c${tAThoughtToTap}\u201d`)).toBeVisible()
      // A tap is not a selection: the bar never appears on the way.
      await expect(page.getByRole('button', { name: 'Cancel selection' })).toHaveCount(0)

      await toastUndo(page).click()
      await expect(row(tAThoughtToTap)).toBeVisible()
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('press and hold selects, and the bar acts on the selection', async ({
    authenticatedPage: page,
  }) => {
    const tFirstThoughtOfThe = uniqueTitle('First thought of the range')
    const tSecondThoughtOfThe = uniqueTitle('Second thought of the range')
    const tThirdThoughtOfThe = uniqueTitle('Third thought of the range')
    const ids = [
      await createReminder(page, { title: tFirstThoughtOfThe, due_at: todayAt(7) }),
      await createReminder(page, { title: tSecondThoughtOfThe, due_at: todayAt(7) }),
      await createReminder(page, { title: tThirdThoughtOfThe, due_at: todayAt(7) }),
    ]

    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = (title: string) => page.locator('li[data-reminder-id]', { hasText: title })

      // The hold turns selection mode on and checks the row. Crucially it does
      // NOT also consider it: the click the release synthesises is swallowed.
      await longPressRow(page, row(tFirstThoughtOfThe))
      await expect(page).toHaveURL(/\/reminders/)
      await expect(row(tFirstThoughtOfThe)).toBeVisible()
      await expect(row(tFirstThoughtOfThe).getByRole('checkbox')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Consider', exact: true })).toBeVisible()
      // Single selection offers Details; that is the deliberate way to open one.
      await expect(page.getByRole('button', { name: 'Details', exact: true })).toBeVisible()

      // Shift-click extends to a range, and the bar reports the count. Details
      // stays: several selected edit their schedule together.
      await row(tThirdThoughtOfThe).click({ modifiers: ['Shift'] })
      await expect(row(tSecondThoughtOfThe)).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByText('3 selected')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Details', exact: true })).toBeVisible()

      // Inside selection mode a plain click toggles, and never considers —
      // out here a tap is destructive, so it must not silently become one.
      await row(tSecondThoughtOfThe).click()
      await expect(row(tSecondThoughtOfThe)).toHaveAttribute('aria-selected', 'false')
      await expect(page.getByText('2 selected')).toBeVisible()
      await row(tSecondThoughtOfThe).click()
      await expect(page.getByText('3 selected')).toBeVisible()

      // One action considers the whole selection, and one Undo brings it all back.
      await page.getByRole('button', { name: 'Consider', exact: true }).click()
      await expect(row(tFirstThoughtOfThe)).toHaveCount(0)
      await expect(row(tThirdThoughtOfThe)).toHaveCount(0)
      await expect(page.getByText('Considered 3')).toBeVisible()
      await toastUndo(page).click()
      await expect(row(tFirstThoughtOfThe)).toBeVisible()
      await expect(row(tSecondThoughtOfThe)).toBeVisible()
      await expect(row(tThirdThoughtOfThe)).toBeVisible()

      // Escape clears a selection, and the circles come back with it — so the
      // next tap considers again rather than selecting.
      await longPressRow(page, row(tSecondThoughtOfThe))
      await expect(page.getByRole('button', { name: 'Consider', exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('button', { name: 'Consider', exact: true })).toHaveCount(0)
      await expect(row(tSecondThoughtOfThe).getByRole('checkbox')).toHaveCount(0)
      await expect(
        row(tSecondThoughtOfThe).getByRole('button', {
          name: `Mark "${tSecondThoughtOfThe}" as considered`,
        }),
      ).toBeVisible()
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('a fast run of clicks at one spot considers one reminder per click, through the ghost', async ({
    authenticatedPage: page,
  }) => {
    const tRunThoughtOne = uniqueTitle('Run thought one')
    const tRunThoughtTwo = uniqueTitle('Run thought two')
    const tRunThoughtThree = uniqueTitle('Run thought three')
    // Trent, 2026-11-20: "if I'm going through very quickly, sometimes it won't
    // register." A considered row used to hold its place, struck through and
    // inert, for its 180 ms collapse (so a double-click could not reach the
    // row that slid up) — and a fast run of taps at one spot is that same
    // gesture, so taps inside the collapse did nothing. Now the row leaves the
    // list at once and a ghost of it fades over the spot, taking no pointer
    // events: every click lands on the row now under it. A double-click on one
    // row considers two — the accepted cost; the toast's Undo is the recovery.
    // One shared moment, so all three land in the same slot.
    const dueAt = inStartedSlot()
    const ids = [
      await createReminder(page, { title: tRunThoughtOne, due_at: dueAt }),
      await createReminder(page, { title: tRunThoughtTwo, due_at: dueAt }),
      await createReminder(page, { title: tRunThoughtThree, due_at: dueAt }),
    ]
    const completions = async (id: number) =>
      (await (await page.request.get(`/api/tasks/${id}`)).json()).data.completion_count

    try {
      await openReminders(page)
      await openAllSlots(page)
      // The slot by its name: its rows leave it as they are considered.
      const slotName = await page
        .locator('[data-slot-group]', { hasText: tRunThoughtOne })
        .getAttribute('data-slot-group')
      const slot = page.locator(`[data-slot-group="${slotName}"]`)
      const counter = slot.locator('span[aria-label*="considered"]')
      await expect(counter).toHaveText('0 of 3')
      const rows = slot.locator('li[data-reminder-id]')
      const box = await rows.first().locator('[data-row-title]').boundingBox()
      if (!box) throw new Error('no row')
      const x = box.x + 8
      const y = box.y + box.height / 2

      // Each ghost removes itself when its fade ends (`animationend`,
      // src/lib/row-ghost.ts). Paused here, so the checks below always see
      // them — not only when a check wins the race with the fade — and the
      // later clicks must pass through ghosts still over the spot.
      const fadeHeld = await page.addStyleTag({
        content:
          '[data-row-ghost], [data-row-ghost] * { animation-play-state: paused !important; }',
      })

      // The first click: the row is gone from the list at once, and its ghost
      // is over the spot, out of the way of the pointer.
      await page.mouse.click(x, y)
      await expect(counter).toHaveText('1 of 3')
      const ghost = page.locator('[data-row-ghost]')
      await expect(ghost).toHaveCount(1)
      expect(await ghost.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
      // Two more at the same spot, as fast as a hand: each takes the next row.
      await page.mouse.click(x, y)
      await page.mouse.click(x, y)
      await expect(counter).toHaveText('3 of 3')
      await expect(ghost).toHaveCount(3)
      for (const id of ids) await expect.poll(() => completions(id)).toBe(1)
      // Let the fades run: the ghosts take themselves away.
      await fadeHeld.evaluate((el) => (el as Element).remove())
      await expect(ghost).toHaveCount(0)

      // Three toasts, one per click; the newest is the third's (sonner
      // stacks the newest first).
      await toastUndo(page).first().click()
      await expect(counter).toHaveText('2 of 3')
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('a thought the AI is still reading leaves like any other, and the surface keeps refreshing', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtTheAi = uniqueTitle('A thought the AI is still reading')
    const tAThoughtAddedAfterwards = uniqueTitle('A thought added afterwards')
    // Until 2026-11-20 three animations wanted the row's single `animation`
    // property — the leaving collapse, the AI pulse, the deep-link flash — and
    // a pulse that won stranded the row and held the surface's refresh shut.
    // The collapse is gone (the row leaves at once, its ghost fades apart from
    // it); this keeps the promise that a pulsing row leaves and the surface
    // keeps refreshing. `ai-to-process` is what the quick add sets on
    // everything it creates.
    const ids: number[] = [
      await createReminder(page, {
        title: tAThoughtTheAi,
        rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
        labels: ['ai-to-process'],
      }),
    ]
    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = page.locator(`li[data-reminder-id="${ids[0]}"]`)
      await expect(row).toHaveAttribute('data-ai-state', 'processing')

      await row.click()
      await expect(page.locator(`li[data-reminder-id="${ids[0]}"]`)).toHaveCount(0)

      // The proof that nothing is stuck: something created elsewhere still
      // reaches this screen. A held refresh would drop it in silence.
      const later = await createReminder(page, {
        title: tAThoughtAddedAfterwards,
        due_at: todayAt(7),
      })
      ids.push(later)
      await expect(page.locator(`li[data-reminder-id="${later}"]`)).toBeVisible({ timeout: 15000 })
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('a sweep reaches a folded slot, whose rows cannot report themselves gone', async ({
    authenticatedPage: page,
  }) => {
    const tFoldedThoughtOne = uniqueTitle('Folded thought one')
    const tFoldedThoughtTwo = uniqueTitle('Folded thought two')
    const tAThoughtAfterThe = uniqueTitle('A thought after the sweep')
    // "Considered all so far" takes every started slot, folded ones included —
    // and a folded slot renders no rows. Those ids leave at once, as every
    // considered row does now.
    const soFar = inStartedSlot()
    const ids: number[] = [
      await createReminder(page, { title: tFoldedThoughtOne, due_at: soFar }),
      await createReminder(page, { title: tFoldedThoughtTwo, due_at: soFar }),
    ]
    try {
      await openReminders(page)
      await openAllSlots(page)
      // Held by its label, not by the text of a row the sweep is about to take.
      const label = await page
        .locator('[data-slot-group]', { hasText: tFoldedThoughtOne })
        .getAttribute('data-slot-group')
      const slot = page.locator(`[data-slot-group="${label}"]`)
      await slot.getByRole('button', { expanded: true }).first().click()
      await expect(slot.locator('li[data-reminder-id]')).toHaveCount(0)

      await page.getByRole('button', { name: /^Consider all 2 waiting so far/ }).click()
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: /^Consider all 2$/ })
        .click()

      // The counters and the headline move even though no row was on screen.
      await expect(page.locator('[data-reminders-headline]')).toContainText('All clear for today')
      await expect(slot.locator('span[aria-label*="considered"]')).toHaveText('2 of 2')

      // And the surface is still listening: a thought created elsewhere still
      // reaches the headline. A refresh held behind a row that never reported
      // itself gone would drop it in silence. Read from the headline rather
      // than the row, since the slot it lands in is the folded one.
      ids.push(
        await createReminder(page, {
          title: tAThoughtAfterThe,
          due_at: soFar,
        }),
      )
      await expect(page.locator('[data-reminders-headline]')).toContainText('1 waiting so far', {
        timeout: 15000,
      })
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('two fast Enters on a focused row consider it once', async ({ authenticatedPage: page }) => {
    const tAThoughtEnteredTwice = uniqueTitle('A thought Entered twice')
    const tTheThoughtAfterIt = uniqueTitle('The thought after it')
    // Two Enters on one row before it has re-rendered must ask for one
    // completion — a recurring reminder would advance two occurrences for one
    // intention. Both events are dispatched in one task, so the pair arrives
    // before React re-renders (a considered row leaves the list at once since
    // 2026-11-20, so the second Enter can only reach it that fast) — the case
    // only the in-flight guard can catch.
    const ids = [
      await createReminder(page, {
        title: tAThoughtEnteredTwice,
        rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
        due_at: todayAt(7),
      }),
      await createReminder(page, { title: tTheThoughtAfterIt, due_at: todayAt(7) }),
    ]
    const completions = async (id: number) =>
      (await (await page.request.get(`/api/tasks/${id}`)).json()).data.completion_count

    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = page.locator(`li[data-reminder-id="${ids[0]}"]`)
      await row.focus()
      await row.evaluate((el) => {
        for (let i = 0; i < 2; i++) {
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        }
      })

      await expect(page.locator(`li[data-reminder-id="${ids[0]}"]`)).toHaveCount(0)
      await expect.poll(() => completions(ids[0])).toBe(1)

      // Focus went to the next row rather than falling to <body>, so the next
      // Tab does not start again from the top of the page.
      await expect
        .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-reminder-id')))
        .toBe(String(ids[1]))

      await toastUndo(page).click()
      await expect(page.locator(`li[data-reminder-id="${ids[0]}"]`)).toBeVisible()
      await expect.poll(() => completions(ids[0])).toBe(0)
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('?row=<id> (Show in list) brings that thought on screen without opening it', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtTheWidget = uniqueTitle('A thought the widget links to')
    const tAThoughtForAnother = uniqueTitle('A thought for another day')
    // Show in list's link (`?row=<id>`, `reminderInListHref`; it was the
    // widget's `?reminder=<id>`, which goes to the dashboard since
    // 2026-11-09). Two shapes: one in a slot, and one with no occurrence
    // today, which lives behind the "Not today" fold and so proves the link
    // opens whatever is hiding it.
    await page.setViewportSize({ width: 1280, height: 800 })
    const RRULE_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
    const today = DateTime.now().setZone(TEST_TZ).weekday - 1
    const anotherDay = RRULE_DAYS[(today + 3) % 7]
    const ids = [
      await createReminder(page, {
        title: tAThoughtTheWidget,
        rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
        due_at: todayAt(7),
      }),
      await createReminder(page, {
        title: tAThoughtForAnother,
        rrule: `FREQ=WEEKLY;BYDAY=${anotherDay};BYHOUR=7;BYMINUTE=0`,
      }),
    ]

    try {
      await page.goto(`/reminders?row=${ids[0]}`)
      const linked = page.locator(`li[data-reminder-id="${ids[0]}"]`)
      await expect(linked).toHaveAttribute('data-reminder-highlight', '')
      await expect(linked).toBeInViewport()
      // A link is a place to look, not an edit. Nothing opens.
      await expect(page.getByRole('dialog')).toHaveCount(0)
      // The param is spent, so a reload does not flash the same row again.
      await expect(page).toHaveURL('/reminders')

      await page.goto(`/reminders?row=${ids[1]}`)
      const folded = page.locator(`li[data-not-today-id="${ids[1]}"]`)
      await expect(folded).toHaveAttribute('data-reminder-highlight', '')
      await expect(folded).toBeInViewport()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page).toHaveURL('/reminders')

      // The link opened the fold; it did not take it over — closing it still works.
      await page
        .locator('[data-not-today]')
        .getByRole('button', { name: /Not today/ })
        .click()
      await expect(folded).toHaveCount(0)
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('headline, nav badge, and "Considered all so far" agree on waiting-so-far', async ({
    authenticatedPage: page,
  }) => {
    const tEarlierThoughtOne = uniqueTitle('Earlier thought one')
    const tEarlierThoughtTwo = uniqueTitle('Earlier thought two')
    // Two reminders whose time has already passed today — in a started slot
    // (or Anytime, before the first slot), so they count "so far".
    const soFar = inStartedSlot()
    const ids = [
      await createReminder(page, { title: tEarlierThoughtOne, due_at: soFar }),
      await createReminder(page, { title: tEarlierThoughtTwo, due_at: soFar }),
    ]

    try {
      await openReminders(page)
      const headline = page.locator('[data-reminders-headline]')
      await expect(headline).toContainText('2 waiting so far')
      // The sidebar badge (desktop nav) shows the same number.
      await expect(page.locator('[data-reminders-badge]').first()).toHaveText('2')
      // The day's bar starts empty: 0 of 2.
      await expect(headline.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')

      // The sweep asks first. Cancel changes nothing; confirm clears exactly
      // the waiting-so-far set.
      const sweep = page.getByRole('button', { name: /Consider all 2 waiting so far/ })
      await sweep.click()
      const dialog = page.getByRole('alertdialog')
      await expect(dialog).toContainText('Consider all 2 waiting so far?')
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toHaveCount(0)
      await expect(page.locator('li[data-reminder-id]')).toHaveCount(2)

      await sweep.click()
      await dialog.getByRole('button', { name: 'Consider all 2' }).click()
      await expect(page.getByText('Considered 2')).toBeVisible()
      await expect(page.locator('li[data-reminder-id]')).toHaveCount(0)
      await expect(page.locator('[data-reminders-badge]')).toHaveCount(0)
      // The bar filled with what was done.
      await expect(headline.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2')
      await expect(headline).toContainText('All clear for today')

      // Undo restores both, and the numbers follow.
      await toastUndo(page).click()
      await expect(page.locator('li[data-reminder-id]')).toHaveCount(2)
      await expect(headline).toContainText('2 waiting so far')
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('says "all clear" once today is done', async ({ authenticatedPage: page }) => {
    const tTheOnlyThoughtLeft = uniqueTitle('The only thought left')
    const id = await createReminder(page, { title: tTheOnlyThoughtLeft, due_at: todayAt(12) })

    try {
      await openReminders(page)
      await openAllSlots(page)
      await page
        .getByRole('button', { name: `Mark "${tTheOnlyThoughtLeft}" as considered` })
        .click()

      // Calm, not an error state — and distinctly not the "what is this?"
      // explainer, which would be wrong for someone who just finished.
      await expect(page.getByRole('heading', { name: 'All clear for today' })).toBeVisible()
      await expect(
        page.getByRole('heading', { name: 'Reminders are thoughts, not tasks' }),
      ).toHaveCount(0)
      // The slot is still there, finished, and opens to the considered thought
      // so a slip can be put back after the toast is gone.
      const slot = page.locator('[data-slot-group]').filter({ hasText: /1 of 1/ })
      await expect(slot).toBeVisible()
      // Slots are open by default now, so the finished one needs no unfolding —
      // its considered counter is right there.
      await expect(slot.getByRole('button', { expanded: true })).toBeVisible()
      await slot.getByRole('button', { name: 'Show 1 considered' }).click()
      await slot.getByRole('button', { name: `Put back "${tTheOnlyThoughtLeft}"` }).click()
      await expect(page.getByRole('option', { name: tTheOnlyThoughtLeft })).toBeVisible()
      // Time-agnostic: before noon the thought is "waiting later" and the
      // headline reads "Caught up until…"; after noon it is "1 waiting so far".
      // Either way its slot's hairline is back to none considered.
      const slotAfter = page
        .locator('[data-slot-group]')
        .filter({ has: page.getByRole('option', { name: tTheOnlyThoughtLeft }) })
      await expect(slotAfter.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')
      await expect(page.getByRole('heading', { name: 'All clear for today' })).toHaveCount(0)
    } finally {
      await deleteTasks(page, [id])
    }
  })

  test('every slot starts open, later ones included, and the page opens at the top', async ({
    authenticatedPage: page,
  }) => {
    // Both clocks on 13:00 (E2E-8b): the day's first periods have started and
    // its last has not, so there is a later, dimmed one to check (from 20:30
    // on there was none, and the check was skipped).
    await pinClocks(page, mostRecent(13, 0, TEST_TZ))
    const tAnEarlyUnfinishedThought = uniqueTitle('An early unfinished thought')
    const tAThoughtForMuch = uniqueTitle('A thought for much later')
    // One thought in the first slot of the day and one in the last, so the
    // assertion covers both a started slot and one whose time has not come.
    const ids = [
      await createReminder(page, { title: tAnEarlyUnfinishedThought, due_at: todayAt(7) }),
      await createReminder(page, { title: tAThoughtForMuch, due_at: todayAt(20, 30) }),
    ]

    try {
      await openReminders(page)
      const surface = page.getByRole('region', { name: 'Reminders' })

      // No slot is folded on arrival — the whole day is readable by scrolling.
      // This is the point: an unfinished morning thought must stay visible at
      // four in the afternoon without hunting for it. (Scoped to the slots: a
      // task segment's "Show N considered" is folded by design.)
      const slots = surface.locator('[data-slot-group]')
      await expect(slots.getByRole('button', { expanded: false })).toHaveCount(0)
      await expect(page.getByRole('option', { name: tAnEarlyUnfinishedThought })).toBeVisible()
      await expect(page.getByRole('option', { name: tAThoughtForMuch })).toBeVisible()
      // No scroll on arrival (Trent, 2026-09-22): it used to jump to the slot
      // the day was in, which at night is the bottom of the page.
      expect(await page.evaluate(() => window.scrollY)).toBe(0)

      // A later slot is dimmed rather than closed, and its items still act.
      const later = page.locator('[data-slot-group][data-slot-started="false"]').first()
      await expect(later).toHaveClass(/opacity-70/)

      // Folding one still works and sticks — the default is a default, not a lock.
      const first = slots.getByRole('button', { expanded: true }).first()
      await first.click()
      await expect(slots.getByRole('button', { expanded: false })).toHaveCount(1)
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('is no longer a chip in the dashboard view toggle', async ({ authenticatedPage: page }) => {
    const toggle = page.getByRole('group', { name: 'View mode' })

    await expect(toggle.getByRole('button')).toHaveText(['Now', 'Newest'])
  })

  test('a reminder with notes wears the notes mark after its title', async ({
    authenticatedPage: page,
  }) => {
    const tNotedThought = uniqueTitle('Noted thought')
    const tBlankNotedThought = uniqueTitle('Blank-noted thought')
    const tBareThought = uniqueTitle('Bare thought')
    const ids: number[] = []
    try {
      ids.push(
        await createReminder(page, {
          title: tNotedThought,
          notes: 'The detail behind it',
          due_at: inStartedSlot(),
        }),
      )
      ids.push(
        await createReminder(page, {
          title: tBlankNotedThought,
          notes: '  ',
          due_at: inStartedSlot(),
        }),
      )
      ids.push(await createReminder(page, { title: tBareThought, due_at: inStartedSlot() }))
      await openReminders(page)
      await openAllSlots(page)
      // By the row's text, which starts with its title (the circle holds none).
      const row = (title: string) =>
        page.locator('li[data-reminder-id]').filter({ hasText: new RegExp(`^${title}`) })
      await expect(row(tNotedThought).locator('[data-has-notes]')).toHaveCount(1)
      await expect(row(tNotedThought).getByLabel('Has notes')).toBeVisible()
      await expect(row(tBlankNotedThought)).toBeVisible()
      await expect(row(tBlankNotedThought).locator('[data-has-notes]')).toHaveCount(0)
      await expect(row(tBareThought).locator('[data-has-notes]')).toHaveCount(0)
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('a day bar segment goes to its period: opens it if folded, header under the top bar', async ({
    authenticatedPage: page,
  }) => {
    // Short enough that the last period starts well below the fold.
    await page.setViewportSize({ width: 1280, height: 600 })
    const slotsRes = await page.request.get('/api/time-slots')
    const slots = (
      (await slotsRes.json()).data.time_slots as { id: number; label: string; start_time: string }[]
    ).sort((a, b) => a.start_time.localeCompare(b.start_time))
    expect(slots.length).toBeGreaterThan(1)
    const last = slots[slots.length - 1]
    const seg = uniqueTitle('Segment test')

    const ids: number[] = []
    try {
      // Several per period, so every section has height and the last one is
      // off screen at first.
      for (const slot of slots) {
        const [hour, minute] = slot.start_time.split(':').map(Number)
        // The last period gets enough rows that its header can reach the top
        // of the page at all — a short last section stops at the page's end.
        const count = slot === last ? 12 : 4
        for (let i = 0; i < count; i++) {
          ids.push(
            await createReminder(page, {
              title: `${seg} ${i + 1} — ${slot.label}`,
              due_at: todayAt(hour, minute),
            }),
          )
        }
      }
      await openReminders(page)
      const bar = page.getByRole('group', { name: 'Go to a period' })
      const lastSection = page.locator(`[data-slot-key="${last.id}"]`)
      await expect(lastSection).not.toBeInViewport()

      // Fold the last period first: the segment must open it again.
      await lastSection.getByRole('button', { expanded: true }).click()
      await expect(lastSection.getByRole('button', { expanded: false })).toBeVisible()
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(lastSection).not.toBeInViewport()

      // Keyboard first: from the top of the page the bar is on screen, so
      // focusing a segment scrolls nothing and the move is all Enter's.
      const segment = bar.getByRole('button', { name: new RegExp(`^Go to ${last.label}, `) })
      await expect(segment).toHaveCount(1)
      await segment.focus()
      await page.keyboard.press('Enter')
      await expect(lastSection.getByRole('button', { expanded: true })).toBeVisible()
      await expect(lastSection.getByText(`${seg} 1 — ${last.label}`)).toBeVisible()
      await expect(lastSection).toBeInViewport()
      // The header lands at the section's own scroll margin: clear of the
      // sticky top bar, not under it. Polled, since the scroll is smooth.
      const margin = await lastSection.evaluate((el) =>
        parseFloat(getComputedStyle(el).scrollMarginTop),
      )
      const header = page.getByRole('banner')
      await expect(async () => {
        const top = (await lastSection.boundingBox())!.y
        const barBox = (await header.boundingBox())!
        expect(top).toBeGreaterThanOrEqual(barBox.y + barBox.height)
        expect(Math.round(top)).toBe(Math.round(margin))
      }).toPass()

      // A click, on the same segment again after scrolling away, goes again.
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(lastSection).not.toBeInViewport()
      await segment.click()
      await expect(lastSection).toBeInViewport()
      // Let the smooth scroll land before scrolling away again: "in the
      // viewport" is already true part-way through it, and a jump to the top
      // issued mid-animation does not stick (the page came to rest 16px down
      // in CI, twice, on 2026-11-12 with tracing on).
      await expect(async () => {
        expect(Math.round((await lastSection.boundingBox())!.y)).toBe(Math.round(margin))
      }).toPass()

      // And the move is one-shot: the slot list remounting (a search typed
      // and cleared) must not replay it.
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
      const search = page.getByRole('textbox', { name: 'Search reminders' })
      await search.fill(seg)
      await expect(page.locator('[data-reminders-headline]')).toHaveCount(0)
      await search.fill('')
      await expect(page.locator('[data-reminders-headline]')).toBeVisible()
      await expect(lastSection).not.toBeInViewport()
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('?slot=<slotId> brings that slot’s section into view', async ({
    authenticatedPage: page,
  }) => {
    // The widget's per-slot header deep link. `slotGroupKey` (reminder-slots.ts)
    // gives every slot group its identity from the Time Slot's numeric id, so
    // the link's target is that id, not a label or index.
    await page.setViewportSize({ width: 1280, height: 800 })
    const slotsRes = await page.request.get('/api/time-slots')
    expect(slotsRes.ok()).toBeTruthy()
    const slots = (
      (await slotsRes.json()).data.time_slots as { id: number; label: string; start_time: string }[]
    ).sort((a, b) => a.id - b.id)
    expect(slots.length).toBeGreaterThan(1)
    const target = slots[slots.length - 1] // latest slot — furthest down the page
    const deepLink = uniqueTitle('Deep-link test')

    const ids: number[] = []
    try {
      // One reminder per slot (due at that slot's own start time), so the
      // target sits below several other slot cards rather than trivially
      // being on-screen already.
      for (const slot of slots) {
        const [hour, minute] = slot.start_time.split(':').map(Number)
        ids.push(
          await createReminder(page, {
            title: `${deepLink} — ${slot.label}`,
            due_at: todayAt(hour, minute),
          }),
        )
      }

      await page.goto(`/reminders?slot=${target.id}`)
      const section = page.locator(`[data-slot-key="${target.id}"]`)
      await expect(section).toBeInViewport()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      // The param is spent, so a reload does not re-trigger the scroll.
      await expect(page).toHaveURL('/reminders')
    } finally {
      await deleteTasks(page, ids)
    }
  })
})

/**
 * The Reminders page shares the Tasks page's top bar (logo, undo with its
 * count, menu) rather than a bare title. The header Undo is a second route to
 * the same undo pipeline the toast uses; this drives that route end to end.
 */
test.describe('Reminders top bar', () => {
  test('shows this surface\u2019s pills and undoes a consideration from the header', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtForThe = uniqueTitle('A thought for the top bar')
    await page.setViewportSize({ width: 1280, height: 800 })
    // In a started slot (see `inStartedSlot`) — the "Reminder counts" pill
    // this test checks only appears once something counts toward "so far".
    const id = await createReminder(page, {
      title: tAThoughtForThe,
      due_at: inStartedSlot(),
    })
    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = page.getByRole('option', { name: tAThoughtForThe })
      await expect(row).toBeVisible()
      // The banner's Undo, not the toast's: once a consideration toasts, both exist.
      const undo = page.getByRole('banner').getByRole('button', { name: /^Undo/ })
      await expect(undo).toHaveAccessibleName('Undo')

      // The waiting pill is neutral and carries the same number as the nav badge.
      const counts = page.getByRole('group', { name: 'Reminder counts' })
      await expect(counts).toBeVisible()
      const waiting = await counts.locator('span').first().innerText()
      await expect(page.locator('[data-reminders-badge]:visible').first()).toHaveText(waiting)

      await row.getByRole('button', { name: `Mark "${tAThoughtForThe}" as considered` }).click()
      await expect(row).toHaveCount(0)
      await expect(undo).toHaveAccessibleName('Undo (1 available)')
      // The green pill is the day's score, and the popover spells it out.
      await counts.click()
      await expect(counts.getByText(/^1\/\d+$/)).toBeVisible()
      await expect(page.getByRole('dialog')).toContainText(/1 of \d+ considered today/)
      await page.keyboard.press('Escape')

      await undo.click()
      await expect(row).toBeVisible()
      await expect(undo).toHaveAccessibleName('Undo')
    } finally {
      await deleteTasks(page, [id])
    }
  })
})

/**
 * The selection bar on a phone at the iOS app's 119% text (a 19.04px root,
 * ios/OpenTask/WebView.swift): "Considered · Details · trash" fills a 375
 * bar, and Clear, the last item of the wrapping row, fell to a row of its own
 * (Trent's phone, 2026-10-26). It sits on the pill's corner, level with the
 * verbs, whether one row or two are selected.
 */
test.describe('Reminders selection bar on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('Clear stays level with the first row of verbs at a large text size', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtForThe = uniqueTitle('A thought for the phone bar')
    const tAnotherForThePhone = uniqueTitle('Another for the phone bar')
    const tLink = uniqueTitle('Read this thread later')
    const ids = [
      await createReminder(page, { title: tAThoughtForThe, due_at: todayAt(7) }),
      await createReminder(page, { title: tAnotherForThePhone, due_at: todayAt(7) }),
      await createReminder(page, {
        title: `${tLink} https://social.example.com/sample_account/status/1234567890123456789?s=20&t=AbCdEfGhIjKlMnOpQrStUv`,
        due_at: todayAt(7),
      }),
    ]
    try {
      await openReminders(page)
      await page.evaluate(() => (document.documentElement.style.fontSize = '19.04px'))
      await openAllSlots(page)
      const row = (title: string) => page.locator('li[data-reminder-id]', { hasText: title })
      await longPressRow(page, row(tAThoughtForThe))
      await expect(page.getByRole('button', { name: 'Consider', exact: true })).toBeVisible()
      await expectCancelOnTopLine(page, 'one selected', { oneRow: true })
      await row(tAnotherForThePhone).click()
      await expect(page.getByText('2 selected')).toBeVisible()
      await expectCancelOnTopLine(page, 'two selected')
      await page.getByRole('button', { name: 'Cancel selection' }).click()
      await expect(page.locator('[data-selection-sheet]')).toHaveCount(0)

      // With a link in a reminder's title on the page, the page stays a
      // phone's width, and so does the editor sheet opened over it. On Trent's
      // phone a page wider than the screen let the app be zoomed out, and the
      // sheet opened in that state squeezed the page to half the screen.
      await expect(row(tLink)).toBeVisible()
      await longPressRow(page, row(tAThoughtForThe))
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      const sheet = page.getByRole('dialog', { name: 'Reminder' })
      await expect(sheet).toBeVisible()
      const widths = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }))
      expect(widths.scroll, 'the page scrolls sideways under the sheet').toBeLessThanOrEqual(
        widths.client,
      )
      const box = (await sheet.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(375)
      await sheet.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(sheet).toHaveCount(0)
    } finally {
      await deleteTasks(page, ids)
    }
  })
})

/**
 * A slot's "Considered all" is the other sweep, and it confirms the same way.
 * The dialog names the slot and the number so the scope is in the sentence.
 */
test.describe('Considered all confirms', () => {
  test('a slot sweep asks first, names the slot, and honours cancel', async ({
    authenticatedPage: page,
  }) => {
    const tSweepThoughtOne = uniqueTitle('Sweep thought one')
    const tSweepThoughtTwo = uniqueTitle('Sweep thought two')
    const ids = [
      await createReminder(page, { title: tSweepThoughtOne, due_at: todayAt(7) }),
      await createReminder(page, { title: tSweepThoughtTwo, due_at: todayAt(7) }),
    ]
    try {
      await openReminders(page)
      await openAllSlots(page)
      const sweep = page.getByRole('button', { name: /^Consider all 2 in .+$/ })
      await sweep.click()
      const dialog = page.getByRole('alertdialog')
      await expect(dialog).toContainText(/Consider all 2 in .+\?/)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toHaveCount(0)
      await expect(page.locator('li[data-reminder-id]')).toHaveCount(2)

      await sweep.click()
      await dialog.getByRole('button', { name: 'Consider all 2' }).click()
      await expect(page.getByText('Considered 2')).toBeVisible()
      await expect(page.locator('li[data-reminder-id]')).toHaveCount(0)
    } finally {
      await deleteTasks(page, ids)
    }
  })
})

/**
 * A reminder can be got rid of from its own surface (Trent, 2026-09-05: the
 * bar had Considered and Details and no trash can). The bar's Trash is a soft
 * delete with one Undo, like the task bar's.
 */
test.describe('Reminders trash', () => {
  test('the bar moves a selection to Trash, and Undo brings it back', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtToLet = uniqueTitle('A thought to let go of')
    const tAThoughtToKeep = uniqueTitle('A thought to keep')
    const ids = [
      await createReminder(page, { title: tAThoughtToLet, due_at: todayAt(7) }),
      await createReminder(page, { title: tAThoughtToKeep, due_at: todayAt(7) }),
    ]
    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = (title: string) => page.locator('li[data-reminder-id]', { hasText: title })
      await longPressRow(page, row(tAThoughtToLet))
      // The row and the toast are optimistic; the server's answer is what
      // the API check below depends on (on the dev server a first hit of a
      // route compiles it, which can take seconds), so wait for it by name.
      const deleted = page.waitForResponse((r) => r.url().includes('/api/tasks/bulk/delete'))
      await page.getByRole('button', { name: 'Move to Trash' }).click()
      await expect(row(tAThoughtToLet)).toHaveCount(0)
      await expect(row(tAThoughtToKeep)).toBeVisible()
      await expect(page.getByText(`Moved \u201c${tAThoughtToLet}\u201d to Trash`)).toBeVisible()
      await deleted
      await expect
        .poll(
          async () =>
            (await (await page.request.get(`/api/tasks/${ids[0]}`)).json()).data.deleted_at,
        )
        .not.toBeNull()

      const undone = page.waitForResponse((r) => r.url().includes('/api/undo'))
      await toastUndo(page).click()
      await expect(row(tAThoughtToLet)).toBeVisible()
      await undone
      await expect
        .poll(
          async () =>
            (await (await page.request.get(`/api/tasks/${ids[0]}`)).json()).data.deleted_at,
        )
        .toBeNull()
    } finally {
      await deleteTasks(page, ids)
    }
  })
})

/**
 * A reminder's own details (Trent, 2026-09-05): "there should be a reminder
 * detail page but then we also need an accompanying modal that kind of works
 * the same way… based on the same component". The bar's Details opens the
 * editor in a dialog; the same editor is the page at /tasks/:id. It speaks a
 * reminder's vocabulary — which days, which slot — not a task's.
 */
test.describe('Reminder details', () => {
  const taskField = async (page: Page, id: number, field: string) =>
    (await (await page.request.get(`/api/tasks/${id}`)).json()).data[field]

  test('Details opens the editor; moving it to another slot moves the row, and Undo moves it back', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtForThe = uniqueTitle('A thought for the evening')
    await page.setViewportSize({ width: 1280, height: 800 })
    const id = await createReminder(page, {
      title: tAThoughtForThe,
      rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
      due_at: todayAt(7),
    })
    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = (slot: string) =>
        page.locator(`[data-slot-group="${slot}"] li[data-reminder-id]`, {
          hasText: tAThoughtForThe,
        })
      await longPressRow(page, row('Early morning'))
      await page.getByRole('button', { name: 'Details', exact: true }).click()

      const dialog = page.getByRole('dialog', { name: 'Reminder' })
      await expect(dialog).toBeVisible()
      // The editor reads the stored rule back in its own terms, and offers
      // nothing that treats the thought as an obligation.
      await expect(dialog.locator('[data-cadence="daily"]')).toHaveAttribute('aria-pressed', 'true')
      await expect(dialog.locator('[data-slot-label="Early morning"]')).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(dialog.getByRole('button', { name: /defer/i })).toHaveCount(0)

      // A slot pick is staged, not saved; dismissing with it pending asks first.
      await dialog.locator('[data-slot-label="Evening"]').click()
      await expect(dialog.locator('[data-reminder-summary]')).toHaveText(/Every day · Evening/)
      await page.keyboard.press('Escape')
      const unsaved = page.getByRole('alertdialog', { name: 'Unsaved Changes' })
      await expect(unsaved).toBeVisible()
      await unsaved.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeVisible()

      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect.poll(() => taskField(page, id, 'anchor_time')).toBe('20:30')
      // The surface re-groups when its own refresh lands, after the save's
      // response — wait for the row to leave its old slot before opening the
      // folded ones, or the new slot may not exist yet to be opened.
      await expect(row('Early morning')).toHaveCount(0)
      await openAllSlots(page)
      await expect(row('Evening')).toBeVisible()

      await toastUndo(page).click()
      await expect.poll(() => taskField(page, id, 'anchor_time')).toBe('07:00')
      await expect(row('Evening')).toHaveCount(0)
      await openAllSlots(page)
      await expect(row('Early morning')).toBeVisible()
    } finally {
      await deleteTasks(page, [id])
    }
  })

  test('hold then Details opens the editor, and a row says when it is not every day', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtForSome = uniqueTitle('A thought for some days')
    const tAThoughtForEvery = uniqueTitle('A thought for every day')
    await page.setViewportSize({ width: 1280, height: 800 })
    // Today and the day after, so the weekly one is on today's list whatever
    // day the suite runs; the mark shows both codes.
    const CODES = ['M', 'Tu', 'W', 'Th', 'F', 'Sa', 'Su']
    const RRULE_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
    const today = DateTime.now().setZone(TEST_TZ).weekday - 1
    const other = (today + 2) % 7
    const days = [today, other].sort((a, b) => a - b)
    const ids = [
      await createReminder(page, {
        title: tAThoughtForSome,
        rrule: `FREQ=WEEKLY;BYDAY=${days.map((d) => RRULE_DAYS[d]).join(',')};BYHOUR=7;BYMINUTE=0`,
        due_at: todayAt(7),
      }),
      await createReminder(page, {
        title: tAThoughtForEvery,
        rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
        due_at: todayAt(7),
      }),
    ]
    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = (title: string) => page.locator('li[data-reminder-id]', { hasText: title })
      await expect(row(tAThoughtForSome).locator('[data-cadence-mark]')).toHaveText(
        days.map((d) => CODES[d]).join(', '),
      )
      await expect(row(tAThoughtForEvery).locator('[data-cadence-mark]')).toHaveCount(0)

      // Hold, then Details: the only way in to a reminder's editor now that a
      // plain tap considers it (Trent, 2026-09-11: "we just tap and hold and
      // then click Details with the item checked").
      await longPressRow(page, row(tAThoughtForEvery))
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Reminder' })
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText(tAThoughtForEvery)
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toHaveCount(0)

      // The row is still selected behind the closed editor — the hold said so
      // and nothing since has said otherwise — and Escape is the way out.
      await expect(page.getByRole('button', { name: 'Cancel selection' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('button', { name: 'Cancel selection' })).toHaveCount(0)

      // Neither the hold nor the editor considered anything: the thoughts are
      // both still on the surface with no completion behind them.
      await expect(row(tAThoughtForEvery)).toBeVisible()
      await expect(row(tAThoughtForSome)).toBeVisible()
      expect(await taskField(page, ids[0], 'completion_count')).toBe(0)
      expect(await taskField(page, ids[1], 'completion_count')).toBe(0)
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('the keyboard reaches a reminder with no pointer at all', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtForThe = uniqueTitle('A thought for the keyboard')
    await page.setViewportSize({ width: 1280, height: 800 })
    const id = await createReminder(page, {
      title: tAThoughtForThe,
      due_at: todayAt(7),
    })
    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = page.locator(`li[data-reminder-id="${id}"]`)

      // A press-and-hold has no keyboard equivalent, so the row offers the
      // destination directly: Cmd/Ctrl+Enter opens its details.
      await row.press('ControlOrMeta+Enter')
      const dialog = page.getByRole('dialog', { name: 'Reminder' })
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText(tAThoughtForThe)
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toHaveCount(0)

      // And Enter on the focused row is the tap.
      await row.press('Enter')
      await expect(page.locator(`li[data-reminder-id="${id}"]`)).toHaveCount(0)
      await expect(page.getByText(`Considered \u201c${tAThoughtForThe}\u201d`)).toBeVisible()
      await toastUndo(page).click()
      await expect(page.locator(`li[data-reminder-id="${id}"]`)).toBeVisible()
    } finally {
      await deleteTasks(page, [id])
    }
  })

  test('several selected edit their schedule together, each keeping its own days', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtEveryDay = uniqueTitle('A thought every day')
    const tAThoughtOnSome = uniqueTitle('A thought on some days')
    await page.setViewportSize({ width: 1280, height: 800 })
    const RRULE_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
    const today = DateTime.now().setZone(TEST_TZ).weekday - 1
    const weeklyDays = [today, (today + 3) % 7].sort((a, b) => a - b).map((d) => RRULE_DAYS[d])
    const ids = [
      await createReminder(page, {
        title: tAThoughtEveryDay,
        rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
        due_at: todayAt(7),
      }),
      await createReminder(page, {
        title: tAThoughtOnSome,
        rrule: `FREQ=WEEKLY;BYDAY=${weeklyDays.join(',')};BYHOUR=7;BYMINUTE=0`,
        due_at: todayAt(7),
      }),
    ]
    const taskField = async (id: number, field: string) =>
      (await (await page.request.get(`/api/tasks/${id}`)).json()).data[field]
    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = (title: string) => page.locator('li[data-reminder-id]', { hasText: title })
      await longPressRow(page, row(tAThoughtEveryDay))
      // Cmd/Ctrl-click still adds to a selection, as on the dashboard.
      await row(tAThoughtOnSome).click({ modifiers: ['ControlOrMeta'] })
      await expect(page.getByText('2 selected')).toBeVisible()
      await page.getByRole('button', { name: 'Details', exact: true }).click()

      const dialog = page.getByRole('dialog', { name: 'Reminders', exact: true })
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText('2 reminders')
      // They disagree on days and agree on the slot; the chips say exactly that.
      await expect(dialog.locator('[data-reminder-summary]')).toHaveText(
        /Different days · Early morning/,
      )
      await expect(dialog.locator('[data-cadence][aria-pressed="true"]')).toHaveCount(0)
      await expect(dialog.locator('[data-slot-label="Early morning"]')).toHaveAttribute(
        'aria-pressed',
        'true',
      )

      await dialog.locator('[data-slot-label="Evening"]').click()
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect(page.getByText('Updated 2 reminders')).toBeVisible()
      await expect.poll(() => taskField(ids[0], 'anchor_time')).toBe('20:30')
      await expect.poll(() => taskField(ids[1], 'anchor_time')).toBe('20:30')
      // The weekly one is still weekly on its own days.
      expect(await taskField(ids[1], 'rrule')).toBe(
        `FREQ=WEEKLY;BYDAY=${weeklyDays.join(',')};BYHOUR=20;BYMINUTE=30`,
      )

      await toastUndo(page).click()
      await expect.poll(() => taskField(ids[0], 'anchor_time')).toBe('07:00')
      await expect.poll(() => taskField(ids[1], 'anchor_time')).toBe('07:00')
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('a thought typed into the quick add is a daily reminder in the default slot', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    // The quick add sends only the words; the server puts the thought in the
    // user's default reminder slot (Settings → Default reminder period, 2026-09-28) —
    // not the slot current right now. Pick a default that is deliberately NOT
    // the first period, so the fallback cannot pass this by accident.
    const slots = (await (await page.request.get('/api/time-slots')).json()).data.time_slots as {
      id: number
      label: string
      start_time: string
    }[]
    const chosen = slots[slots.length - 1]
    let id: number | null = null
    try {
      await setPreferencesForTest(page, { default_reminder_slot_id: chosen.id })
      // The toast names the slot from the view's own `timeSlots`, which stay
      // empty until `/api/time-slots` answers — and the box is live before
      // that. The heading shows only once the view has mounted and started
      // that fetch.
      await waitForGetsSettled(
        page,
        '/api/time-slots',
        () => page.goto('/reminders'),
        page.getByRole('region', { name: 'Reminders' }).getByRole('heading').first(),
      )
      const input = page.getByRole('textbox', { name: 'Add a reminder' })
      const title = uniqueTitle('A thought typed in place')
      await input.fill(title)
      // Armed before the Enter, and the id taken first, so `finally` can always trash the row.
      const posted = waitForTaskCreate(page)
      await input.press('Enter')
      const response = await posted
      id = (await response.json()).data.id as number
      // The quick add sends only the words (and `enrich`) — no schedule.
      expect(response.request().postDataJSON()).not.toHaveProperty('rrule')
      // Named in the toast the moment the server answers: the default slot.
      await expect(page.getByText(`Added to ${chosen.label}`)).toBeVisible()
      const task = (await (await page.request.get(`/api/tasks/${id}`)).json()).data
      expect(task.is_reminder).toBe(true)
      const [hour, minute] = chosen.start_time.split(':').map(Number)
      expect(task.rrule).toBe(`FREQ=DAILY;BYHOUR=${hour};BYMINUTE=${minute}`)
      // One reminder made, not two.
      expect(await openRemindersTitled(page, title)).toEqual([id])
    } finally {
      if (id) await deleteTasks(page, [id])
    }
  })

  test('a one-time thought from the form stays unscheduled — it never takes the default slot', async ({
    authenticatedPage: page,
  }) => {
    // The server gives a reminder with NO rrule the default slot (2026-09-28),
    // so the form's "Once" must send an explicit `rrule: null` to say "no
    // schedule on purpose". Dropping the null would silently turn every
    // one-time thought into a daily one.
    await page.setViewportSize({ width: 1280, height: 800 })
    let id: number | null = null
    try {
      await openReminders(page)
      await page.getByRole('button', { name: 'Add Reminder' }).click()
      const dialog = page.getByRole('dialog', { name: 'New reminder' })
      await expect(dialog).toBeVisible()
      const title = uniqueTitle('A one-off thought')
      await dialog.getByRole('textbox', { name: 'Reminder text' }).fill(title)
      await dialog.locator('[data-cadence="once"]').click()
      // Armed before the click, and the id taken first, so `finally` can always trash the row.
      const posted = waitForTaskCreate(page)
      await dialog.getByRole('button', { name: 'Add reminder' }).click()
      const response = await posted
      id = (await response.json()).data.id as number
      expect(response.request().postDataJSON().rrule).toBeNull()
      const task = (await (await page.request.get(`/api/tasks/${id}`)).json()).data
      expect(task.rrule).toBeNull()
      // One reminder made, not two.
      expect(await openRemindersTitled(page, title)).toEqual([id])
      await expect(
        page.locator('[data-slot-group]').getByText('Anytime', { exact: true }),
      ).toBeVisible()
    } finally {
      if (id) await deleteTasks(page, [id])
    }
  })

  test('Add Reminder opens the form in place; a weekly thought lands under Not today until its day', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const RRULE_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
    const today = DateTime.now().setZone(TEST_TZ).weekday - 1
    const tomorrow = (today + 1) % 7
    const title = uniqueTitle('A thought for tomorrow')
    let id: number | null = null
    try {
      await openReminders(page)
      // The sidebar's button is this surface's: it says so and stays here.
      await page.getByRole('button', { name: 'Add Reminder' }).click()
      await expect(page).toHaveURL(/\/reminders/)
      const dialog = page.getByRole('dialog', { name: 'New reminder' })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('textbox', { name: 'Reminder text' }).fill(title)
      await dialog.locator('[data-cadence="weekly"]').click()
      await dialog.locator(`[data-weekday="${tomorrow}"]`).click()
      // Armed before the click, and the id taken at once, so `finally` can always trash the row.
      const posted = waitForTaskCreate(page)
      await dialog.getByRole('button', { name: 'Add reminder' }).click()
      id = (await (await posted).json()).data.id as number
      await expect(dialog).toHaveCount(0)

      // Not on today's list; reachable under the fold, with its day as the mark.
      await expect(page.locator('li[data-reminder-id]', { hasText: title })).toHaveCount(0)
      const fold = page.locator('[data-not-today]')
      await expect(fold).toBeVisible()
      await fold.getByRole('button', { name: /Not today/ }).click()
      const entry = fold.locator('[data-not-today-id]', { hasText: title })
      await expect(entry).toBeVisible()
      await expect(entry).toHaveAttribute('data-not-today-id', String(id))
      const task = (await (await page.request.get(`/api/tasks/${id}`)).json()).data
      expect(task.rrule).toContain(`BYDAY=${RRULE_DAYS[tomorrow]}`)

      // A click opens its editor — that is what the fold is for.
      await entry.getByRole('button').click()
      await expect(page.getByRole('dialog', { name: 'Reminder', exact: true })).toContainText(title)
    } finally {
      if (id) await deleteTasks(page, [id])
    }
  })

  test('priority is the same five values, and reads as prominence in the slot', async ({
    authenticatedPage: page,
  }) => {
    const tAQuietThought = uniqueTitle('A quiet thought')
    const tAThoughtToLift = uniqueTitle('A thought to lift')
    await page.setViewportSize({ width: 1280, height: 800 })
    const ids = [
      await createReminder(page, {
        title: tAQuietThought,
        rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
        due_at: todayAt(7),
      }),
      await createReminder(page, {
        title: tAThoughtToLift,
        rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
        due_at: todayAt(7),
      }),
    ]
    const taskField = async (id: number, field: string) =>
      (await (await page.request.get(`/api/tasks/${id}`)).json()).data[field]
    try {
      await openReminders(page)
      await openAllSlots(page)
      const rows = page.locator('[data-slot-group="Early morning"] li[data-reminder-id]')
      await expect(rows.nth(0)).toContainText(tAQuietThought)

      await longPressRow(page, rows.nth(1))
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Reminder', exact: true })
      await expect(dialog.locator('[data-priority-chip="0"]')).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      // Priority also paces the period's nag (Trent, 2026-10-22), and says so.
      await expect(
        dialog.getByText(
          'Medium and up notify you by name until considered. Higher repeats sooner.',
        ),
      ).toBeVisible()
      await dialog.locator('[data-priority-chip="3"]').click()
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect.poll(() => taskField(ids[1], 'priority')).toBe(3)
      // Higher priority sits first in the slot, and nothing else about it shouts.
      await expect(rows.nth(0)).toContainText(tAThoughtToLift)

      await toastUndo(page).click()
      await expect.poll(() => taskField(ids[1], 'priority')).toBe(0)
    } finally {
      await deleteTasks(page, ids)
    }
  })

  test('a one-time thought reads as Once and can start repeating in its own slot', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtWithA = uniqueTitle('A thought with a date but no rule')
    await page.setViewportSize({ width: 1280, height: 800 })
    const id = await createReminder(page, {
      title: tAThoughtWithA,
      due_at: todayAt(12),
    })
    try {
      await openReminders(page)
      await openAllSlots(page)
      await longPressRow(page, page.locator('li[data-reminder-id]', { hasText: tAThoughtWithA }))
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Reminder' })
      await expect(dialog.locator('[data-cadence="once"]')).toHaveAttribute('aria-pressed', 'true')
      // A one-time thought keeps whatever time it has; there is no slot to pick.
      await expect(dialog.locator('[data-slot-chip]')).toHaveCount(0)

      // Repeating it lights the slot its due time already falls in.
      await dialog.locator('[data-cadence="daily"]').click()
      await expect(dialog.locator('[data-slot-label="Midday"]')).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect.poll(() => taskField(page, id, 'rrule')).toBe('FREQ=DAILY;BYHOUR=12;BYMINUTE=0')
    } finally {
      await deleteTasks(page, [id])
    }
  })

  test('the page is the same editor, and "Make this a task" hands it to the task editor', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtThatBecame = uniqueTitle('A thought that became a task')
    await page.setViewportSize({ width: 1280, height: 800 })
    const id = await createReminder(page, {
      title: tAThoughtThatBecame,
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      due_at: todayAt(9),
    })
    try {
      // The slot chips arrive with the page's own time-slots fetch.
      const slots = page.waitForResponse((r) => r.url().includes('/api/time-slots'))
      await page.goto(`/tasks/${id}`)
      await expect(page.getByRole('heading', { name: 'Reminder' })).toBeVisible()
      await expect(page.locator('[data-cadence="daily"]')).toHaveAttribute('aria-pressed', 'true')
      await slots
      await expect(page.locator('[data-slot-label="Morning"]')).toHaveAttribute(
        'aria-pressed',
        'true',
      )

      await page.getByRole('button', { name: 'Make this a task' }).click()
      // Same URL, now the task editor — where project, labels and priority live.
      await expect(page.getByRole('heading', { name: 'Task Details' })).toBeVisible()
      await expect.poll(() => taskField(page, id, 'is_reminder')).toBe(false)

      await toastUndo(page).click()
      await expect(page.getByRole('heading', { name: 'Reminder' })).toBeVisible()
      await expect.poll(() => taskField(page, id, 'is_reminder')).toBe(true)
    } finally {
      await deleteTasks(page, [id])
    }
  })

  test('the dialog opens the full page, whose back arrow returns to Reminders', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtWorthOpening = uniqueTitle('A thought worth opening')
    await page.setViewportSize({ width: 1280, height: 800 })
    const id = await createReminder(page, { title: tAThoughtWorthOpening, due_at: todayAt(7) })
    try {
      await openReminders(page)
      await openAllSlots(page)
      await longPressRow(
        page,
        page.locator('li[data-reminder-id]', { hasText: tAThoughtWorthOpening }),
      )
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      await page
        .getByRole('dialog', { name: 'Reminder' })
        .getByRole('button', { name: 'Open full page' })
        .click()
      await page.waitForURL(`/tasks/${id}`)
      await expect(page.getByRole('heading', { name: 'Reminder' })).toBeVisible()
      await page.getByRole('button', { name: 'Back' }).click()
      await page.waitForURL('/reminders')
    } finally {
      await deleteTasks(page, [id])
    }
  })

  test('on a phone the editor is a bottom sheet', async ({ authenticatedPage: page }) => {
    const tAThoughtOnThe = uniqueTitle('A thought on the phone')
    await page.setViewportSize({ width: 375, height: 812 })
    const id = await createReminder(page, {
      title: tAThoughtOnThe,
      rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
      due_at: todayAt(7),
    })
    try {
      await openReminders(page)
      await openAllSlots(page)
      await longPressRow(page, page.locator('li[data-reminder-id]', { hasText: tAThoughtOnThe }))
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      const sheet = page.getByRole('dialog', { name: 'Reminder' })
      await expect(sheet).toBeVisible()
      await expect(sheet.locator('[data-slot-chip]')).toHaveCount(5)
      await sheet.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(sheet).toHaveCount(0)
    } finally {
      await deleteTasks(page, [id])
    }
  })

  test('a reminder the AI gave up on says so, and Retry hands it back', async ({
    authenticatedPage: page,
  }) => {
    const tAiFailedProbe = uniqueTitle('AI failed probe')
    // The quick add puts a thought in the default slot with a daily rule before
    // the AI has read a word, so a failure would look exactly like success
    // unless the row says otherwise. `ai-failed` is a system label the API
    // accepts on create, which is how the state is staged without an AI.
    const id = await createReminder(page, {
      title: tAiFailedProbe,
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      labels: ['ai-failed'],
    })
    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = page.locator(`[data-reminder-id="${id}"]`)
      await expect(row).toHaveAttribute('data-ai-state', 'failed')
      await expect(row.locator('[data-ai-failed]')).toContainText('didn\u2019t read this')

      const reprocess = page.waitForResponse((r) => r.url().includes(`/api/tasks/${id}/reprocess`))
      await row.getByRole('button', { name: 'Retry' }).click()
      expect((await reprocess).ok()).toBeTruthy()
      // AI is off under test, so the swapped label stays and the row keeps
      // its processing pulse rather than resolving.
      await expect(row).toHaveAttribute('data-ai-state', 'processing')
    } finally {
      await deleteTasks(page, [id])
    }
  })

  test('search narrows the slots to matching thoughts and leaves the folds as they were', async ({
    authenticatedPage: page,
  }) => {
    // Unique search words: a retry's leftovers from a timed-out attempt never match.
    const zebra = uniqueTitle('zebra')
    const walrus = uniqueTitle('walrus')
    const tZebraThoughtAboutMornings = `${zebra} thought about mornings`
    const tWalrusThoughtAboutEvenings = `${walrus} thought about evenings`
    const morning = await createReminder(page, {
      title: tZebraThoughtAboutMornings,
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    })
    const evening = await createReminder(page, {
      title: tWalrusThoughtAboutEvenings,
      rrule: 'FREQ=DAILY;BYHOUR=20;BYMINUTE=30',
    })
    try {
      await openReminders(page)
      // Which slots are open right now is the state search must not disturb.
      const surface = page.getByRole('region', { name: 'Reminders' })
      const before = await surface
        .getByRole('button', { expanded: false })
        .evaluateAll((els) => els.map((e) => e.textContent?.trim().slice(0, 20)))

      // At this viewport the field is already in the top bar (the icon that
      // expands it is the phone layout).
      const field = page.getByRole('textbox', { name: 'Search reminders' })
      await field.fill(zebra)

      const count = page.locator('[data-search-count]')
      await expect(count).toHaveAttribute('data-search-count', '1')
      await expect(page.locator(`[data-reminder-id="${morning}"]`)).toBeVisible()
      await expect(page.locator(`[data-reminder-id="${evening}"]`)).toHaveCount(0)
      // A matching thought is never behind a fold: its slot renders open.
      await expect(page.getByText(tZebraThoughtAboutMornings)).toBeVisible()

      // Notes are searched too, matching the Tasks page.
      await field.fill(walrus)
      await expect(count).toHaveAttribute('data-search-count', '1')
      await expect(page.locator(`[data-reminder-id="${evening}"]`)).toBeVisible()

      await field.fill('nothing matches this')
      await expect(count).toHaveAttribute('data-search-count', '0')
      await expect(page.getByText('No thought here says that.')).toBeVisible()

      // Clearing restores the surface, folds included.
      await page.getByRole('button', { name: 'Clear search' }).click()
      await expect(page.locator('[data-search-count]')).toHaveCount(0)
      const after = await surface
        .getByRole('button', { expanded: false })
        .evaluateAll((els) => els.map((e) => e.textContent?.trim().slice(0, 20)))
      expect(after).toEqual(before)
    } finally {
      await deleteTasks(page, [morning, evening])
    }
  })
})

/**
 * The row is removed from the list by its collapse animation's `animationend`,
 * never by a timer — so the event has to fire even when the animation has been
 * reduced to nothing. This drives exactly that: with reduced motion on, a
 * considered thought must still leave the slot.
 */
test.describe('Reminders with reduced motion', () => {
  test('a considered row still leaves the list with animations off', async ({
    authenticatedPage: page,
  }) => {
    const tAThoughtConsideredQuietly = uniqueTitle('A thought considered quietly')
    const tAThoughtThatStays = uniqueTitle('A thought that stays put')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const ids = [
      await createReminder(page, { title: tAThoughtConsideredQuietly, due_at: todayAt(7) }),
      await createReminder(page, { title: tAThoughtThatStays, due_at: todayAt(7) }),
    ]
    try {
      await openReminders(page)
      await openAllSlots(page)
      const row = (title: string) => page.locator('li[data-reminder-id]', { hasText: title })

      await row(tAThoughtConsideredQuietly).click()
      await expect(row(tAThoughtConsideredQuietly)).toHaveCount(0)
      await expect(row(tAThoughtThatStays)).toBeVisible()
      await expect(
        page.getByText(`Considered \u201c${tAThoughtConsideredQuietly}\u201d`),
      ).toBeVisible()

      // The surface still refreshes afterwards — a row that never reported
      // itself gone would have held the refresh shut.
      await toastUndo(page).click()
      await expect(row(tAThoughtConsideredQuietly)).toBeVisible()
    } finally {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await deleteTasks(page, ids)
    }
  })
})
