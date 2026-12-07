/**
 * CONSIDERED IN A FAST BURST (2026-10-26, Trent on the Mac app's dashboard):
 * tapping Considered on one row after another, a row he had already handled
 * vanished, came back for a moment and vanished again — and his next tap,
 * aimed at the row below, landed on it instead.
 *
 * The cause: the surface dropped its optimistic changes on the first render
 * after the last write answered, against the payload it then held — in a
 * burst, the one fetched BEFORE the burst (each tap's follow-up refresh is
 * superseded by the next tap's and dropped by the latest-request guard). So
 * every row of the burst came back until the last refresh landed. Now each
 * change stays until a payload requested after its write answered is on
 * screen (`src/lib/pending-overlay.ts`).
 *
 * The network is as slow as a large account's: the server answers at once
 * and `page.route` delivers the answer later, so what each payload contains
 * is fixed by when it was requested. Every animation frame's waiting rows are
 * recorded, so a one-frame blip fails. Several tap paces, since the race
 * depends on how the taps fall between the answers.
 *
 * When to stop recording is decided by counting, not by a timer
 * (`SlowNetwork.settled`): once nothing routed is still out and a refresh
 * requested after the last write answered has been delivered, no payload on
 * its way can still list a tapped row. (A fixed 1.5 s pause stood here
 * before: about 15 s a suite, with no account of what had landed.)
 *
 * Its own user (`queue@opentask.local`, as deadlines-teal): the switch on.
 * Unique titles; every task trashed in `finally`.
 */
import { test, expect, backdateCreated, uniqueTitle } from './fixtures'
import type { Page, Route } from '@playwright/test'

test.describe.configure({ mode: 'serial' })

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Username').fill('queue@opentask.local')
  await page.getByLabel('Password').fill('testpass123')
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL('/', { timeout: 10_000 })
}

/**
 * A task is made "yesterday": a task made today waits for its segment's next
 * cadence day (2026-10-31), and this spec reads tasks in today's segments. A
 * reminder is made as is (the rule is the task segments').
 */
async function create(page: Page, data: Record<string, unknown>): Promise<number> {
  const res = await page.request.post('/api/tasks', { data })
  expect(res.ok(), `create ${JSON.stringify(data)}`).toBeTruthy()
  const id = (await res.json()).data.id as number
  if (!data.is_reminder) backdateCreated([id], { inSegments: true })
  return id
}

async function trash(page: Page, ids: number[]) {
  if (ids.length) await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
}

/** Which rows the frame recorder reads, and where each keeps its id. */
interface Rows {
  /** Every row of the list. */
  selector: string
  /** The attribute holding the row's id, less `prefix`. */
  attr: string
  prefix?: string
  /** Only rows still showing their "Mark …" circle (not ones already handled). */
  waiting?: boolean
}

/** The task card's waiting rows. */
const CARD_ROWS: Rows = {
  selector: '[data-tasks-panel] [data-segment-task]',
  attr: 'data-segment-task',
  waiting: true,
}
/** The dashboard task list's rows. */
const LIST_ROWS: Rows = { selector: '[id^="task-row-"]', attr: 'id', prefix: 'task-row-' }
/** The /reminders page's waiting rows. */
const REMINDER_ROWS: Rows = {
  selector: '[data-reminder-id]',
  attr: 'data-reminder-id',
  waiting: true,
}

/** Records, on every animation frame, the ids of the `rows` on screen. */
async function recordFrames(page: Page, rows: Rows) {
  await page.evaluate(({ selector, attr, prefix = '', waiting = false }) => {
    const w = window as unknown as { __frames: string[]; __raf: number }
    w.__frames = []
    const tick = () => {
      const ids = [...document.querySelectorAll(selector)]
        .filter((r) => !waiting || r.querySelector('button[aria-label^="Mark \\""]'))
        .map((r) => (r.getAttribute(attr) ?? '').slice(prefix.length))
      const line = ids.join(',')
      if (w.__frames[w.__frames.length - 1] !== line) w.__frames.push(line)
      w.__raf = requestAnimationFrame(tick)
    }
    tick()
  }, rows)
}

async function stopFrames(page: Page): Promise<string[][]> {
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: string[]; __raf: number }
    cancelAnimationFrame(w.__raf)
    return w.__frames
  })
  return frames.map((f) => (f ? f.split(',') : []))
}

/** The ids that left the waiting list and later came back into it. */
function reappeared(frames: string[][], ids: number[]): number[] {
  return ids.filter((id) => {
    let gone = false
    for (const f of frames) {
      const has = f.includes(String(id))
      if (!has) gone = true
      else if (gone) return true
    }
    return false
  })
}

const later = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * The slow network, counted. Each routed request is fetched from the server at
 * once (so its payload is fixed when the page asked for it) and handed to the
 * page `delayMs` later — the delays and the tap gaps are this spec's inputs,
 * the shape of the race, not waits for anything.
 *
 * `settled()` is the end of the burst, decided by counting: no routed request
 * is still out, and a refresh the page asked for after the last write was
 * answered has been delivered. Every payload that could still list a tapped
 * row was asked for before that write answered, so by then each has been
 * delivered to the page. It also refuses to settle if no write ever went
 * through a `write` route: a route that matches nothing the page sends (the
 * reminders half routed `bulk/complete` while the circle posts `/:id/done`)
 * would leave the race unexercised and the burst trivially "settled".
 */
class SlowNetwork {
  private seq = 0
  private out = 0
  private lastWriteAnswered = 0
  private freshRefreshDelivered = false
  private writesSeen = 0

  constructor(private readonly page: Page) {}

  /**
   * Route `pattern` through the slow network: a `write`, a `refresh` of the
   * list under test, or `other` (counted while out, but no list's refresh).
   */
  async route(pattern: string | RegExp, delayMs: number, kind: 'write' | 'refresh' | 'other') {
    await this.page.route(pattern, async (route: Route) => {
      const askedAt = ++this.seq
      this.out++
      if (kind === 'write') this.writesSeen++
      try {
        const response = await route.fetch()
        await later(delayMs)
        // A write is stamped BEFORE it is handed over: the page's follow-up
        // refresh can reach this handler before `fulfill` returns here, and
        // must count as asked after the answer.
        if (kind === 'write') {
          this.lastWriteAnswered = ++this.seq
          this.freshRefreshDelivered = false
        }
        await route.fulfill({ response })
        if (kind === 'refresh' && askedAt > this.lastWriteAnswered) {
          this.freshRefreshDelivered = true
        }
      } finally {
        this.out--
      }
    })
  }

  async settled() {
    expect(this.writesSeen, 'no write went through a slowed write route').toBeGreaterThan(0)
    await expect
      .poll(() => this.out === 0 && this.freshRefreshDelivered, {
        message: 'every routed request answered, and a refresh after the last write delivered',
      })
      .toBe(true)
  }
}

const firstCircle = (page: Page) =>
  page.locator('[data-tasks-panel] button[aria-label^="Mark \\""]:visible').first()

async function rowIdOf(page: Page) {
  const row = firstCircle(page).locator('xpath=ancestor::*[@data-segment-task][1]')
  return Number(await row.getAttribute('data-segment-task'))
}

test.beforeEach(async ({ page }) => {
  await signIn(page)
  const res = await page.request.post('/api/test/task-queue', { data: { enabled: true } })
  expect(res.ok()).toBeTruthy()
})
test.afterAll(async ({ request }) => {
  await request.post('/api/test/task-queue', { data: { enabled: false } })
})

/**
 * The burst as a hand makes it: five taps on the top waiting row, each a beat
 * after the last, with the network as slow as a large account's (the server
 * answers at once; the page gets the answer later). Several paces: the race
 * depends on how the taps fall between the answers.
 */
const RUNS = [
  ...[120, 220, 320, 450].map((gap) => ({ gap, viewport: { width: 1280, height: 900 } })),
  // The phone's layout: the same card, one column.
  ...[120, 320].map((gap) => ({ gap, viewport: { width: 375, height: 812 } })),
]

for (const { gap, viewport } of RUNS) {
  test(`five taps ${gap} ms apart at ${viewport.width}: no considered row comes back`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    const ids: number[] = []
    try {
      for (let i = 0; i < 7; i++) {
        ids.push(await create(page, { title: uniqueTitle(`CB burst ${i}`), horizon: 'days' }))
      }
      const network = new SlowNetwork(page)
      await network.route(/\/api\/reminders(\?|$)/, 450, 'refresh')
      // The dashboard's task list, not the card: slow too, but not its refresh.
      await network.route(/\/api\/tasks\?limit=/, 350, 'other')
      await network.route('**/api/task-segments/consider', 250, 'write')
      await page.goto('/?tasks=days')
      await expect(page.locator('[data-tasks-panel]')).toHaveAttribute(
        'data-tasks-page',
        'tasks:days',
      )
      await expect(firstCircle(page)).toBeVisible()
      await recordFrames(page, CARD_ROWS)
      const tapped: number[] = []
      for (let i = 0; i < 5; i++) {
        const circle = firstCircle(page)
        tapped.push(await rowIdOf(page))
        const box = await circle.boundingBox()
        if (!box) throw new Error('no circle')
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
        await later(gap)
      }
      // Everything answered and refreshed: the five are gone for good.
      for (const id of tapped) {
        await expect(page.locator(`[data-tasks-panel] [data-segment-task="${id}"]`)).toHaveCount(0)
      }
      await network.settled()
      const frames = await stopFrames(page)
      expect(new Set(tapped).size, `tapped ${tapped}`).toBe(5)
      expect(reappeared(frames, tapped), `frames: ${JSON.stringify(frames)}`).toEqual([])
    } finally {
      await trash(page, ids)
    }
  })
}

/**
 * The dashboard's task list, the same race: its rows are whole tasks the
 * fetch replaces, and a refresh started before the next tap's write used to
 * land after that tap had taken its row off, putting it back. Done, five
 * times, a beat apart, on a project's list.
 */
for (const gap of [120, 650]) {
  test(`the task list: five Done taps ${gap} ms apart, no row comes back`, async ({ page }) => {
    const ids: number[] = []
    const project = await page.request.post('/api/projects', {
      data: { name: uniqueTitle('CB project') },
    })
    const projectId = (await project.json()).data.id as number
    try {
      const at = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString()
      for (let i = 0; i < 7; i++) {
        ids.push(
          await create(page, {
            title: uniqueTitle(`CB list ${i}`),
            project_id: projectId,
            target_at: at,
          }),
        )
      }
      // A write answering slower than a refresh: the order that let an older
      // refresh land after the next tap had taken its row off.
      const network = new SlowNetwork(page)
      await network.route(/\/api\/tasks\?limit=/, 300, 'refresh')
      await network.route(/\/api\/tasks\/\d+\/done$/, 600, 'write')
      await page.goto(`/?project=${projectId}`)
      const doneButton = () => page.getByRole('button', { name: /^Mark ".*CB list.*" as done$/ })
      // Six of the seven show (the list's row cap): enough for five taps.
      await expect(doneButton().nth(5)).toBeVisible()
      await recordFrames(page, LIST_ROWS)
      const tapped: number[] = []
      for (let i = 0; i < 5; i++) {
        const button = doneButton().first()
        const row = button.locator('xpath=ancestor::*[starts-with(@id, "task-row-")][1]')
        tapped.push(Number((await row.getAttribute('id'))!.slice('task-row-'.length)))
        await button.click()
        await later(gap)
      }
      for (const id of tapped) await expect(page.locator(`#task-row-${id}`)).toHaveCount(0)
      await network.settled()
      const frames = await stopFrames(page)
      expect(new Set(tapped).size, `tapped ${tapped}`).toBe(5)
      expect(reappeared(frames, tapped), `frames: ${JSON.stringify(frames)}`).toEqual([])
    } finally {
      await trash(page, ids)
      await page.request.delete(`/api/projects/${projectId}`)
    }
  })
}

/**
 * Reminders, the same race (the /reminders page): a considered reminder's id
 * is stripped from every payload while its write is out — and must stay
 * stripped until a payload requested after its write answered lands, even
 * when the refresh the answer asks for waits behind a row still leaving.
 */
for (const gap of [120, 650]) {
  test(`reminders: five Considered taps ${gap} ms apart, no row comes back`, async ({ page }) => {
    const ids: number[] = []
    try {
      const slots = (await (await page.request.get('/api/time-slots')).json()).data.time_slots as {
        start_time: string
      }[]
      const [h, m] = slots[0].start_time.split(':').map(Number)
      for (let i = 0; i < 7; i++) {
        ids.push(
          await create(page, {
            title: uniqueTitle(`CB reminder ${i}`),
            is_reminder: true,
            rrule: `FREQ=DAILY;BYHOUR=${h};BYMINUTE=${m}`,
          }),
        )
      }
      const network = new SlowNetwork(page)
      await network.route(/\/api\/reminders(\?|$)/, 300, 'refresh')
      // The circle's write: `POST /api/tasks/:id/done` (`completionRequest`,
      // src/lib/prompt-intents.ts), one reminder per tap.
      await network.route(/\/api\/tasks\/\d+\/done$/, 600, 'write')
      await page.goto('/reminders')
      const circle = () =>
        page.getByRole('button', { name: /^Mark ".*CB reminder.*" as considered$/ })
      // Before its period starts (the small hours, until the day's first
      // period), a slot previews 5 rows behind "Show all N" (§7.3,
      // `SLOT_PREVIEW_COUNT`): open it, so all 7 are rows whatever the hour.
      await expect(circle().first()).toBeVisible()
      const slot = page.locator('[data-slot-group]', { has: circle().first() })
      const showAll = slot.getByRole('button', { name: /^Show all \d+/ })
      if ((await showAll.count()) > 0) await showAll.click()
      await expect(circle()).toHaveCount(7)
      await recordFrames(page, REMINDER_ROWS)
      const tapped: number[] = []
      for (let i = 0; i < 5; i++) {
        const button = circle().first()
        const row = button.locator('xpath=ancestor::*[@data-reminder-id][1]')
        tapped.push(Number(await row.getAttribute('data-reminder-id')))
        const box = await button.boundingBox()
        if (!box) throw new Error('no circle')
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
        await later(gap)
      }
      await expect(circle()).toHaveCount(2)
      await network.settled()
      const frames = await stopFrames(page)
      expect(new Set(tapped).size, `tapped ${tapped}`).toBe(5)
      expect(reappeared(frames, tapped), `frames: ${JSON.stringify(frames)}`).toEqual([])
    } finally {
      await trash(page, ids)
    }
  })
}
