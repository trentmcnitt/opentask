/**
 * E2E test fixtures
 *
 * Extends Playwright test with an authenticatedPage fixture
 * that logs in via the real login form.
 */

import {
  test as base,
  expect,
  type Frame,
  type Locator,
  type Page,
  type APIRequestContext,
  type Request,
} from '@playwright/test'
import path from 'path'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'
import { addDays, CALENDAR_DAY_START, openTaskDayOf } from '@/lib/opentask-day'

export const TEST_EMAIL = 'test@opentask.local'
export const TEST_PASSWORD = 'testpass123'

/* eslint-disable react-hooks/rules-of-hooks -- Playwright fixtures use `use` which is not a React hook */
/**
 * What `withPreferences` still has to put back (2026-11-09). Its `finally`
 * restores them, but a test that TIMES OUT can't: Playwright tears its request
 * context down, so the restoring PATCH fails ("apiRequestContext.patch: Test
 * timeout exceeded") and the test user keeps the test's preferences. The next
 * spec then ran on them — picker-wheel-scroll timed out in CI's WebKit job and
 * left `default_grouping: 'unified'`, and row-title-band, which needs Now's
 * project groups, failed on a flat list. `restorePreferences` (an automatic
 * fixture, whose teardown runs after a timeout too, on time of its own) puts
 * back whatever is left here.
 */
let prefsToRestore: Record<string, unknown> | null = null

/** A `time_slots` row (a reminder period), every column. */
interface TimeSlotRow {
  id: number
  user_id: number
  label: string
  start_time: string
  sort_order: number
  created_at: string
}

function e2eDb(): Database.Database {
  return new Database(path.join(process.cwd(), 'data', 'test-e2e.db'))
}

function readTimeSlots(): TimeSlotRow[] {
  const db = e2eDb()
  try {
    return db.prepare('SELECT * FROM time_slots ORDER BY id').all() as TimeSlotRow[]
  } finally {
    db.close()
  }
}

/**
 * Put each user's `time_slots` rows back to `before`, straight in the E2E
 * database: rows added since are deleted, changed ones rewritten, deleted ones
 * re-inserted under their original id (as the app's own Undo does). Returns
 * whether anything differed. Nothing references `time_slots` by foreign key.
 *
 * Only the period rows come back. Deleting a period also turns every setting
 * linked to it into a custom time (Morning, Wake, the pad, the day start), and
 * this does not relink them: `BASELINE_PREFERENCES` puts those settings back
 * to their defaults before the next test.
 *
 * Only users who HAD periods in `before` are touched: a user with none had
 * not been given the defaults yet (`backfillTimeSlots`, when the server first
 * opens the database), and those are not the test's to remove.
 */
function restoreTimeSlotRows(before: TimeSlotRow[]): boolean {
  const db = e2eDb()
  try {
    const users = new Set(before.map((r) => r.user_id))
    const now = (db.prepare('SELECT * FROM time_slots ORDER BY id').all() as TimeSlotRow[]).filter(
      (r) => users.has(r.user_id),
    )
    if (JSON.stringify(now) === JSON.stringify(before)) return false
    const keep = new Set(before.map((r) => r.id))
    const del = db.prepare('DELETE FROM time_slots WHERE id = ?')
    const put = db.prepare(
      `INSERT OR REPLACE INTO time_slots (id, user_id, label, start_time, sort_order, created_at)
       VALUES (@id, @user_id, @label, @start_time, @sort_order, @created_at)`,
    )
    db.transaction(() => {
      for (const row of now) if (!keep.has(row.id)) del.run(row.id)
      for (const row of before) put.run(row)
    })()
    return true
  } finally {
    db.close()
  }
}

/** The API token globalSetup.ts seeds for test@ (user 1). */
const E2E_TOKEN = 'a'.repeat(64)

/**
 * test@'s server preferences as a fresh account has them (the column defaults
 * in src/core/db/schema.sql), for the fields specs change and others read:
 * the dashboard's grouping and filter chips, the quota reminders and their
 * default period, the priority display — and the anchor times. A spec that
 * deletes a period (anchor-times, day-start) turns every setting linked to it
 * custom, at that period's time, and `restoreTimeSlots` brings the period back
 * but not the link: day-start's "default" test then read a custom day start.
 * The anchors here are the E2E user's (custom, unlinked: the server's startup
 * backfill installs periods without linking anything); a time sent alone
 * unlinks, and `day_start_time: null` is the default (3:00 AM, unset).
 * Every one is server-side; the dashboard mode (`opentask_dashboard_mode`) is
 * device storage, fresh in every Playwright context, so it can't leak and
 * isn't here.
 */
export const BASELINE_PREFERENCES = {
  default_grouping: 'project',
  filters_expanded: false,
  quota_prompts_enabled: true,
  default_reminder_slot_id: null,
  morning_time: '09:00',
  wake_time: '07:00',
  sleep_time: '22:00',
  pad_presets: null,
  day_start_time: null,
  priority_display: {
    trailingDot: true,
    badgeStyle: 'words',
    colorTitle: false,
    rightBorder: false,
    colorCheckbox: true,
  },
} as const

export const test = base.extend<{
  authenticatedPage: Page
  baselinePreferences: void
  restorePreferences: void
  restoreTimeSlots: void
  unpinClocksAfter: void
}>({
  /**
   * Every test starts on `BASELINE_PREFERENCES` (an automatic fixture, before
   * the test signs in). A spec that needs another value sets it
   * (`withPreferences`, `setPreferencesForTest`); one that relied on a value an
   * earlier spec left behind — project grouping, closed filter chips — used
   * to pass only because of the order the shard ran in. One PATCH per test,
   * with the seeded token, so it needs no session.
   */
  baselinePreferences: [
    async ({ request }, use) => {
      const res = await request.patch('/api/user/preferences', {
        data: BASELINE_PREFERENCES,
        headers: { Authorization: `Bearer ${E2E_TOKEN}` },
      })
      expect(res.ok(), `baseline preferences: ${res.status()} ${await res.text()}`).toBeTruthy()
      await use()
    },
    { auto: true },
  ],
  /**
   * The reminder periods' safety net (an automatic fixture, like
   * `restorePreferences`). Specs rename, retime, remove and add periods on the
   * shared users (reminder-periods, anchor-times, day-start, tm-target-menu,
   * tq-segments-always) and put them back in `finally` — through the API, or
   * only through a toast's Undo. A test that fails or times out midway can't,
   * and every later spec reads the seeded five (Afternoon, Evening …) by name.
   * This snapshots every user's periods before the test and, if they differ
   * afterwards, puts them back; its teardown runs after a timeout too. It
   * warns when it had to, naming the test: a passing test should never need it.
   */
  restoreTimeSlots: [
    async ({ request }, use, testInfo) => {
      // The server installs default periods when it first opens the database
      // (the run's first request): make that happen before the snapshot.
      expect((await request.get('/api/health')).ok()).toBeTruthy()
      const before = readTimeSlots()
      await use()
      if (restoreTimeSlotRows(before)) {
        console.warn(`restoreTimeSlots: "${testInfo.title}" left the periods changed; put back`)
      }
    },
    { auto: true },
  ],
  restorePreferences: [
    async ({ page }, use) => {
      await use()
      const pending = prefsToRestore
      prefsToRestore = null
      if (pending) await page.request.patch('/api/user/preferences', { data: pending })
    },
    { auto: true },
  ],
  /**
   * The clock pin's safety net (an automatic fixture): a test that pinned the
   * server's clock (`pinClocks`) gets the real one back after it — after a
   * failure or a timeout too, since a fixture's teardown still runs then. It
   * uses the bare `request` fixture, not the page's: after a timeout the page
   * may be gone, and a server left pinned breaks every spec after it.
   *
   * LAST of the automatic fixtures, so it is set up last and torn down FIRST:
   * the real clock is back before `restoreTimeSlots` and `restorePreferences`
   * write anything, so no teardown runs on the pinned clock.
   * `baselinePreferences` works at the next test's setup, after this one.
   */
  unpinClocksAfter: [
    async ({ request }, use) => {
      await use()
      if (serverClockPinned) await unpinClocks(request)
    },
    { auto: true },
  ],
  authenticatedPage: async ({ page }, use) => {
    // Navigate to login page
    await page.goto('/login')

    // Fill in login form
    await page.getByLabel('Username').fill(TEST_EMAIL)
    await page.getByLabel('Password').fill(TEST_PASSWORD)
    await page.getByRole('button', { name: /sign in/i }).click()

    // Wait for redirect to dashboard
    await page.waitForURL('/', { timeout: 10_000 })

    // Wait for dashboard content to render (task rows or empty state).
    // This confirms React has hydrated and the initial data fetch completed.
    // Note: we do NOT use waitForLoadState('networkidle') because the SSE
    // sync stream (/api/sync/stream) keeps a persistent connection open,
    // which prevents networkidle from ever being reached.
    await page.waitForSelector('[id^="task-row-"], .text-4xl', { timeout: 10_000 }).catch(() => {
      // Dashboard might be empty — that's OK
    })

    await use(page)
  },
})
/* eslint-enable react-hooks/rules-of-hooks */

export { expect }

/**
 * Resolves on the PATCH that saves `field` to `/api/user/preferences` — and on
 * nothing else. Arm it BEFORE the click that saves.
 *
 * Matching the URL alone is not enough: the page GETs the same URL on its own
 * schedule (`PreferencesProvider` on load, `useQuotaPromptPrefs` on every mount
 * of the quota editor and the Track panel's prompt setup). A GET still in
 * flight when the click lands satisfied a URL-only wait, the test then
 * reloaded, and the reload aborted the real PATCH — so the reloaded page read
 * the old value back. That made a `track.spec.ts` test (the since-removed
 * "Show as chips after a reload") fail about one run in five (2026-09-25).
 */
export function waitForPreferenceSave(page: Page, field: string) {
  return page.waitForResponse((r) => {
    if (!r.url().includes('/api/user/preferences')) return false
    const req = r.request()
    if (req.method() !== 'PATCH') return false
    try {
      return Object.hasOwn(JSON.parse(req.postData() ?? '{}') as object, field)
    } catch {
      return false
    }
  })
}

/**
 * A title no other test — and no earlier retry of this one — has used.
 *
 * Specs share one database for the whole run, and a retry runs against
 * whatever the failed attempt left behind. A fixed title then matches two rows
 * and every `getByText(title)` fails strict mode, so one flake turned into
 * three failures (snooze-guard.spec.ts, 2026-09-25).
 *
 * The suffix is short and alphanumeric: safe to drop into a `RegExp`
 * unescaped, and short enough that a brief base still fits the 20 characters
 * a toast shows before it truncates a title (`truncateTitle`,
 * src/lib/field-labels.ts).
 */
/**
 * Move tasks' `created_at` back a day, straight in the E2E database (the API
 * cannot create a task in the past). A task created in the last 10 minutes
 * also gets a read-only preview at the top of the dashboard's Inbox or list
 * (`src/lib/just-added.ts`), so a spec that counts titles or reads the top of
 * the list backdates the tasks it made first. The server reads SQLite in WAL mode, so the next
 * fetch sees the write. `daysAgo` (default 1; 2 with `inSegments`): further
 * back, for a spec on a pinned clock up to a day behind real now, where a day
 * back from the real clock can still be the pin's own day
 * (nav-retap-walk.spec.ts). `inSegments` goes back two days.
 *
 * A backdated task is a SETTLED one: New has ended for it (`new_ended_at`,
 * 2026-11-17, src/lib/new-tasks.ts), so its segment row is an ordinary row
 * with the on-deck controls, not a New row with Grow. Every spec that
 * backdates a task itself does the same; a spec about New sets the stamps it
 * needs (new-heading.spec.ts).
 */
export function backdateCreated(
  ids: number[],
  opts: { inSegments?: boolean; keepHorizon?: boolean; daysAgo?: number } = {},
): void {
  const db = new Database(path.join(process.cwd(), 'data', 'test-e2e.db'))
  try {
    const stmt = db.prepare(
      `UPDATE tasks SET new_ended_at = created_at, created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?) WHERE id = ?`,
    )
    // A task created before today shows in its horizon's task segment
    // (2026-10-10) — a second copy of its title on the dashboard. Unless a
    // spec wants exactly that (`inSegments`), keep it out: an "eventually"
    // horizon (first Saturday of a quarter) and considered a day ahead — not
    // now, which would keep it in today's segment as a considered row (and a
    // page of the dashboard panel's pager); see globalSetup.ts.
    // `keepHorizon`: leave the horizon as made (an unset one stays unset, for
    // a spec that needs the unset ring) — considered a day ahead keeps it out
    // of the segments on its own.
    const hide = db.prepare(
      opts.keepHorizon
        ? `UPDATE tasks SET
             last_considered_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+1 day') WHERE id = ?`
        : `UPDATE tasks SET horizon = COALESCE(horizon, 'eventually'),
             last_considered_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+1 day') WHERE id = ?`,
    )
    for (const id of ids) {
      stmt.run(`-${opts.daysAgo ?? (opts.inSegments ? 2 : 1)} day`, id)
      if (!opts.inSegments) hide.run(id)
    }
  } finally {
    db.close()
  }
}

/**
 * Resolves on the next `POST /api/tasks` response — arm it BEFORE the Enter or
 * click that creates, then read the new task's id from its body so the spec
 * can trash what it made.
 */
export function waitForTaskCreate(page: Page) {
  return page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/tasks',
  )
}

/**
 * Take every open task the test user already has out of TODAY'S task segments
 * (horizon segments and Upcoming), straight in the E2E database — for a spec
 * that asserts on the segments it makes, or on a reminders screen with none.
 *
 * Other specs leave tasks behind (a quick add, a task they never trash), and
 * whether those show in today's segments depends on the DATE the suite runs,
 * not on anything the spec does (`segmentState`, `upcomingState` in
 * src/lib/task-segments.ts): a weeks task created ON the check-in day —
 * Saturday by default — shows that same day. Until 2026-11-17 an undated task
 * read as weeks, so on a Saturday every undated task the run had made so far
 * appeared under the reminder slots, and two specs that pass on any other day
 * failed (2026-10-17, first seen just after midnight); since then it reads as
 * days, which shows every day after the one it was made. A run that crosses midnight does the same
 * for `days` tasks (created before today) and can land a stray target's
 * Upcoming heads-up day on today.
 *
 * The same stamp globalSetup gives the seeded tasks: considered a day AHEAD,
 * which is never "today" (no considered row) and on or after every segment's
 * latest day and every heads-up day, so none of them shows. Only segments read
 * `last_considered_at`. Call it BEFORE creating the spec's own tasks.
 * Reminders and quotas are left alone: they are never in a segment, and a
 * reminder's consideration is its own state.
 *
 * It also empties `segment_roster` (#328, the stable "N of M"): a task that
 * entered today's roster stays on it after it leaves, and a done one counts as
 * considered — so another spec's completed task (search.spec's subject) made
 * a Saturday Weeks segment read "1 of 1" and the card "4 of 4" (2026-10-24).
 * The next read rebuilds the roster from what is waiting now, the spec's own.
 */
export function hideStraySegmentTasks(): void {
  const db = new Database(path.join(process.cwd(), 'data', 'test-e2e.db'))
  try {
    db.prepare(
      `UPDATE tasks SET last_considered_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+1 day')
       WHERE done = 0 AND deleted_at IS NULL
         AND is_reminder = 0 AND is_tracked = 0 AND progress_target <= 1`,
    ).run()
    db.prepare('DELETE FROM segment_roster').run()
  } finally {
    db.close()
  }
}

/**
 * Trash (soft-delete) every open reminder the signed-in user has, for a spec
 * whose assertions count the whole Reminders surface: the headline, a slot's
 * "N of M", "Consider all N", the empty state. Another spec's leftover — one
 * that died before its `finally` — counts there too, and broke a day count in
 * a later spec (rm-day-move's two Morning reminders, cleanup audit 2026-12-06).
 * Call it before creating the test's own reminders; theirs are then the only
 * ones.
 */
export async function trashOpenReminders(page: Page): Promise<void> {
  const res = await page.request.get('/api/tasks?done=false&kind=reminder&limit=1000')
  expect(res.ok(), `list reminders: ${res.status()}`).toBeTruthy()
  const ids = ((await res.json()).data.tasks as { id: number }[]).map((t) => t.id)
  if (ids.length === 0) return
  const trashed = await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
  expect(trashed.ok(), `trash reminders: ${trashed.status()}`).toBeTruthy()
}

let titleCounter = 0
export function uniqueTitle(base: string): string {
  titleCounter += 1
  return `${base} ${Date.now().toString(36).slice(-5)}${titleCounter}`
}

/**
 * Press and hold `target` until `released` resolves, then let go.
 *
 * The hold is ended by an assertion, never a timer: a hand-tuned wait against
 * the app's 400ms long-press delay (`useLongPress`, TaskRow's snooze button)
 * registers as a tap whenever the runner is slow — and a tap on an overdue
 * row's snooze button snoozes it instantly instead of opening the menu. Pass
 * whatever proves the long-press fired (the menu is visible, the row is
 * `aria-selected`), so there is nothing to tune and nothing to race.
 *
 * `target` must already be on screen — hover its row first if it only appears
 * on hover.
 */
export async function holdUntil(target: Locator, released: () => Promise<void>): Promise<void> {
  const page = target.page()
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (!box) throw new Error('holdUntil: the target is not on screen')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  try {
    await released()
  } finally {
    await page.mouse.up()
  }
}

/**
 * Run `navigate` (a `reload()` or `goto()`), wait for `rendered` to show, then
 * wait until every GET of `/api/user/preferences` has come back with its body.
 *
 * `PreferencesProvider` loads the server's preferences on mount and writes them
 * over its local state — including `filters_expanded`. A click that lands
 * before that load is undone by it: the chips close again, while the click's
 * PATCH has already saved the opposite value for the next test to inherit
 * (dashboard.spec.ts's filter tests, 2026-09-25).
 *
 * Why `rendered`: the provider's GET only starts once the session resolves
 * (`status === 'authenticated'`), which is also what lets a page render its
 * own content. So once `rendered` is visible the GET has certainly STARTED,
 * and "every started GET has finished" can't pass early in the gap before it.
 * Counting requests rather than waiting for one response matters because the
 * provider is not the only caller: `useQuotaPromptPrefs` (the Track panel,
 * the quota editor) GETs the same URL, and a single `waitForResponse` can
 * resolve on its request instead.
 *
 * This is the network half. Where the page shows the preference (a toggle's
 * `aria-expanded`), also assert on that — and set the server to the
 * NON-default value first, so the assertion can only pass once the load has
 * actually been applied.
 */
export function waitForPrefsLoaded(
  page: Page,
  navigate: () => Promise<unknown>,
  rendered: Locator,
): Promise<void> {
  return waitForGetsSettled(page, '/api/user/preferences', navigate, rendered)
}

/**
 * Run `navigate`, wait for `rendered`, then wait until every GET of `pathname`
 * the page has started has finished (body included).
 *
 * `rendered` must be something that only shows once the component doing the
 * fetch has mounted — its fetch has then certainly started, so the count can't
 * read "all done" in the gap before it begins. Failed requests count as
 * finished, so a load that errors doesn't hang the test here; the assertions
 * after it are what catch that.
 *
 * Only the NEW document's requests count: the tally resets whenever the main
 * frame commits a navigation. A GET the old page still had in flight when
 * `reload()` tore it down reports neither `requestfinished` nor
 * `requestfailed`, and counting it left the wait hanging forever.
 */
export async function waitForGetsSettled(
  page: Page,
  pathname: string,
  navigate: () => Promise<unknown>,
  rendered: Locator,
): Promise<void> {
  let pending = new Set<Request>()
  let seen = 0
  const matches = (req: Request) =>
    req.method() === 'GET' && new URL(req.url()).pathname === pathname
  const onNavigated = (frame: Frame) => {
    if (frame !== page.mainFrame()) return
    pending = new Set()
    seen = 0
  }
  const onRequest = (req: Request) => {
    if (!matches(req)) return
    pending.add(req)
    seen += 1
  }
  const onDone = (req: Request) => {
    pending.delete(req)
  }
  page.on('framenavigated', onNavigated)
  page.on('request', onRequest)
  page.on('requestfinished', onDone)
  page.on('requestfailed', onDone)
  try {
    await navigate()
    await expect(rendered).toBeVisible()
    await expect.poll(() => seen > 0 && pending.size === 0).toBe(true)
  } finally {
    page.off('framenavigated', onNavigated)
    page.off('request', onRequest)
    page.off('requestfinished', onDone)
    page.off('requestfailed', onDone)
  }
}

/**
 * Now's "Show all" (the dashboard, `default_grouping = 'project'`): lift every
 * project's "+ N more" fold, for a spec whose subject is a row that isn't
 * relevant now (undated, or due later). Since 2026-10-14 Now shows only what
 * is relevant now, so such a row is behind its project's fold until this.
 */
export async function showAllNow(page: Page): Promise<void> {
  const summary = page.locator('[data-now-summary]')
  await summary.getByRole('button', { name: /^Show all \d+$/ }).click()
  await expect(summary.getByRole('button', { name: /^Show \d+ now$/ })).toBeVisible()
}

/**
 * Run `run` with these server preferences set, and put the old values back
 * afterwards — pass or fail.
 *
 * Every spec shares one test user, so a preference a test depends on (the
 * dashboard's `default_grouping`, the quota-reminders switch) is only what the
 * test needs if the test sets it; and whatever it sets must not leak into the
 * next spec. Set it BEFORE loading the page the test drives, then load with
 * `waitForPrefsLoaded` so the page has applied it before the first click.
 */
export async function withPreferences(
  page: Page,
  prefs: Record<string, unknown>,
  run: () => Promise<void>,
): Promise<void> {
  const current = (await (await page.request.get('/api/user/preferences')).json()).data as Record<
    string,
    unknown
  >
  const before = Object.fromEntries(Object.keys(prefs).map((k) => [k, current[k] ?? null]))
  const written = await page.request.patch('/api/user/preferences', { data: prefs })
  if (!written.ok()) throw new Error(`PATCH preferences: ${written.status()}`)
  // The safety net for a timeout (`prefsToRestore`). An outer call's values
  // win: they are what the user had before the test.
  prefsToRestore = { ...before, ...prefsToRestore }
  try {
    await run()
  } finally {
    await page.request.patch('/api/user/preferences', { data: before })
    const left = Object.entries(prefsToRestore ?? {}).filter(([k, v]) => before[k] !== v)
    prefsToRestore = left.length > 0 ? Object.fromEntries(left) : null
  }
}

/**
 * Set these server preferences for the REST of the test: the old values go
 * back when the test ends — pass, fail or time out (`restorePreferences`).
 * For a `beforeEach`, where `withPreferences` can't wrap the test body; the
 * test then needs no hand-written restore in an `afterEach`.
 */
export async function setPreferencesForTest(
  page: Page,
  prefs: Record<string, unknown>,
): Promise<void> {
  const current = (await (await page.request.get('/api/user/preferences')).json()).data as Record<
    string,
    unknown
  >
  const before = Object.fromEntries(Object.keys(prefs).map((k) => [k, current[k] ?? null]))
  const written = await page.request.patch('/api/user/preferences', { data: prefs })
  if (!written.ok()) throw new Error(`PATCH preferences: ${written.status()}`)
  restorePreferencesAfterTest(before)
}

/**
 * PATCH these values when the test ends — pass, fail or time out
 * (`restorePreferences`) — without writing anything now. For a field whose
 * GET doesn't read back as it is stored (`pad_presets`: stored `null`, read
 * as the four resolved buttons), so `setPreferencesForTest` can't snapshot it.
 * Values registered earlier in the test win: they are what it started with.
 */
export function restorePreferencesAfterTest(prefs: Record<string, unknown>): void {
  prefsToRestore = { ...prefs, ...prefsToRestore }
}

/**
 * Cmd/Ctrl-click a dashboard task row, on the row itself: its bottom-left
 * padding, scrolled toward the middle of the viewport.
 *
 * Where on the row matters:
 * - Not its centre. Once anything is selected, the floating selection bar
 *   sits fixed, centred, over the bottom of the page. The LAST row of a list
 *   cannot scroll higher than the page's bottom padding allows, and there the
 *   bar covers the row's centre — where a plain `row.click()` aims — so the
 *   click hit the bar and Playwright waited out the whole test timeout for
 *   the row to be uncovered (selection-fab.spec.ts, 2026-09-27).
 * - Not the title. Outside selection mode it is a link to the task page, and
 *   the link keeps the click from the row — Cmd-click there never selects.
 * - Not the far left edge: outside selection mode that is the Done circle.
 * The row's own padding, just past the circle and below the text, is none of
 * these on any row (`rowNeutralSpot`).
 */
export async function cmdClickRow(row: Locator): Promise<void> {
  const position = await rowNeutralSpot(row, 'cmdClickRow')
  await row.click({ modifiers: ['ControlOrMeta'], position })
}

/**
 * Open a dashboard task row's Quick panel: a double-click (desktop), or with
 * `{ tap: true }` a tap (a touch phone, where a tap opens the editor sheet).
 * The caller asserts on the panel it expects.
 *
 * At the row's neutral spot (`rowNeutralSpot`), never its centre: what sits at
 * the centre depends on the time of day. A target a few hours ahead draws as a
 * wide countdown chip ("In 2h 21m · 12:00 PM") across the middle, and a
 * double-click there opens the chip's menu, not the editor — editor-every-time
 * failed that way on every CI run before noon on 2026-12-04 (#523). The title
 * is no good either: it is a link to the task's page.
 *
 * `{ tap: true }` is safe only on a UNIFIED row with no label on its last line.
 * A touch tap is not a precise point: on a phone its pointerdown can land on a
 * control a few pixels away even though `elementFromPoint` at the spot is the
 * row itself. In project grouping a row's Target chip sits about 8 px above
 * the spot, and the tap opens the chip's menu and picks "Remove target" with
 * the same touch; a label badge on the last line takes it too. Every tap caller
 * today uses unified rows without labels.
 */
export async function openQuickPanel(
  row: Locator,
  { tap = false }: { tap?: boolean } = {},
): Promise<void> {
  const position = await rowNeutralSpot(row, 'openQuickPanel')
  if (tap) await row.tap({ position })
  else await row.dblclick({ position })
}

/**
 * Scroll a dashboard task row toward the middle of the viewport and return its
 * neutral spot: 56 px in (past the Done circle) and 6 px above its bottom edge
 * (below the title link and the meta line's chips). For a mouse (a click, a
 * double-click) nothing that acts on its own is under that point on any row,
 * whatever the time of day. A touch tap is looser: see `openQuickPanel`.
 */
async function rowNeutralSpot(row: Locator, who: string): Promise<{ x: number; y: number }> {
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const box = await row.boundingBox()
  if (!box) throw new Error(`${who}: the row is not on screen`)
  return { x: 56, y: box.height - 6 }
}

/**
 * The selection bar's layout (the U1 bar, 2026-10-30): Cancel sits on the
 * count's line ABOVE the verbs, on screen; with `oneRow`, every verb shares
 * one row and none runs past the screen's edge (at the iOS app's 119% text on
 * a 375 phone the old pill wrapped its last verb to a row of its own).
 */
export async function expectCancelOnTopLine(
  page: Page,
  label: string,
  { oneRow = false }: { oneRow?: boolean } = {},
): Promise<void> {
  const sheet = page.locator('[data-selection-sheet]')
  const cancel = (await sheet.getByRole('button', { name: 'Cancel selection' }).boundingBox())!
  const width = page.viewportSize()!.width
  expect(cancel.x, `Cancel's left edge, ${label}`).toBeGreaterThanOrEqual(0)
  expect(cancel.x + cancel.width, `Cancel's right edge, ${label}`).toBeLessThanOrEqual(width)
  const verbs = await sheet.locator('[data-selection-actions] button').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return {
        name: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '',
        top: r.top,
        right: r.right,
      }
    }),
  )
  for (const verb of verbs) {
    expect(cancel.y + cancel.height, `Cancel above ${verb.name}, ${label}`).toBeLessThanOrEqual(
      verb.top + 1,
    )
  }
  if (!oneRow) return
  const tops = new Set(verbs.map((v) => Math.round(v.top)))
  expect(tops.size, `the verbs on one row, ${label}`).toBe(1)
  for (const verb of verbs) {
    expect(verb.right, `${verb.name}'s right edge, ${label}`).toBeLessThanOrEqual(width)
  }
}

/**
 * The signed-in user's day, `n` days on (yyyy-MM-dd), as the server and the
 * page reckon it now: with the task-queue switch on, the OpenTask day from
 * the user's resolved day start (`rollover_time`, 3:00 AM by default); off,
 * the calendar day (`dayBoundaryForUser`, `useDayStart`) — both read from the
 * server, through the product's own rule (`openTaskDayOf`, docs/TASK-MODEL.md
 * § The OpenTask day). Between midnight and the day start the two differ, so
 * a spec that reads the wrong one fails only in that window (CI, on UTC, runs
 * in it: 2026-11-02). The twin of `openTaskToday` in
 * tests/integration/helpers.ts. Read it where it is used, after setting the
 * switch, not when the file loads.
 */
export async function openTaskDay(
  page: Page,
  n = 0,
  timezone = process.env.E2E_TZ || 'America/Chicago',
): Promise<string> {
  return addDays(openTaskDayOf(testNow(), timezone, await serverDayStart(page)), n)
}

/**
 * When the signed-in user's day starts (HH:MM), as the server reckons it now:
 * `rollover_time` with the task-queue switch on, midnight with it off
 * (`dayBoundaryForUser`). A day ends at the next day's start (`openTaskDay`).
 */
export async function serverDayStart(page: Page): Promise<string> {
  const res = await page.request.get('/api/user/preferences')
  expect(res.ok(), await res.text()).toBeTruthy()
  const { rollover_time, task_queue } = (await res.json()).data as {
    rollover_time: string
    task_queue: boolean
  }
  return task_queue ? rollover_time : CALENDAR_DAY_START
}

/**
 * A chip's text-on-background contrast, as drawn: its text colour against its
 * own (translucent) background composited over the nearest opaque ancestor.
 * Colours go through a canvas, so any CSS colour syntax (oklch included)
 * comes back as sRGB.
 */
export async function chipContrast(chip: Locator): Promise<number> {
  return chip.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d')!
    const paint = (...colors: string[]) => {
      ctx.clearRect(0, 0, 1, 1)
      for (const c of colors) {
        ctx.fillStyle = c
        ctx.fillRect(0, 0, 1, 1)
      }
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]
    }
    const opaque = (c: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = c
      ctx.fillRect(0, 0, 1, 1)
      return ctx.getImageData(0, 0, 1, 1).data[3] === 255
    }
    let base = 'white'
    for (let a = el.parentElement; a; a = a.parentElement) {
      const bg = getComputedStyle(a).backgroundColor
      if (opaque(bg)) {
        base = bg
        break
      }
    }
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        const c = v / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const style = getComputedStyle(el)
    const back = lum(paint(base, style.backgroundColor))
    const text = lum(paint(base, style.backgroundColor, style.color))
    return (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05)
  })
}

/**
 * The dashboard's view pill (P1, 2026-10-30, `ModeDock`): open its menu and
 * pick a view (`today`, `pick-mode`, `all`); the pill then names it. A menu
 * that just closed stays mounted through its exit animation, so this waits it
 * out and only ever acts on the OPEN one — else a click lands on the dying
 * menu's item as it detaches.
 */
export async function openModeMenu(page: Page): Promise<Locator> {
  await expect(page.locator('[data-mode-menu]')).toHaveCount(0)
  await page.locator('[data-mode-pill]').click()
  const menu = page.locator('[data-mode-menu][data-state="open"]')
  await expect(menu).toBeVisible()
  return menu
}

export async function pickMode(page: Page, mode: 'today' | 'pick-mode' | 'all'): Promise<void> {
  const menu = await openModeMenu(page)
  await menu.locator(`[data-mode="${mode}"]`).click()
  await expect(page.locator(`[data-mode-pill="${mode}"]`)).toBeVisible()
  await expect(page.locator('[data-mode-menu]')).toHaveCount(0)
}

/** All's order from the view pill's menu (it replaced the Now / Newest toggle in the modes). */
export async function pickAllOrder(page: Page, order: 'project' | 'new'): Promise<void> {
  const menu = await openModeMenu(page)
  await menu.locator(`[data-all-order="${order}"]`).click()
  await expect(page.locator('[data-mode-menu]')).toHaveCount(0)
}

/**
 * The dashboard scrolled to the TOP, as by hand. In one column a fresh load
 * opens on the tasks (2026-10-31, src/lib/dashboard-landing.ts); a spec about
 * what is above them (the jump-to-tasks button, the cards) starts here. A
 * scroll that isn't the landing's own ends its pin, so nothing pulls the page
 * back down.
 */
export async function fromTheTop(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
}

/*
 * CALENDAR AND CARD PAGING (2026-12-07, the E2E audit's E2E-9). Both used to be
 * copied into specs as "if the cell isn't there, click next" — a count read
 * before the popover or card had rendered took the wrong branch, and either
 * hung (the calendar turned past the month) or paged past the row. These turn
 * a known number of times and wait for each turn to land before the next.
 */

/** `yyyy-MM` → a month count, for the distance between two months. */
function monthIndex(isoDate: string): number {
  const [y, m] = isoDate.split('-').map(Number)
  return y * 12 + (m - 1)
}

/**
 * Show `isoDate`'s month (yyyy-MM-dd) in the calendar open under `root`, and
 * return that day's in-month button. The calendar is react-day-picker: each
 * day's cell (`td`) carries its ISO date in `data-day`, and a day of the month
 * before or after drawn to fill the grid carries `data-outside` — so the shown
 * month is the one its in-month cells name, and the button returned is never
 * an outside copy of the day. (The `button`'s own `data-day` is the browser's
 * `toLocaleDateString`, `src/components/ui/calendar.tsx`; not read here.)
 *
 * It counts the turns once, from the month shown when the calendar is
 * visible, clicks previous or next that many times, and waits for each click
 * to show the next month before the following one.
 */
export async function showCalendarDay(root: Page | Locator, isoDate: string): Promise<Locator> {
  const grid = root.getByRole('grid')
  await expect(grid).toBeVisible()
  const inMonth = grid.locator('td[data-day]:not([data-outside])')
  const shownOf = async () => ((await inMonth.first().getAttribute('data-day')) ?? '').slice(0, 7)
  const shown = await shownOf()
  expect(shown, 'the calendar names its month in its cells').toMatch(/^\d{4}-\d{2}$/)
  const turns = monthIndex(isoDate) - monthIndex(shown)
  const button = root.getByRole('button', { name: turns < 0 ? /previous month/i : /next month/i })
  for (let i = 1; i <= Math.abs(turns); i++) {
    await button.click()
    const want = monthIndex(shown) + Math.sign(turns) * i
    const y = Math.floor(want / 12)
    const m = String((want % 12) + 1).padStart(2, '0')
    await expect(inMonth.first()).toHaveAttribute('data-day', new RegExp(`^${y}-${m}-`))
  }
  return grid.locator(`td[data-day="${isoDate}"]:not([data-outside]) button`)
}

/** Pick `isoDate` (yyyy-MM-dd) in the calendar open under `root` (`showCalendarDay`). */
export async function pickCalendarDay(root: Page | Locator, isoDate: string): Promise<void> {
  await (await showCalendarDay(root, isoDate)).click()
}

/**
 * The dashboard's two paged cards, each naming the page it shows: the
 * Reminders card its period (`data-reminders-slot`), the Tasks card its task
 * segment (`data-tasks-page`).
 */
const CARD_PAGERS = [
  { attr: 'data-reminders-slot', previous: 'Previous time slot', next: 'Next time slot' },
  { attr: 'data-tasks-page', previous: 'Previous task segment', next: 'Next task segment' },
] as const

async function pagerOf(card: Locator) {
  await expect(card).toBeVisible()
  for (const pager of CARD_PAGERS) {
    if ((await card.getAttribute(pager.attr)) !== null) return pager
  }
  throw new Error('pageUntil: not a paged dashboard card')
}

/** Click `button` and wait for the card to show another page than `from`. */
async function turnPage(card: Locator, attr: string, from: string, button: Locator) {
  await expect(button, `the card's "${await button.getAttribute('aria-label')}"`).toBeEnabled()
  await button.click()
  await expect(card).not.toHaveAttribute(attr, from)
}

/**
 * Page a dashboard card (Reminders or Tasks) forward until `row` is on the
 * page shown. Each Next waits for the card's page to change before the row is
 * looked for again; a page's rows are drawn in the same render as its name, so
 * a row not visible then is not on that page. Fails by name when Next runs out
 * (the row is on no page) instead of looping past it.
 */
export async function pageUntil(card: Locator, row: Locator): Promise<void> {
  const pager = await pagerOf(card)
  const next = card.getByRole('button', { name: pager.next, exact: true })
  for (;;) {
    const at = (await card.getAttribute(pager.attr)) ?? ''
    if (await row.isVisible()) return
    await turnPage(card, pager.attr, at, next)
  }
}

/**
 * Page the dashboard's Reminders card to period `slotId`, back or forward,
 * each turn waiting for the card's period to change; then open its folded
 * rows ("Show more", drawn in the same render as the period, and only over
 * the row cap) unless `showMore: false`, so the card shows every row.
 */
export async function remindersCardOn(
  page: Page,
  slotId: number,
  { showMore = true }: { showMore?: boolean } = {},
): Promise<Locator> {
  const card = page.locator('section[data-reminders-panel]')
  const pager = await pagerOf(card)
  const order = (
    (await (await page.request.get('/api/time-slots')).json()).data.time_slots as {
      id: number
      start_time: string
    }[]
  )
    .sort((a, b) => a.start_time.localeCompare(b.start_time))
    .map((s) => s.id)
  for (;;) {
    const at = (await card.getAttribute(pager.attr)) ?? ''
    if (at === String(slotId)) break
    const back = order.indexOf(Number(at)) > order.indexOf(slotId)
    const button = card.getByRole('button', {
      name: back ? pager.previous : pager.next,
      exact: true,
    })
    await turnPage(card, pager.attr, at, button)
  }
  const more = card.getByRole('button', { name: /show more/i })
  if (showMore && (await more.isVisible())) await more.click()
  return card
}

/*
 * PINNING THE CLOCKS (2026-12-07, the E2E audit's E2E-8a). A spec whose rows
 * depend on the hour pins the server's clock (`POST /api/test/clock`, test
 * mode only, src/core/test-clock.ts) and the browser's (`page.clock`) to one
 * instant, so it tests the same thing whenever CI runs it. Six specs had their
 * own copy of these; they share this one.
 *
 * Pin at or before real now, never ahead: the cron jobs run on the shifted
 * clock for every user. And the task rollover is stamped as of REAL now
 * first, so a cron run on the pinned clock finds its day already done and
 * leaves every user's targets alone. (AGENTS.md, "Pinning the server's clock".)
 */

/** The E2E user's zone (globalSetup seeds it; `E2E_TZ` overrides). */
export const E2E_TZ = process.env.E2E_TZ || 'America/Chicago'

/** The most recent `hour:minute` in `zone`, at or before real now (a pin never runs ahead). */
export function mostRecent(hour: number, minute = 0, zone: string = E2E_TZ): DateTime {
  const now = DateTime.now().setZone(zone)
  const at = now.set({ hour, minute, second: 0, millisecond: 0 })
  return at > now ? at.minus({ days: 1 }) : at
}

/** Set the server's clock to `now` (an ISO instant; null: the real one). Answers the server's now. */
export async function setServerClock(
  request: APIRequestContext,
  now: string | null,
): Promise<string> {
  const res = await request.post('/api/test/clock', { data: { now } })
  expect(res.ok(), await res.text()).toBeTruthy()
  if (now !== null) serverClockPinned = true
  const served = (await res.json()).data.now as string
  pinOffsetMs = now === null ? 0 : Date.parse(served) - Date.now()
  return served
}

/** How far the server's clock is from the real one (`setServerClock`); 0 unpinned. */
let pinOffsetMs = 0

/**
 * Now on the server's clock: the real now, or — with the clock pinned — the
 * pinned instant run on since. A spec on a pinned clock makes its times from
 * this, never from `Date.now()` (a real 02:30 is not the pinned 13:00), and
 * `openTaskDay` reads its day from it.
 */
export function testNow(): Date {
  return new Date(Date.now() + pinOffsetMs)
}

/**
 * Stamp every user's task rollover as of the server's now (`POST
 * /api/test/rollover`): a user stamped today is left alone, one seen for the
 * first time is only stamped.
 */
export async function stampRollover(request: APIRequestContext): Promise<void> {
  const res = await request.post('/api/test/rollover', { data: {} })
  expect(res.ok(), await res.text()).toBeTruthy()
}

/** Whether this test pinned the server's clock and has not put it back (`unpinClocksAfter`). */
let serverClockPinned = false

/**
 * Both clocks on `at`: the rollover stamped as of real now first, then the
 * server's clock, then the browser's — `install` (the default: it runs on
 * from `at`, as a real page's does), `fixed` (`setFixedTime`: Date stays at
 * `at`, timers still run) or `none` (the spec drives the browser's itself).
 * The real clock comes back after the test on its own (`unpinClocksAfter`), or
 * earlier with `unpinClocks`. So a pin belongs in the test or in `beforeEach`:
 * one made in `beforeAll` is undone after the file's first test.
 */
export async function pinClocks(
  page: Page,
  at: DateTime,
  { browser = 'install' }: { browser?: 'install' | 'fixed' | 'none' } = {},
): Promise<void> {
  expect(at <= DateTime.now(), `pin ${at.toISO()} is ahead of real now`).toBe(true)
  await stampRollover(page.request)
  await setServerClock(page.request, at.toUTC().toISO())
  if (browser === 'install') await page.clock.install({ time: at.toJSDate() })
  if (browser === 'fixed') await page.clock.setFixedTime(at.toJSDate())
}

/** The server's real clock back, and the rollover stamped as of it. */
export async function unpinClocks(request: APIRequestContext): Promise<void> {
  await setServerClock(request, null)
  serverClockPinned = false
  await stampRollover(request)
}
