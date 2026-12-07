/**
 * VISUAL-PARITY HARNESS (UI-1, 2026-12-06): does a refactor branch render
 * exactly what its base commit rendered? Not CI, not `test:e2e`: run by hand,
 * twice — once on the base commit to make the baseline, once on the branch to
 * compare — in the same worktree, in the same session.
 *
 *   git switch --detach <base-sha>        # a clean tree first; e.g. the PR's merge base
 *   npm run test:visual -- --update-snapshots   # builds, then writes .tmp/visual/baseline/
 *   git switch <branch>
 *   npm run test:visual                   # builds the branch, compares; any diff fails
 *
 * Always the whole run: a `--project` or `-g` subset compares only part of it.
 * A plain run never writes a baseline (`updateSnapshots: 'none'`): a missing
 * one fails.
 *
 * `E2E_PREBUILT=1` (skip the build) only re-runs an unchanged tree on the
 * harness's own last build: the global setup refuses it after a checkout, an
 * edit or an `npm run build` (it records the tree each build was made from),
 * and the seed step refuses a `.next` without the harness's pinned build stamp
 * (below). `E2E_PORT` picks the port as for E2E. A failure leaves the
 * expected/actual/diff images and texts under `.tmp/visual/results/`.
 *
 * WHAT IS COMPARED. Each surface below at 1280×800 and 375×812, light and
 * dark (the four projects in playwright.visual.config.ts), in two modes, both
 * by default (`VISUAL_MODE=pixel` or `dom` for one):
 *  - pixel: `toHaveScreenshot`, zero tolerance (`threshold: 0`,
 *    `maxDiffPixels: 0`), animations finished, caret hidden;
 *  - dom: the page's accessibility tree (`ariaSnapshot`) and its body's
 *    outerHTML — scripts, styles and links (build hashes) removed, React and
 *    Radix ids renumbered by first appearance (they come from `useId`, whose
 *    values shift when a component tree is split) — compared as text. For a
 *    verbatim move this is the real invariant (same DOM, same class lists),
 *    and it reads as a diff where the pixels alone would be a blur.
 * Every check is `expect.soft`, so one failure doesn't hide the rest and the
 * report names each surface that changed.
 *
 * DETERMINISM — what makes two runs of the same code produce the same bytes:
 *  - Own database and user: `data/test-visual.db`, one fixture user
 *    (globalSetup.ts), nothing shared with E2E.
 *  - One fixed instant X (visual-at.ts: a Wednesday, 10:30 AM Chicago), never
 *    "now". The seed step (seed.setup.ts) stamps the task rollover on the real
 *    clock, pins the server's clock to X (POST /api/test/clock,
 *    src/core/test-clock.ts), makes everything through the API with dates
 *    worked out from X, then rewrites the stamps the running clock left (a
 *    few seconds past X) to explicit instants from X.
 *  - The server's pin is an offset, so the clock runs on from X: every test
 *    re-pins it before its first page, and X and every seeded time are far
 *    from a minute, period or day boundary.
 *  - The browser's clock: `page.clock.setFixedTime(X)` — every `Date` reads X
 *    for the whole test. NOT `install` + `pauseAt`, which the audit proposed:
 *    a paused clock also stops every timer and animation frame, and the
 *    dashboard draws nothing until its timers run; running the fake clock
 *    forward by hand then depends on how far the page's fetches had got in
 *    real time — the opposite of deterministic. A fixed `Date` gives the same
 *    time-derived text on every run, and the page settles on its own.
 *  - The session. The server stamps a session cookie's expiry seven days after
 *    ITS now, X, which the browser (on the real clock) has passed, so a cookie
 *    re-issued while pinned is dropped at once and the next fetch is a 401.
 *    The seed step signs in on the real clock and saves the session; here,
 *    every `/api/auth/*` request is fetched through a separate request context
 *    (whose cookie jar is not the page's: `route.fetch()` would store the
 *    dead cookie in the page's) and answered without its `set-cookie`.
 *    Nothing else sets the session cookie.
 *  - The build stamp (the sidebar's and Settings' "v… · <date>") comes from
 *    `NEXT_PUBLIC_BUILD_ID`, so the visual config builds with a fixed one
 *    instead of masking it; the seed step checks it.
 *  - Nothing is clicked or captured until every request the page made has
 *    come back (`quiet`): a fetch that lands late moves the page, and a menu
 *    opened before it sits 30 px off.
 *  - Chromium rasterises in software, text on whole pixels
 *    (`DETERMINISTIC_RASTER` in the config): with the GPU, two runs differed
 *    by a few anti-aliased pixels of a glyph.
 *  - Timezone and locale pinned (America/Chicago, en-US), device scale 1,
 *    service workers blocked (as in E2E).
 *  - Looking never writes: after each surface the undo log must hold what the
 *    seed left (a tap on a reminder considers it, a tap on a quota chip logs
 *    +1, a tap on the defer clock defers — each surface opens another way).
 *
 * MASKS: none. Every surface settled without one. A mask is a hole in the
 * check: add one only on an explicit locator, with the reason beside it.
 *
 * DROPPED SURFACES: none so far. A surface that can't be made deterministic in
 * either mode is removed from here and named in its PR; the dev-deploy
 * screenshots cover it.
 */

import {
  test,
  expect,
  request as playwrightRequest,
  type APIRequestContext,
  type Locator,
  type Page,
  type Request,
} from '@playwright/test'
import { holdUntil } from '../e2e/fixtures'
import { STORAGE_STATE, X, pinServer, seeded, undoEntries } from './visual-at'

const MODE = process.env.VISUAL_MODE ?? 'both'
if (!['both', 'pixel', 'dom'].includes(MODE)) {
  // Any other value would switch both modes off and pass every surface.
  throw new Error(`VISUAL_MODE must be both, pixel or dom (got "${MODE}")`)
}
const PIXEL = MODE === 'both' || MODE === 'pixel'
const DOM = MODE === 'both' || MODE === 'dom'

test.use({ storageState: STORAGE_STATE })

/** The seed step's ids, read when a test starts (the seed project runs first). */
let ids: Record<string, number> = {}

/** The side context `/api/auth/*` is fetched through (see "The session" above). */
let side: APIRequestContext | null = null

/**
 * The page's requests still in flight, but for the sync stream (an
 * EventSource that never ends, which is also why `networkidle` can't be used).
 */
let inFlight = new Set<Request>()
const isStream = (r: Request) => new URL(r.url()).pathname === '/api/sync/stream'

test.beforeEach(async ({ page, baseURL }) => {
  ids = seeded()
  const pending = new Set<Request>()
  inFlight = pending
  page.on('request', (r) => {
    if (!isStream(r)) pending.add(r)
  })
  page.on('requestfinished', (r) => pending.delete(r))
  page.on('requestfailed', (r) => pending.delete(r))
  const own = await playwrightRequest.newContext({ baseURL })
  side = own
  await page.context().route('**/api/auth/**', async (route) => {
    const req = route.request()
    const response = await own.fetch(req.url(), {
      method: req.method(),
      headers: await req.allHeaders(),
      data: req.postDataBuffer() ?? undefined,
      maxRedirects: 0,
    })
    const headers = { ...response.headers() }
    delete headers['set-cookie']
    await route.fulfill({ response, headers })
  })
  await pinServer(page.request)
  await page.clock.setFixedTime(X.toJSDate())
})

test.afterEach(async ({ page }) => {
  // Looking never writes: a surface whose opening gesture changed a task (a
  // tap that considers, a chip tap that logs +1) would change every surface
  // after it.
  expect(undoEntries(), 'this surface changed the data: open it another way').toBe(ids.undoEntries)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await side?.dispose()
  side = null
})

/**
 * The body's markup, made comparable between two builds and two runs: no
 * scripts, styles or links (build hashes), no comments (React's Suspense
 * markers — `<!--$-->` — are there or not depending on how the stream
 * arrived), and every `useId` value (React's `_R_…_` / `_r_…_`, inside Radix's
 * `radix-…` ids and the aria references to them) renumbered by first
 * appearance: they count the hooks called before them, so they shift with the
 * order data arrives in and with a component split.
 */
async function normalisedHtml(page: Page): Promise<string> {
  const html = await page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement
    clone
      .querySelectorAll('script, style, link, noscript, next-route-announcer')
      .forEach((el) => el.remove())
    const comments = document.createTreeWalker(clone, NodeFilter.SHOW_COMMENT)
    const found: Node[] = []
    while (comments.nextNode()) found.push(comments.currentNode)
    found.forEach((node) => node.parentNode?.removeChild(node))
    return clone.outerHTML
  })
  const seen = new Map<string, string>()
  return html
    .replace(/_[Rr]_[A-Za-z0-9]+_|«[^»]*»|:[Rr][0-9a-z]+:/g, (id) => {
      if (!seen.has(id)) seen.set(id, `id${seen.size + 1}`)
      return seen.get(id)!
    })
    .replace(/></g, '>\n<')
}

/**
 * The markup once it has stopped changing: two reads in a row the same, as
 * `toHaveScreenshot` waits for two identical shots. (In `dom` mode nothing
 * else has waited for the page to settle.)
 */
async function settledHtml(page: Page): Promise<string> {
  let last = ''
  await expect
    .poll(async () => {
      const now = await normalisedHtml(page)
      const same = now === last
      last = now
      return same
    })
    .toBe(true)
  return last
}

/**
 * Both modes for one surface; `fullPage` for a page, the viewport for an
 * overlay. The DOM is read first: taking a screenshot leaves marks in it (the
 * caret-hiding style leaves an empty `style=""` on every input).
 */
async function capture(page: Page, name: string, opts: { fullPage: boolean }) {
  await quiet()
  if (DOM) {
    const html = await settledHtml(page)
    const aria = await page.locator('body').ariaSnapshot()
    expect.soft(aria, `${name}: aria`).toMatchSnapshot(`${name}.aria.yml`)
    expect.soft(html, `${name}: html`).toMatchSnapshot(`${name}.html`)
  }
  if (PIXEL) {
    await expect.soft(page).toHaveScreenshot(`${name}.png`, { fullPage: opts.fullPage })
  }
}

/**
 * Every request the page has made has come back. A surface's first content can
 * show before its last fetch lands (a Settings section, a count above a row),
 * and what lands later moves the page: a shot or a menu's position taken
 * before that differs from run to run. So nothing is clicked or captured
 * until the page is quiet.
 */
async function quiet() {
  await expect.poll(() => inFlight.size).toBe(0)
}

/** Load a page, wait for the content that says it has its data, then for quiet. */
async function load(page: Page, url: string, ready: string) {
  await page.goto(url)
  await expect(page.locator(ready).first()).toBeVisible()
  await quiet()
}

const segRow = (page: Page, id: number) =>
  page.locator(`[data-task-segment="days"] [data-segment-task="${id}"]`)

test('dashboard', async ({ page }) => {
  await load(page, '/', `#task-row-${ids.overdue}`)
  await expect(page.locator('#track-card')).toBeVisible()
  await capture(page, 'dashboard', { fullPage: true })
})

test('queue card with its selection bar', async ({ page }) => {
  await load(page, '/', '[data-tasks-panel]')
  // The card's pager draws each page; only the one showing is visible.
  const card = page.locator('[data-tasks-panel]')
  await card.locator('[data-queue-select-toggle]').filter({ visible: true }).click()
  await card
    .locator(`[data-segment-task="${ids.tomorrow}"]`)
    .filter({ visible: true })
    .getByText('Sketch the gallery poster')
    .click()
  await expect(page.locator('[data-queue-selection-bar]')).toBeVisible()
  await capture(page, 'queue-selection', { fullPage: false })
})

test('reminders page', async ({ page }) => {
  await load(page, '/reminders', '[data-task-segment="days"]')
  await capture(page, 'reminders', { fullPage: true })
})

test('quotas page', async ({ page }) => {
  await load(page, '/quotas', '[data-track-chip]')
  await capture(page, 'quotas', { fullPage: true })
})

test('task details page', async ({ page }) => {
  await load(page, `/tasks/${ids.tomorrow}`, '[data-this-one]')
  await capture(page, 'task-page', { fullPage: true })
})

/**
 * The Quick panel from the dashboard: a double-click on the row at its
 * neutral spot (56 px in, just above its bottom edge), as
 * tests/e2e/editor-every-time.spec.ts does — the centre can be a chip with a
 * menu of its own, the title is a link.
 */
async function openQuickPanel(page: Page, id: number) {
  await load(page, '/', `#task-row-${id}`)
  const row = page.locator(`#task-row-${id}`)
  await row.scrollIntoViewIfNeeded()
  const box = (await row.boundingBox())!
  await row.dblclick({ position: { x: 56, y: box.height - 6 } })
  await expect(page.getByRole('dialog').locator('[data-this-one]')).toBeVisible()
}

test('Quick panel: this one', async ({ page }) => {
  await openQuickPanel(page, ids.overdue)
  await capture(page, 'quick-panel-this-one', { fullPage: false })
})

test('Quick panel: every time', async ({ page }) => {
  await openQuickPanel(page, ids.repeat)
  await page.getByRole('dialog').locator('[data-quick-panel-repeat-link]').click()
  await expect(page.getByRole('region', { name: 'Editing every time' })).toBeVisible()
  await capture(page, 'quick-panel-every-time', { fullPage: false })
})

test('reminder detail modal', async ({ page }) => {
  // A tap on a reminder row considers it: Cmd/Ctrl+Enter on the focused row
  // opens its details instead (ReminderRow's keyboard path).
  await load(page, '/reminders', `[data-reminder-id="${ids.remMorning}"]`)
  await page.locator(`[data-reminder-id="${ids.remMorning}"]`).focus()
  await page.keyboard.press('Control+Enter')
  await expect(page.locator(`[data-reminder-detail="${ids.remMorning}"]`)).toBeVisible()
  await capture(page, 'reminder-detail', { fullPage: false })
})

test('quota detail modal', async ({ page }) => {
  // A tap on a chip logs +1 and a right-click −1. On /quotas a HOLD selects
  // it, and the selection bar's Details opens its bubble, whose Open is the
  // editor (as tests/e2e/interval-quotas.spec.ts).
  await load(page, '/quotas', `[data-track-chip="${ids.quotaWeekly}"]`)
  const bar = page.locator('[data-quota-selection-bar]')
  await holdUntil(page.locator(`[data-track-chip="${ids.quotaWeekly}"]`), () =>
    expect(bar).toBeVisible(),
  )
  await bar.getByRole('button', { name: 'Details', exact: true }).click()
  await page.locator('[data-track-popover]').getByRole('button', { name: 'Open' }).click()
  await expect(page.locator(`[data-quota-detail="${ids.quotaWeekly}"]`)).toBeVisible()
  await capture(page, 'quota-detail', { fullPage: false })
})

test('settings', async ({ page }) => {
  await load(page, '/settings', 'main')
  await capture(page, 'settings', { fullPage: true })
})

test('history', async ({ page }) => {
  await load(page, '/history', 'text=Book the boiler service')
  await capture(page, 'history', { fullPage: true })
})

/**
 * A row menu: a popup menu at desktop width, a sheet (a dialog) on a phone.
 * The trigger is put mid-screen first: at the bottom of a phone it sits under
 * the tab bar.
 */
async function openRowMenu(page: Page, trigger: Locator, opts: { title?: boolean } = {}) {
  await trigger.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  // A title is right-clicked near its start: on a phone it wraps around the
  // row's buttons, which cover its centre (as tests/e2e/qr-show-in-list.spec.ts).
  await trigger.click({ button: 'right', ...(opts.title ? { position: { x: 12, y: 8 } } : {}) })
}

const rowMenu = (page: Page) => page.getByRole('menu').or(page.getByRole('dialog'))

test('row peek bubble', async ({ page }) => {
  await load(page, '/reminders', '[data-task-segment="days"]')
  await openRowMenu(page, segRow(page, ids.days1).getByText('Tidy the desk drawer'), {
    title: true,
  })
  await expect(page.locator(`[data-task-peek="${ids.days1}"]`)).toBeVisible()
  await capture(page, 'row-peek', { fullPage: false })
})

test('On deck menu', async ({ page }) => {
  await load(page, '/reminders', '[data-task-segment="days"]')
  await openRowMenu(page, segRow(page, ids.days1).locator('[data-on-deck]'))
  await expect(rowMenu(page)).toBeVisible()
  await capture(page, 'on-deck-menu', { fullPage: false })
})

test('target menu', async ({ page }) => {
  await load(page, '/reminders', '[data-task-segment="days"]')
  await openRowMenu(page, segRow(page, ids.days1).locator('[data-target-today]'))
  await expect(rowMenu(page)).toBeVisible()
  await capture(page, 'target-menu', { fullPage: false })
})

test('defer menu', async ({ page }) => {
  await load(page, '/', `#task-row-${ids.overdue}`)
  // A tap on the clock defers every overdue task: a right-click opens its menu.
  await page.locator('[data-snooze-all-fab]').click({ button: 'right' })
  await expect(rowMenu(page)).toBeVisible()
  await capture(page, 'defer-menu', { fullPage: false })
})
