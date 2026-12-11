/**
 * The one-day move, on the web (2026-11-21; earlier periods too since
 * 2026-11-27): a reminder — or a quota prompt — waiting today, moved to
 * another period for today only (`POST /api/reminders/move`,
 * src/lib/reminder-move.ts).
 *
 * - The dashboard's Reminders card: a hold opens the row's bubble, whose
 *   "Today:" chips (every other period, in day order) move it; the toast's
 *   Undo puts it back. Once moved, the line names where it is now: "Today
 *   (now Midday):". Moved into a period already open, it shows there at once.
 * - /reminders: the select bar's Today menu moves the whole selection (a
 *   reminder and a quota prompt) to a period all of it can go to.
 *
 * Which periods are open depends on the time of day, so both clocks are pinned to 10:00 in
 * the user's zone — the most recent 10:00 at or before real now (never ahead
 * of it: the cron jobs compute on the shifted clock), as tq-late-night.spec.ts
 * does: the server's through the test-only POST /api/test/clock, the
 * browser's through `page.clock.install`. At 10:00 Morning (09:00) is open
 * and Midday, Afternoon and Evening are still to come. Every time here is
 * worked out from the pin, never from the real clock. The real clock comes
 * back after each test (fixtures' `unpinClocksAfter`, and the global
 * teardown). Invented titles only.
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
import type { Locator, Page } from '@playwright/test'

const TZ = process.env.E2E_TZ || 'America/Chicago'
test.use({ timezoneId: TZ })

const PIN = mostRecent(10, 0, TZ)
/** HH:MM on the pinned day, as a UTC ISO instant. */
const pinnedAt = (hour: number, minute = 0) => PIN.set({ hour, minute }).toUTC().toISO() as string

/** The E2E user's API token, seeded in globalSetup.ts. */
const E2E_TOKEN = 'a'.repeat(64)

/**
 * Signed in through the API (`POST /api/auth/session-from-token`, the native
 * apps' way in), not the login form; the session cookie lands in the page's
 * context, and every test here opens its own page next.
 *
 * WHY NOT THE FORM (2026-12-07). The form leaves the dashboard loading, and
 * each test's first `goto` cut that load short. In WebKit a script chunk cut
 * off by a navigation fails as a ChunkLoadError, and the app's error
 * boundary reloads the page once for a chunk error (`reloadOnceForChunkError`,
 * src/lib/chunk-error.ts) — a reload of `/` that interrupted the `goto`
 * ("Navigation to / is interrupted by another navigation to /", #592's
 * WebKit job; the trace shows the cancelled fetches, then the ChunkLoadError,
 * then the second navigation). Signed in this way, no app page is loading
 * when a test navigates. Nothing in this file is about signing in.
 */
async function signIn(page: Page) {
  const res = await page.request.post('/api/auth/session-from-token', {
    headers: { Authorization: `Bearer ${E2E_TOKEN}` },
  })
  expect(res.ok(), await res.text()).toBeTruthy()
}

interface Slot {
  id: number
  label: string
  start_time: string
}

async function slots(page: Page): Promise<Record<string, Slot>> {
  const res = await page.request.get('/api/time-slots')
  expect(res.ok()).toBeTruthy()
  const list = (await res.json()).data.time_slots as Slot[]
  return Object.fromEntries(list.map((s) => [s.label, s]))
}

async function create(page: Page, data: Record<string, unknown>): Promise<number> {
  const res = await page.request.post('/api/tasks', { data })
  expect(res.ok(), `create ${JSON.stringify(data)}`).toBeTruthy()
  return (await res.json()).data.id as number
}

/** A one-off reminder at 09:30 on the pinned day: Morning's. */
const morningReminder = (page: Page, title: string) =>
  create(page, { title, is_reminder: true, due_at: pinnedAt(9, 30) })

async function trash(page: Page, ids: number[]) {
  if (ids.length) await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
}

interface Group {
  slot: { id: number; label: string } | null
  reminders: { id: number; priority?: number }[]
  prompts: { prompt_key: string; task_id: number; considered: boolean; done: boolean }[]
}

async function groups(page: Page): Promise<Group[]> {
  const res = await page.request.get('/api/reminders')
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.groups as Group[]
}

/** The period a reminder is waiting in today, by the server ("Anytime" for none). */
async function periodOf(page: Page, id: number): Promise<string | null> {
  const g = (await groups(page)).find((x) => x.reminders.some((r) => r.id === id))
  return g ? (g.slot?.label ?? 'Anytime') : null
}

/** The period a quota's waiting prompt is in today, by the server. */
async function promptPeriodOf(page: Page, quotaId: number): Promise<string | null> {
  const g = (await groups(page)).find((x) =>
    x.prompts.some((p) => p.task_id === quotaId && !p.considered && !p.done),
  )
  return g ? (g.slot?.label ?? 'Anytime') : null
}

const toast = (page: Page, text: string | RegExp) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })
const panel = (page: Page) => page.locator('[data-reminders-panel]')
const panelRow = (page: Page, id: number) => panel(page).locator(`li[data-reminder-id="${id}"]`)
const bubble = (page: Page, id: number) => page.locator(`[data-reminder-popover="${id}"]`)

/** Hold a panel row until its bubble is open. */
async function openBubble(page: Page, id: number): Promise<Locator> {
  const row = panelRow(page, id)
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await holdUntil(row, () => expect(bubble(page, id)).toBeVisible())
  return bubble(page, id)
}

/** Page the dashboard card to the period `label` (`slotId`), its folded rows left folded. */
async function pageTo(page: Page, slotId: number) {
  await remindersCardOn(page, slotId, { showMore: false })
}

test.describe.configure({ mode: 'serial' })

test.beforeEach(async ({ page }) => {
  await pinClocks(page, PIN)
  await signIn(page)
})

for (const [name, viewport] of [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`${name}`, () => {
    test.use({ viewport })

    test('the bubble’s Today chips move a Morning reminder; Undo puts it back', async ({
      page,
    }) => {
      const ids: number[] = []
      try {
        const s = await slots(page)
        const title = uniqueTitle('Return the library books')
        const id = await morningReminder(page, title)
        ids.push(id)
        await page.goto('/')
        await expect(panel(page)).toHaveAttribute('data-reminders-slot', String(s.Morning.id))

        const b = await openBubble(page, id)
        const later = b.locator('[data-reminder-later]')
        await expect(later.locator('[data-reminder-later-label]')).toHaveText('Today:')
        await expect(later.locator('button')).toHaveText([
          'Early morning',
          'Midday',
          'Afternoon',
          'Evening',
        ])

        await later.getByRole('button', { name: 'Move to Afternoon for today' }).click()
        await expect(bubble(page, id)).toHaveCount(0)
        await expect(panelRow(page, id)).toHaveCount(0)
        const t = toast(page, `Moved “${title}” to Afternoon for today`)
        await expect(t).toBeVisible()
        await expect.poll(() => periodOf(page, id)).toBe('Afternoon')

        await t.getByRole('button', { name: 'Undo' }).click()
        await expect(panelRow(page, id)).toBeVisible()
        await expect.poll(() => periodOf(page, id)).toBe('Morning')
        // Still home once the refreshes have landed.
        await page.reload()
        await expect(panelRow(page, id)).toBeVisible()
      } finally {
        await trash(page, ids)
      }
    })

    test('a moved reminder’s bubble says where it is now and offers every other period', async ({
      page,
    }) => {
      const ids: number[] = []
      try {
        const s = await slots(page)
        const title = uniqueTitle('Call about the boiler')
        const id = await morningReminder(page, title)
        ids.push(id)
        const res = await page.request.post('/api/reminders/move', {
          data: { ids: [id], slot_id: s.Midday.id },
        })
        expect(res.ok(), await res.text()).toBeTruthy()

        await page.goto('/')
        await expect(panel(page)).toHaveAttribute('data-reminders-slot', String(s.Morning.id))
        await expect(panelRow(page, id)).toHaveCount(0)
        await pageTo(page, s.Midday.id)

        const b = await openBubble(page, id)
        const later = b.locator('[data-reminder-later]')
        await expect(later.locator('[data-reminder-later-label]')).toHaveText('Today (now Midday):')
        await expect(later.locator('button')).toHaveText([
          'Early morning',
          'Morning',
          'Afternoon',
          'Evening',
        ])
        // The meta still names its home period.
        await expect(b).toContainText('Morning')

        // Moved again, to the last period: from there it can still move earlier.
        await later.getByRole('button', { name: 'Move to Evening for today' }).click()
        await expect.poll(() => periodOf(page, id)).toBe('Evening')
        await pageTo(page, s.Evening.id)
        const last = await openBubble(page, id)
        await expect(last.locator('[data-reminder-later] button')).toHaveText([
          'Early morning',
          'Morning',
          'Midday',
          'Afternoon',
        ])
      } finally {
        await trash(page, ids)
      }
    })

    test('/reminders: the select bar’s Today menu moves a reminder and a quota prompt', async ({
      page,
    }) => {
      const ids: number[] = []
      try {
        const s = await slots(page)
        const title = uniqueTitle('Water the balcony herbs')
        const id = await morningReminder(page, title)
        ids.push(id)
        const quotaTitle = uniqueTitle('Practice scales')
        const quotaId = await create(page, {
          title: quotaTitle,
          rrule: 'FREQ=WEEKLY',
          progress_target: 3,
          is_tracked: true,
          quota_prompt_config: { slot_id: s.Morning.id },
        })
        ids.push(quotaId)
        await expect.poll(() => promptPeriodOf(page, quotaId)).toBe('Morning')

        await page.goto('/reminders')
        const morning = page.locator(`[data-slot-key="${s.Morning.id}"]`)
        const row = morning.locator(`li[data-reminder-id="${id}"]`)
        const promptRow = morning.locator('[data-prompt-key]', { hasText: quotaTitle })
        await expect(row).toBeVisible()
        await expect(promptRow).toBeVisible()

        // Hold to select, then a tap adds the prompt.
        await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await holdUntil(row, () => expect(row).toHaveAttribute('aria-selected', 'true'))
        await promptRow.click()
        const bar = page.locator('[data-selection-sheet]')
        await expect(bar).toContainText('2 selected')

        // The hold's menu (a right-click opens the same; a tap goes straight
        // to the next period since 2026-12-04, next-period.spec.ts).
        await bar.locator('[data-bar-later]').click({ button: 'right' })
        const menu = name === 'phone' ? page.getByRole('dialog') : page.getByRole('menu')
        await expect(menu).toBeVisible()
        const choices = name === 'phone' ? menu.getByRole('button') : menu.getByRole('menuitem')
        await expect(choices).toHaveText([/^Early morning/, /^Midday/, /^Afternoon/, /^Evening/])
        await page.screenshot({
          path: `.tmp/screens/move-today-menu-${name}.png`,
          animations: 'disabled',
        })
        await choices.filter({ hasText: 'Evening' }).click()

        await expect(bar).toHaveCount(0)
        await expect(row).toHaveCount(0)
        await expect(promptRow).toHaveCount(0)
        const t = toast(page, 'Moved 2 to Evening for today')
        await expect(t).toBeVisible()
        await expect.poll(() => periodOf(page, id)).toBe('Evening')
        await expect.poll(() => promptPeriodOf(page, quotaId)).toBe('Evening')

        // One Undo puts both back in Morning: the reminder and the prompt.
        await t.getByRole('button', { name: 'Undo' }).click()
        await expect(row).toBeVisible()
        await expect(promptRow).toBeVisible()
        await expect.poll(() => periodOf(page, id)).toBe('Morning')
        await expect.poll(() => promptPeriodOf(page, quotaId)).toBe('Morning')
      } finally {
        await trash(page, ids)
      }
    })
  })
}

for (const [name, viewport] of [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`${name} · moves`, () => {
    test.use({ viewport })

    test('a Midday reminder moved EARLIER, into Morning (open at 10:00), shows there at once', async ({
      page,
    }) => {
      const ids: number[] = []
      try {
        const s = await slots(page)
        const title = uniqueTitle('Post the birthday card')
        const id = await create(page, { title, is_reminder: true, due_at: pinnedAt(12, 30) })
        ids.push(id)
        await page.goto('/')
        await pageTo(page, s.Midday.id)
        const b = await openBubble(page, id)
        const chips = b.locator('[data-reminder-later] button')
        await expect(chips).toHaveText(['Early morning', 'Morning', 'Afternoon', 'Evening'])
        await page.screenshot({ path: `.tmp/screens/move-today-bubble-${name}.png` })
        await b.getByRole('button', { name: 'Move to Morning for today' }).click()
        await expect(toast(page, `Moved “${title}” to Morning for today`)).toBeVisible()
        await expect.poll(() => periodOf(page, id)).toBe('Morning')
        await pageTo(page, s.Morning.id)
        await expect(panelRow(page, id)).toBeVisible()
      } finally {
        await trash(page, ids)
      }
    })

    test('a refused move puts the row back and says why', async ({ page }) => {
      const ids: number[] = []
      try {
        const title = uniqueTitle('Book the dentist')
        const id = await morningReminder(page, title)
        ids.push(id)
        // The server's refusal when a period starts while the bubble is open.
        await page.route('**/api/reminders/move', (route) =>
          route.fulfill({
            status: 400,
            json: {
              error: 'Afternoon has already started; pick a later period',
              code: 'VALIDATION_ERROR',
            },
          }),
        )
        await page.goto('/')
        const b = await openBubble(page, id)
        await b.getByRole('button', { name: 'Move to Afternoon for today' }).click()
        await expect(
          toast(page, 'Afternoon has already started; pick a later period'),
        ).toBeVisible()
        await expect(panelRow(page, id)).toBeVisible()
        expect(await periodOf(page, id)).toBe('Morning')
      } finally {
        await page.unrouteAll()
        await trash(page, ids)
      }
    })
  })
}

test('/reminders: with an Anytime reminder selected, Next period is off, and says why', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const ids: number[] = []
  try {
    const s = await slots(page)
    const a = await morningReminder(page, uniqueTitle('Fold the laundry'))
    // 05:00, before every period: Anytime, which has no period to move from.
    const b = await create(page, {
      title: uniqueTitle('Lock the shed'),
      is_reminder: true,
      due_at: pinnedAt(5, 0),
    })
    ids.push(a, b)
    await expect.poll(() => periodOf(page, b)).toBe('Anytime')
    await page.goto('/reminders')
    const rowA = page.locator(`[data-slot-key="${s.Morning.id}"] li[data-reminder-id="${a}"]`)
    await rowA.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await holdUntil(rowA, () => expect(rowA).toHaveAttribute('aria-selected', 'true'))
    const bar = page.locator('[data-selection-sheet]')
    await expect(bar.locator('[data-bar-later]')).toBeEnabled()

    const rowB = page.locator(`li[data-reminder-id="${b}"]`)
    await rowB.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await rowB.click()
    await expect(bar).toContainText('2 selected')
    await expect(bar.locator('[data-bar-later]')).toBeDisabled()
    await expect(bar.locator('[data-selection-hint]')).toHaveText(
      'Next period: no one period fits all of them',
    )
  } finally {
    await trash(page, ids)
  }
})

/**
 * NEXT PERIOD (RULE RM-MOVE-NEXT, Trent 2026-12-04): on the select bar a tap
 * moves the selection to the next period (at 10:00, Morning's next is
 * Midday), one Undo puts it back; a hold or a right-click opens the period
 * menu, titled Today.
 */
test.describe('Next period', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the select bar: a tap moves the selection to Midday; one Undo puts it back', async ({
    page,
  }) => {
    const ids: number[] = []
    try {
      const s = await slots(page)
      const a = await morningReminder(page, uniqueTitle('Water the fern'))
      const b = await morningReminder(page, uniqueTitle('Sort the post'))
      ids.push(a, b)
      await page.goto('/reminders')
      const morning = page.locator(`[data-slot-key="${s.Morning.id}"]`)
      const rowA = morning.locator(`li[data-reminder-id="${a}"]`)
      const rowB = morning.locator(`li[data-reminder-id="${b}"]`)
      await rowA.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await holdUntil(rowA, () => expect(rowA).toHaveAttribute('aria-selected', 'true'))
      await rowB.click()
      const bar = page.locator('[data-selection-sheet]')
      await expect(bar).toContainText('2 selected')
      const verb = bar.locator('[data-bar-later]')
      await expect(verb).toHaveText('Next period')
      await expect(verb).toHaveAccessibleName('Move to Midday for today (hold for other periods)')

      await verb.click()
      await expect(bar).toHaveCount(0)
      const t = toast(page, 'Moved 2 to Midday for today')
      await expect(t).toBeVisible()
      await expect.poll(() => periodOf(page, a)).toBe('Midday')
      await expect.poll(() => periodOf(page, b)).toBe('Midday')

      await t.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(() => periodOf(page, a)).toBe('Morning')
      await expect.poll(() => periodOf(page, b)).toBe('Morning')
    } finally {
      await trash(page, ids)
    }
  })

  test('the select bar: a hold opens the period menu, titled Today, and moves nothing', async ({
    page,
  }) => {
    const ids: number[] = []
    try {
      const s = await slots(page)
      const a = await morningReminder(page, uniqueTitle('Check the gutters'))
      ids.push(a)
      await page.goto('/reminders')
      const row = page.locator(`[data-slot-key="${s.Morning.id}"] li[data-reminder-id="${a}"]`)
      await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await holdUntil(row, () => expect(row).toHaveAttribute('aria-selected', 'true'))
      const verb = page.locator('[data-selection-sheet] [data-bar-later]')
      await holdUntil(verb, () => expect(page.getByRole('dialog', { name: 'Today' })).toBeVisible())
      const menu = page.getByRole('dialog', { name: 'Today' })
      await expect(menu.getByRole('button')).toHaveText([
        /^Early morning/,
        /^Midday/,
        /^Afternoon/,
        /^Evening/,
      ])
      await page.keyboard.press('Escape')
      await expect(menu).toBeHidden()
      expect(await periodOf(page, a)).toBe('Morning')
    } finally {
      await trash(page, ids)
    }
  })
})

/**
 * THE PERIOD SWEEP AND CHECK ALL (RULE RM-MOVE-SWEEP, RULE SEL-CHECK-ALL;
 * Trent, 2026-12-04): the Reminders card's actions line and each /reminders
 * period header have Next period (the whole period, at 10:00 Morning → Midday;
 * one Undo puts it back), and while selecting "N of M · Check all". Each move
 * is undone, so the seeded user's own Morning items end where they began.
 */
test.describe('The period sweep and Check all', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the card: Next period moves the whole Morning page to Midday; one Undo puts it back', async ({
    page,
  }) => {
    const ids: number[] = []
    try {
      const s = await slots(page)
      const a = await morningReminder(page, uniqueTitle('Air the spare room'))
      ids.push(a)
      const before = (await groups(page)).find((g) => g.slot?.id === s.Morning.id)!
      const moving =
        before.reminders.length + before.prompts.filter((p) => !p.considered && !p.done).length
      await page.goto('/')
      await pageTo(page, s.Morning.id)
      const sweep = panel(page).locator('[data-next-period-sweep]:visible')
      await expect(sweep).toHaveText('Next period')
      await sweep.click()
      const t = toast(
        page,
        moving === 1 ? /^Moved “.*” to Midday for today/ : `Moved ${moving} to Midday for today`,
      )
      await expect(t).toBeVisible()
      await expect.poll(() => periodOf(page, a)).toBe('Midday')
      const after = (await groups(page)).find((g) => g.slot?.id === s.Morning.id)!
      expect(after.reminders).toHaveLength(0)

      await t.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(() => periodOf(page, a)).toBe('Morning')
      await expect
        .poll(
          async () =>
            (await groups(page)).find((g) => g.slot?.id === s.Morning.id)!.reminders.length,
        )
        .toBe(before.reminders.length)
    } finally {
      await trash(page, ids)
    }
  })

  test('the card: Select, then Check all picks the page; Uncheck all none', async ({ page }) => {
    const ids: number[] = []
    try {
      const s = await slots(page)
      ids.push(await morningReminder(page, uniqueTitle('Wipe the hob')))
      const g = (await groups(page)).find((x) => x.slot?.id === s.Morning.id)!
      const prompts = g.prompts.filter((p) => !p.considered && !p.done).length
      const n = g.reminders.length + prompts
      // Check all leaves a High or Urgent reminder (RULE REM-BULK-SKIPS-HIGH;
      // another spec's, if one is left in Morning).
      const take = g.reminders.filter((r) => (r.priority ?? 0) < 3).length + prompts
      await page.goto('/')
      await pageTo(page, s.Morning.id)
      await panel(page).locator('[data-queue-select-toggle]:visible').click()
      const line = panel(page).locator('[data-check-all-line]:visible')
      await expect(line).toHaveText(`0 of ${n}·Check all`)
      await line.getByRole('button', { name: 'Check all' }).click()
      await expect(page.locator('[data-selection-sheet]')).toContainText(`${take} selected`)
      if (take === n) await expect(line).toHaveText(`${n} of ${n}·Uncheck all`)
      else await expect(line).toContainText('left for you·Uncheck all')
      await line.getByRole('button', { name: 'Uncheck all' }).click()
      await expect(page.locator('[data-selection-sheet]')).toHaveCount(0)
      await expect(line).toHaveText(`0 of ${n}·Check all`)
    } finally {
      await trash(page, ids)
    }
  })

  test('/reminders: a period header has the sweep (none on the day’s last), and Check all while selecting', async ({
    page,
  }) => {
    const ids: number[] = []
    try {
      const s = await slots(page)
      const a = await morningReminder(page, uniqueTitle('Fill the bird bath'))
      ids.push(a, await morningReminder(page, uniqueTitle('Sweep the step')))
      await page.goto('/reminders')
      const morning = page.locator(`[data-slot-key="${s.Morning.id}"]`)
      await expect(morning.locator('[data-next-period-sweep]:visible')).toHaveAccessibleName(
        /^Move (all \d+|the one) in Morning to Midday for today/,
      )
      // A right-click opens the menu for the whole period, and moves nothing.
      await morning.locator('[data-next-period-sweep]:visible').click({ button: 'right' })
      await expect(page.getByRole('dialog', { name: 'Today' })).toBeVisible()
      await page.keyboard.press('Escape')
      expect(await periodOf(page, a)).toBe('Morning')
      await expect(
        page.locator(`[data-slot-key="${s.Evening.id}"] [data-next-period-sweep]`),
      ).toHaveCount(0)

      // Selecting: the header says "1 of N · Check all", and Check all takes the period.
      await page.goto('/reminders')
      const row = morning.locator(`li[data-reminder-id="${a}"]`)
      await expect(row).toBeVisible()
      await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await holdUntil(row, () => expect(row).toHaveAttribute('aria-selected', 'true'))
      const line = morning.locator('[data-check-all-line]:visible')
      await expect(line).toContainText('Check all')
      await line.getByRole('button', { name: 'Check all' }).click()
      await expect(line).toContainText('Uncheck all')
      const n = (await line.innerText()).match(/^(\d+) of (\d+)/)!
      // Every row but a High or Urgent reminder (RULE REM-BULK-SKIPS-HIGH).
      const g = (await groups(page)).find((x) => x.slot?.id === s.Morning.id)!
      const high = g.reminders.filter((r) => (r.priority ?? 0) >= 3).length
      expect(Number(n[1])).toBe(Number(n[2]) - high)
      await expect(page.locator('[data-selection-sheet]')).toContainText(`${n[1]} selected`)
    } finally {
      await trash(page, ids)
    }
  })
})
