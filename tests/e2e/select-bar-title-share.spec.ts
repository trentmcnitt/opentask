/**
 * THE SELECT BAR'S EDITABLE TITLE AND SHARE (Trent, 2026-11-18):
 *
 * - With one task picked the bar's title is a button; a click makes it a
 *   field holding the whole title, wrapping. Enter or leaving the field
 *   saves (one request, one Undo); Escape puts it back; an unchanged or
 *   empty title saves nothing.
 * - A title edit never ends the selection, hold-started or not. A press on
 *   anything else on the bar saves the open field first, on the press itself.
 * - ⋯ → Share hands the task's text to the browser's share sheet, or — with
 *   none — copies it and says "Copied". The selection stays.
 *
 * Its own user (`queue@opentask.local`, as qr-select-detail): the switch on,
 * lean rows, at 375. Unique titles; every task trashed in `finally`.
 */
import fs from 'fs'
import path from 'path'
import Database from 'better-sqlite3'
import { test, expect, uniqueTitle, withPreferences } from './fixtures'
import type { Locator, Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Username').fill('queue@opentask.local')
  await page.getByLabel('Password').fill('testpass123')
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL('/', { timeout: 10_000 })
}

async function trash(page: Page, ids: number[]) {
  if (ids.length) await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
}

async function titleOf(page: Page, id: number): Promise<string> {
  return (await (await page.request.get(`/api/tasks/${id}`)).json()).data.title
}

/**
 * Two days before now, to the second (the stamp's format): the instant
 * `daysTask` backdates to. A test that picks several rows takes ONE and
 * passes it to each `daysTask`, so the rows share it exactly (below).
 */
function twoDaysAgo(): string {
  const at = new Date(Date.now() - 2 * 864e5)
  at.setUTCMilliseconds(0)
  return at.toISOString().replace('.000Z', 'Z')
}

/**
 * A settled `days` one-off made at `createdAt` (two days ago): it waits in
 * today's Days segment.
 *
 * WHY AN EXPLICIT INSTANT (2026-12-07): this stamped SQLite's own 'now' minus
 * two days, once per task. Three calls in a row usually landed in the same
 * second, and the Newest view, which orders by `created_at`, kept them in the
 * list's own order; when the calls straddled a second boundary (more often
 * under CI's load) the later rows were newer and drawn first. The multi-pick
 * Share and Copy tests read the drawn order, but the bar shares the selection
 * in the page's task order, so they failed only then: "Share with three
 * picked" on #542 and #545. Rows made in one test now share one instant.
 */
async function daysTask(
  page: Page,
  title: string,
  extra: object = {},
  createdAt: string = twoDaysAgo(),
): Promise<number> {
  const res = await page.request.post('/api/tasks', {
    data: { title, horizon: 'days', ...extra },
  })
  const id = (await res.json()).data.id as number
  const db = new Database(path.join(process.cwd(), 'data', 'test-e2e.db'))
  try {
    db.prepare(`UPDATE tasks SET new_ended_at = created_at, created_at = ? WHERE id = ?`).run(
      createdAt,
      id,
    )
  } finally {
    db.close()
  }
  return id
}

async function holdRow(page: Page, title: Locator, shown: () => Promise<void>) {
  await title.scrollIntoViewIfNeeded()
  const box = (await title.boundingBox())!
  await page.mouse.move(box.x + 12, box.y + 8)
  await page.mouse.down()
  try {
    await shown()
  } finally {
    await page.mouse.up()
  }
}

const card = (page: Page) => page.locator('[data-tasks-panel]')
const row = (page: Page, id: number) => card(page).locator(`[data-segment-task="${id}"]`)
const queueBar = (page: Page) => page.locator('[data-queue-selection-bar]')
/** The bar's Share: its own button beside ⋯ (2026-12-04; under ⋯ before). */
const shareButton = (bar: Locator) => bar.locator('[data-bar-share]')
const field = (bar: Locator) => bar.locator('[data-selection-title-field]')

/** Every request that writes a task, counted. */
function countWrites(page: Page): () => number {
  let n = 0
  page.on('request', (r) => {
    const p = new URL(r.url()).pathname
    if (r.method() !== 'GET' && p.startsWith('/api/tasks')) n++
  })
  return () => n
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

test('a held row: the title opens whole in a field; Escape and an unchanged title save nothing; Enter saves once, with Undo, and the hold’s selection stays', async ({
  page,
}) => {
  const long = uniqueTitle(
    'TE held: a synthetic title long enough that the bar has to cut it short on a phone',
  )
  const id = await daysTask(page, long)
  try {
    await page.goto('/')
    const bar = queueBar(page)
    await holdRow(page, row(page, id).getByText(/^TE held/), () => expect(bar).toBeVisible())
    const writes = countWrites(page)

    // The whole title, in a field that wraps: taller than one line.
    await bar.locator('[data-selection-title]').click()
    await expect(field(bar)).toBeFocused()
    await expect(field(bar)).toHaveValue(long)
    const box = (await field(bar).boundingBox())!
    expect(box.height).toBeGreaterThan(30)
    await expect(bar).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: '.tmp/screens/title-edit-open-375.png', animations: 'disabled' })

    // Escape: back to the title, the selection kept, nothing sent.
    await field(bar).fill('TE thrown away')
    await page.keyboard.press('Escape')
    await expect(field(bar)).toHaveCount(0)
    await expect(bar.locator('[data-selection-title]')).toContainText('TE held')
    await expect(bar).toBeVisible()

    // Unchanged, and emptied: nothing sent, the selection kept.
    await bar.locator('[data-selection-title]').click()
    await page.keyboard.press('Enter')
    await expect(field(bar)).toHaveCount(0)
    await bar.locator('[data-selection-title]').click()
    await field(bar).fill('   ')
    await page.keyboard.press('Enter')
    await expect(bar.locator('[data-selection-title]')).toContainText('TE held')
    expect(writes()).toBe(0)

    // Enter saves: one request, the hold's selection stays, Undo puts it back.
    const renamed = uniqueTitle('TE renamed')
    await bar.locator('[data-selection-title]').click()
    await field(bar).fill(renamed)
    await page.keyboard.press('Enter')
    await expect.poll(() => titleOf(page, id)).toBe(renamed)
    await expect(bar.locator('[data-selection-title]')).toContainText(renamed)
    expect(writes()).toBe(1)
    await expect(row(page, id)).toContainText(renamed)
    const undo = await page.request.post('/api/undo')
    expect(undo.ok()).toBeTruthy()
    expect(await titleOf(page, id)).toBe(long)
  } finally {
    await trash(page, [id])
  }
})

test('the Select button’s mode keeps the pick after a title save; a pasted line break becomes a space', async ({
  page,
}) => {
  const id = await daysTask(page, uniqueTitle('TE kept'))
  try {
    await page.goto('/')
    await expect(row(page, id)).toBeVisible()
    await card(page).locator('[data-queue-select-toggle]:visible').click()
    await row(page, id)
      .getByText(/^TE kept/)
      .click()
    const bar = queueBar(page)
    await bar.locator('[data-selection-title]').click()
    const stamp = uniqueTitle('TE two')
    await field(bar).fill(`${stamp}\nlines`)
    await page.keyboard.press('Enter')
    await expect.poll(() => titleOf(page, id)).toBe(`${stamp} lines`)
    await expect(bar.locator('[data-selection-title]')).toContainText(`${stamp} lines`)
    await expect(bar).toBeVisible()
  } finally {
    await trash(page, [id])
  }
})

test('the list’s bar: pressing Share or clicking away saves and keeps the selection; a press on Done saves before it completes', async ({
  page,
}) => {
  const id = await daysTask(page, uniqueTitle('TE list'))
  try {
    await withPreferences(page, { default_grouping: 'new' }, async () => {
      await page.goto('/')
      const bar = page.locator('[data-selection-sheet]:not([data-queue-selection-bar])')
      const pick = (title: RegExp) =>
        page
          .locator(`#task-row-${id}`)
          .getByText(title)
          .click({ modifiers: ['ControlOrMeta'] })
      await pick(/^TE list/)
      await bar.locator('[data-selection-title]').click()
      const first = uniqueTitle('TE list one')
      await field(bar).fill(first)
      // Share takes the focus: the title is saved first, and the selection stays.
      await page.evaluate(() =>
        Object.defineProperty(navigator, 'share', {
          configurable: true,
          value: () => Promise.resolve(),
        }),
      )
      await shareButton(bar).click()
      await expect.poll(() => titleOf(page, id)).toBe(first)
      await expect(bar).toBeVisible()
      await expect(bar.locator('[data-selection-title]')).toContainText(first)

      // A click away from the bar saves too, and the selection stays.
      await bar.locator('[data-selection-title]').click()
      const second = uniqueTitle('TE list two')
      await field(bar).fill(second)
      await page.locator('h1, h2').first().click()
      await expect.poll(() => titleOf(page, id)).toBe(second)
      await expect(bar.locator('[data-selection-title]')).toContainText(second)

      // Rename, then Done with the field still open: the press on Done saves
      // the title first (no blur needed), then completes the task.
      await bar.locator('[data-selection-title]').click()
      const third = uniqueTitle('TE list three')
      await field(bar).fill(third)
      await bar.getByRole('button', { name: 'Done' }).dispatchEvent('pointerdown')
      await expect(field(bar)).toHaveCount(0)
      await expect.poll(() => titleOf(page, id)).toBe(third)
      await bar.getByRole('button', { name: 'Done' }).click()
      await expect
        .poll(async () => (await (await page.request.get(`/api/tasks/${id}`)).json()).data.done)
        .toBe(true)
    })
  } finally {
    await trash(page, [id])
  }
})

test('Share: the task’s text to the share sheet, the selection kept; with no share sheet it is copied', async ({
  page,
  context,
  browserName,
}) => {
  const title = uniqueTitle('TE shared')
  const id = await daysTask(page, title, {
    notes: 'Ask which shelf it goes on.\n[relay fetch <abc123@example.test>]',
  })
  try {
    // The share sheet, stubbed: what it was handed.
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: unknown[] }
      w.__shared = []
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: (data: unknown) => {
          w.__shared.push(data)
          return Promise.resolve()
        },
      })
    })
    await page.goto('/')
    const bar = queueBar(page)
    await holdRow(page, row(page, id).getByText(/^TE shared/), () => expect(bar).toBeVisible())
    await expect(shareButton(bar)).toHaveAccessibleName('Share')
    await page.screenshot({ path: '.tmp/screens/share-bar-375.png', animations: 'disabled' })
    await shareButton(bar).click()
    const shared = await page.evaluate(
      () => (window as unknown as { __shared: { text: string }[] }).__shared,
    )
    expect(shared).toHaveLength(1)
    // Title, then the notes without their machine line (dates: share-task.test.ts).
    // Kind, number and title, then the notes quoted, without their machine line
    // (the format: share-task.test.ts).
    expect(shared[0].text).toBe(
      `${title} (Task #${id})\n> Ask which shelf it goes on.\n\nShared from OpenTask`,
    )
    expect(Object.keys(shared[0])).toEqual(['text'])
    // Nothing changed: the hold's selection is still up.
    await expect(bar).toBeVisible()

    // No share sheet (a desktop browser without one): the clipboard.
    if (browserName === 'chromium') {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.evaluate(() =>
        Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }),
      )
      await shareButton(bar).click()
      await expect(page.getByText('Copied', { exact: true })).toBeVisible()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shared[0].text)
    }
  } finally {
    await trash(page, [id])
  }
})

test('Share with three picked: one text, a block per task in the list’s order, a blank line between', async ({
  page,
}) => {
  const t1 = uniqueTitle('TE multi one')
  const t2 = uniqueTitle('TE multi two')
  const t3 = uniqueTitle('TE multi three')
  const madeAt = twoDaysAgo()
  const ids = [
    await daysTask(page, t1, {}, madeAt),
    await daysTask(
      page,
      t2,
      {
        notes: 'Bring the receipt.\n\nAsk about the warranty.\n[relay fetch <abc123@example.test>]',
      },
      madeAt,
    ),
    await daysTask(page, t3, {}, madeAt),
  ]
  try {
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: unknown[] }
      w.__shared = []
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: (data: unknown) => {
          w.__shared.push(data)
          return Promise.resolve()
        },
      })
    })
    await withPreferences(page, { default_grouping: 'new' }, async () => {
      await page.goto('/')
      const bar = page.locator('[data-selection-sheet]:not([data-queue-selection-bar])')
      // The list's order, as drawn (the three share a backdated time).
      const tops = await Promise.all(
        ids.map(async (id) => (await page.locator(`#task-row-${id}`).boundingBox())!.y),
      )
      const order = [0, 1, 2].sort((a, b) => tops[a] - tops[b])
      for (const i of order) {
        await page
          .locator(`#task-row-${ids[i]}`)
          .getByText(/^TE multi/)
          .click({ modifiers: ['ControlOrMeta'] })
      }
      await expect(bar).toContainText('3 selected')
      await expect(shareButton(bar)).toHaveAccessibleName('Share 3')
      await page.screenshot({
        path: '.tmp/screens/share-bar-3-selected.png',
        animations: 'disabled',
      })
      await shareButton(bar).click()
      const shared = await page.evaluate(
        () => (window as unknown as { __shared: { text: string }[] }).__shared,
      )
      expect(shared).toHaveLength(1)
      // Every note line quoted, ">" for the blank one; the machine line gone; "—" between items.
      const blocks = [
        `${t1} (Task #${ids[0]})`,
        `${t2} (Task #${ids[1]})\n> Bring the receipt.\n>\n> Ask about the warranty.`,
        `${t3} (Task #${ids[2]})`,
      ]
      expect(shared[0].text).toBe(
        order.map((i) => blocks[i]).join('\n\n\u2014\n\n') + '\n\nShared from OpenTask',
      )
      await expect(bar).toBeVisible()
    })
  } finally {
    await trash(page, ids)
  }
})

/**
 * The card (2026-12-04, `share-card.ts`): where the share sheet takes images,
 * the share carries one PNG of the items, 1080 px wide, and nothing else.
 * The PNGs are saved for a look (`.tmp/screens/share-card-*.png`).
 */
test('Share with images: the payload is the 1080 px PNG card alone', async ({ page }) => {
  const note = Array.from(
    { length: 11 },
    (_, i) => `Step ${i + 1}: the spare key is under the third flowerpot by the gate.`,
  ).join('\n')
  const one = uniqueTitle('TE card one')
  const madeAt = twoDaysAgo()
  const ids = [
    await daysTask(
      page,
      one,
      { notes: note, deadline_at: new Date(Date.now() + 4 * 864e5).toISOString() },
      madeAt,
    ),
    await daysTask(page, uniqueTitle('TE card two'), { notes: 'Bring the receipt.' }, madeAt),
    await daysTask(page, uniqueTitle('TE card three'), {}, madeAt),
  ]
  try {
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: { text: string; files?: File[] }[] }
      w.__shared = []
      Object.defineProperty(navigator, 'canShare', {
        configurable: true,
        value: (data: { files?: File[] }) =>
          (data.files ?? []).every((f) => f.type === 'image/png'),
      })
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: (data: { text: string; files?: File[] }) => {
          w.__shared.push(data)
          return Promise.resolve()
        },
      })
    })
    await withPreferences(page, { default_grouping: 'new' }, async () => {
      await page.goto('/')
      const bar = page.locator('[data-selection-sheet]:not([data-queue-selection-bar])')
      const pick = (id: number) =>
        page
          .locator(`#task-row-${id}`)
          .getByText(/^TE card/)
          .click({ modifiers: ['ControlOrMeta'] })
      /** The last share's PNGs: their sizes, saved to `.tmp/screens/<name>-<n>.png`. */
      const lastCard = async (name: string) => {
        const pngs = await page.evaluate(async () => {
          const w = window as unknown as { __shared: { text: string; files?: File[] }[] }
          const last = w.__shared.at(-1)!
          return Promise.all(
            (last.files ?? []).map(async (f) => {
              const bmp = await createImageBitmap(f)
              const bytes = new Uint8Array(await f.arrayBuffer())
              let bin = ''
              for (const b of bytes) bin += String.fromCharCode(b)
              return {
                name: f.name,
                type: f.type,
                w: bmp.width,
                h: bmp.height,
                b64: btoa(bin),
                text: last.text,
              }
            }),
          )
        })
        pngs.forEach((png, i) =>
          fs.writeFileSync(`.tmp/screens/${name}-${i + 1}.png`, Buffer.from(png.b64, 'base64')),
        )
        return pngs
      }
      fs.mkdirSync('.tmp/screens', { recursive: true })

      await pick(ids[0])
      await shareButton(bar).click()
      const single = await lastCard('share-card-1')
      expect(single).toHaveLength(1)
      expect(single[0]).toMatchObject({ name: 'OpenTask.png', type: 'image/png', w: 1080 })
      // The card alone: no text beside it ("image only for iMessage").
      expect(single[0].text).toBeUndefined()

      await pick(ids[1])
      await pick(ids[2])
      await expect(bar).toContainText('3 selected')
      await shareButton(bar).click()
      const three = await lastCard('share-card-3')
      expect(three).toHaveLength(1)
      expect(three[0].w).toBe(1080)
      expect(three[0].h).toBeLessThan(single[0].h + 2000)
    })
  } finally {
    await trash(page, ids)
  }
})

test('⋯ → Copy: the very text a Share sends, to the clipboard, for two picked', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'clipboard read needs Chromium')
  const a = uniqueTitle('TE copy one')
  const b = uniqueTitle('TE copy two')
  const madeAt = twoDaysAgo()
  const ids = [
    await daysTask(page, a, { notes: 'Left shelf.' }, madeAt),
    await daysTask(page, b, {}, madeAt),
  ]
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await withPreferences(page, { default_grouping: 'new' }, async () => {
      await page.goto('/')
      const bar = page.locator('[data-selection-sheet]:not([data-queue-selection-bar])')
      const tops = await Promise.all(
        ids.map(async (id) => (await page.locator(`#task-row-${id}`).boundingBox())!.y),
      )
      const order = [0, 1].sort((x, y) => tops[x] - tops[y])
      for (const i of order) {
        await page
          .locator(`#task-row-${ids[i]}`)
          .getByText(/^TE copy/)
          .click({ modifiers: ['ControlOrMeta'] })
      }
      await expect(bar).toContainText('2 selected')
      await bar.locator('[data-bar-more]').click()
      await page
        .getByRole('menuitem', { name: 'Copy' })
        .or(page.getByRole('button', { name: 'Copy' }))
        .first()
        .click()
      await expect(page.getByText('Copied', { exact: true })).toBeVisible()
      const blocks = [`${a} (Task #${ids[0]})\n> Left shelf.`, `${b} (Task #${ids[1]})`]
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        order.map((i) => blocks[i]).join('\n\n\u2014\n\n') + '\n\nShared from OpenTask',
      )
      await expect(bar).toBeVisible()
    })
  } finally {
    await trash(page, ids)
  }
})

test('desktop: right after a rename, with its toast up, Share can be pressed', async ({ page }) => {
  const id = await daysTask(page, uniqueTitle('TE toast'))
  try {
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: unknown[] }
      w.__shared = []
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: (data: unknown) => {
          w.__shared.push(data)
          return Promise.resolve()
        },
      })
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await withPreferences(page, { default_grouping: 'new' }, async () => {
      await page.goto('/')
      const bar = page.locator('[data-selection-sheet]:not([data-queue-selection-bar])')
      await page
        .locator(`#task-row-${id}`)
        .getByText(/^TE toast/)
        .click({ modifiers: ['ControlOrMeta'] })
      await bar.locator('[data-selection-title]').click()
      const renamed = uniqueTitle('TE toast renamed')
      await field(bar).fill(renamed)
      await page.keyboard.press('Enter')
      const toast = page.locator('[data-sonner-toast]').first()
      await expect(toast).toBeVisible()
      // The toast clears the bar (once it has slid into place)…
      await expect
        .poll(async () => {
          const barBox = (await bar.boundingBox())!
          const toastBox = (await toast.boundingBox())!
          return toastBox.y + toastBox.height - barBox.y
        })
        .toBeLessThanOrEqual(0)
      // …and Share, on the bar's top line, is pressed with the toast still up.
      await expect(toast).toBeVisible()
      await shareButton(bar).click()
      const shared = await page.evaluate(
        () => (window as unknown as { __shared: { text: string }[] }).__shared,
      )
      expect(shared.map((s) => s.text)).toEqual([
        `${renamed} (Task #${id})\n\nShared from OpenTask`,
      ])
    })
  } finally {
    await trash(page, [id])
  }
})

test('Share in the editors: a reminder’s link (title and notes only), a task’s ⋯, a quota’s button', async ({
  page,
}) => {
  const title = uniqueTitle('TE reminder')
  const res = await page.request.post('/api/tasks', {
    data: { title, is_reminder: true, notes: 'Bring the lantern.' },
  })
  const id = (await res.json()).data.id as number
  const quotaTitle = uniqueTitle('TE quota')
  const made = await page.request.post('/api/tasks', {
    data: { title: quotaTitle, is_tracked: true, progress_target: 2, rrule: 'FREQ=WEEKLY' },
  })
  const quotaId = (await made.json()).data.id as number
  const taskTitle = uniqueTitle('TE plain')
  const taskId = await daysTask(page, taskTitle)
  try {
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: unknown[] }
      w.__shared = []
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: (data: unknown) => {
          w.__shared.push(data)
          return Promise.resolve()
        },
      })
    })
    const shared = () =>
      page.evaluate(() =>
        (window as unknown as { __shared: { text: string }[] }).__shared.map((s) => s.text),
      )
    // A reminder's editor has no ⋯: Share is one of its links.
    await page.goto(`/tasks/${id}`)
    await page.locator('[data-share-item]').click()
    // A reminder: its period as the when line where the editor knows it.
    const [reminderText] = await shared()
    expect(reminderText).toMatch(
      new RegExp(
        `^${title} \\(Reminder #${id}\\)\\n(?:[^>\\n]+\\n)?> Bring the lantern\\.\\n\\nShared from OpenTask$`,
      ),
    )
    // A task's details: Share is in ⋯.
    await page.goto(`/tasks/${taskId}`)
    await page.getByRole('button', { name: 'More options' }).click()
    await page.locator('[data-share-item]').click()
    expect((await shared()).at(-1)).toBe(`${taskTitle} (Task #${taskId})\n\nShared from OpenTask`)
    // A quota's editor: a Share button; the count and period follow the title.
    await page.goto(`/quotas?quota=${quotaId}`)
    await page.getByRole('button', { name: /^TE quota .* Open its details\.$/ }).click()
    await page.locator('[data-share-item]').click()
    expect((await shared()).at(-1)).toBe(
      `${quotaTitle} (Quota #${quotaId}) [0 of 2 this week]\n\nShared from OpenTask`,
    )
  } finally {
    await trash(page, [id, taskId, quotaId])
  }
})
