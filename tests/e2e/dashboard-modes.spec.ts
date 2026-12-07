/**
 * The dashboard modes (`src/lib/modes/`, `src/components/modes/`): Today |
 * Scan | All, on with the lean row. CI builds the card default, so this file
 * turns the lean row on per device before each page load; every other spec
 * keeps the dashboard as it was.
 *
 * Covers: the switch (Today by default, remembered, `?mode=`), the project
 * chips above Filters narrowing every mode, Today's one section (over
 * target, later today and the deadline net, by time, with their tints) and
 * its compact On deck rows, Scan's sections ("Show 5 more" / "Show less",
 * sticky headings, counts only where a section claims), the sort pill
 * (re-orders, remembered, "Sort every section"), All (the list, no folds),
 * and the phone layout (the pill clear of the tab bar and the FABs).
 *
 * Each test's tasks are in a project of its own, picked with its chip, so
 * the shared E2E database's other tasks never land in the sections looked
 * at. The task-queue switch is on for the file (decks need it).
 */
import { DateTime } from 'luxon'
import {
  test,
  expect,
  backdateCreated,
  cmdClickRow,
  openTaskDay,
  serverDayStart,
  openModeMenu,
  pickAllOrder,
  pickMode,
  uniqueTitle,
  mostRecent,
  pinClocks,
  testNow,
} from './fixtures'
import type { Locator, Page } from '@playwright/test'

const HOUR = 60 * 60 * 1000
const TZ = process.env.E2E_TZ || 'America/Chicago'

test.describe.configure({ mode: 'serial' })

test.beforeEach(async ({ request, page }) => {
  const res = await request.post('/api/test/task-queue', { data: { enabled: true } })
  expect(res.ok()).toBeTruthy()
  // Lean rows (and with them the modes) on this device; a fresh mode and sort.
  await page.addInitScript(() => {
    window.localStorage.setItem('opentask_task_rows', 'lean')
  })
})
test.afterAll(async ({ request }) => {
  await request.post('/api/test/task-queue', { data: { enabled: false } })
})

const projects = new Map<string, { id: number; name: string }>()
async function projectFor(page: Page): Promise<{ id: number; name: string }> {
  const key = test.info().testId
  const known = projects.get(key)
  if (known) return known
  const name = uniqueTitle('MD')
  const res = await page.request.post('/api/projects', { data: { name } })
  expect(res.ok()).toBeTruthy()
  const project = { id: (await res.json()).data.id as number, name }
  projects.set(key, project)
  return project
}

async function create(page: Page, data: Record<string, unknown>): Promise<number> {
  const res = await page.request.post('/api/tasks', {
    data: { project_id: (await projectFor(page)).id, enrich: false, ...data },
  })
  expect(res.ok(), `create ${JSON.stringify(data)}`).toBeTruthy()
  return (await res.json()).data.id as number
}

async function cleanUp(page: Page, ids: number[]) {
  if (ids.length) await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
  const project = projects.get(test.info().testId)
  if (project) {
    await page.request.delete(`/api/projects/${project.id}`)
    projects.delete(test.info().testId)
  }
}

/** The dashboard in `mode`, narrowed to the test's project by its chip. */
async function open(page: Page, mode: 'today' | 'pick-mode' | 'all') {
  await page.goto(`/?mode=${mode}`)
  const { id } = await projectFor(page)
  const chip = page.locator(`[data-project-row] [data-project-chip="${id}"]`)
  await expect(chip).toBeVisible()
  await chip.click()
  await expect(page.locator('[data-lean-row]').first()).toBeVisible()
}

const section = (page: Page, id: string): Locator =>
  page.locator(`section[data-mode-section="${id}"]`)
const rowIn = (scope: Locator, id: number): Locator => scope.locator(`[data-lean-row="${id}"]`)
const idsIn = (scope: Locator) =>
  scope
    .locator('[data-lean-row]')
    .evaluateAll((rows) => rows.map((r) => Number(r.getAttribute('data-lean-row'))))

/** A moment later today, before the OpenTask day ends, whatever the hour. */
async function laterToday(page: Page): Promise<Date> {
  const dayEnd = DateTime.fromISO(`${await openTaskDay(page, 1)}T${await serverDayStart(page)}`, {
    zone: TZ,
  })
  return new Date(Math.min(testNow().getTime() + 40 * 60 * 1000, dayEnd.toMillis() - 2 * 60 * 1000))
}

test.describe('Dashboard modes · where the sections sit', () => {
  // Trent, 2026-10-29: on a phone "Reminders, task queue, minimized Quotas,
  // then the task list" — main's order; the sections are the task list.
  test('phone: the side column (Reminders, task queue, Quotas) first, then the sections', async ({
    authenticatedPage: page,
  }) => {
    // A Days row, so the task queue's card has a segment to show (an empty
    // segment is hidden since 2026-10-30, and with none the card is too).
    const ids = [await create(page, { title: uniqueTitle('MD side'), horizon: 'days' })]
    backdateCreated(ids, { inSegments: true })
    try {
      await page.setViewportSize({ width: 375, height: 812 })
      await page.goto('/?mode=today')
      // The side column: Reminders and Quotas when there are any today (this
      // user has neither), and the task queue's Tasks card.
      const side = page.locator('[data-dashboard-side]')
      const section = page.locator('section[data-mode-section]').first()
      await expect(side.getByRole('region', { name: 'Tasks' })).toBeVisible()
      await expect(section).toBeVisible()
      const box = async (l: typeof section) => (await l.boundingBox())!
      expect((await box(side)).y + (await box(side)).height).toBeLessThanOrEqual(
        (await box(section)).y,
      )
    } finally {
      await cleanUp(page, ids)
    }
  })
})

test.describe('Dashboard modes · the switch', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('Today by default; Scan and All; remembered on the device; ?mode= opens one', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/')
    // The view pill (P1): it names the view; its menu lists the three.
    const pill = page.locator('[data-mode-pill]')
    await expect(pill).toHaveAttribute('data-mode-pill', 'today')
    await expect(pill).toHaveText(/^Today/)
    let menu = await openModeMenu(page)
    await expect(menu.locator('[data-mode]')).toHaveText([/^Today/, /^Scan/, /^All/])
    await expect(menu.locator('[data-mode="today"]')).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    // No Now / Newest toggle at the top in the modes (All's order is the pill's).
    await expect(page.getByRole('group', { name: 'View mode' })).toHaveCount(0)

    await pickMode(page, 'pick-mode')
    await expect(pill).toHaveText(/Scan\s*·\s*Newest/)
    await page.reload()
    await expect(page.locator('[data-mode-pill="pick-mode"]')).toBeVisible()

    // All: the list as it was — its order on the pill, no sort, no sections.
    await pickMode(page, 'all')
    await expect(pill).toHaveText(/All\s*·\s*Now/)
    menu = await openModeMenu(page)
    await expect(menu.locator('[data-all-order="project"]')).toHaveAttribute('aria-checked', 'true')
    await expect(menu.locator('[data-sort-option]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('section[data-mode-section]')).toHaveCount(0)

    await page.goto('/?mode=today')
    await expect(page.locator('[data-mode-pill="today"]')).toBeVisible()
  })
})

test.describe('Dashboard modes · Today', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('one section by time: over target, later today, the deadline net — with their tints; decks in compact rows', async ({
    authenticatedPage: page,
  }) => {
    // Both clocks on mid-day (E2E-8b): "later today" is 40 minutes out but
    // before the day's end, and in the last minutes before the 3 AM day start
    // there was no "later" left (failed on CI at 02:58).
    await pinClocks(page, mostRecent(13, 0))
    const now = testNow().getTime()
    const deadlineTomorrow = DateTime.fromISO(`${await openTaskDay(page, 1)}T17:00`, { zone: TZ })
    const ids = {
      net: await create(page, {
        title: uniqueTitle('MD net'),
        deadline_at: deadlineTomorrow.toUTC().toISO(),
      }),
      soon: await create(page, {
        title: uniqueTitle('MD soon'),
        due_at: (await laterToday(page)).toISOString(),
      }),
      over: await create(page, {
        title: uniqueTitle('MD over'),
        due_at: new Date(now - 2 * HOUR).toISOString(),
      }),
      future: await create(page, {
        title: uniqueTitle('MD next week'),
        due_at: new Date(now + 7 * 24 * HOUR).toISOString(),
      }),
      deck: await create(page, {
        title: uniqueTitle('MD deck'),
        priority: 3,
        horizon: 'months',
        labels: ['ai-failed'],
        deadline_at: DateTime.fromISO(`${await openTaskDay(page, 3)}T17:00`, { zone: TZ })
          .toUTC()
          .toISO(),
      }),
    }
    try {
      const deck = await page.request.patch(`/api/tasks/${ids.deck}`, {
        data: { on_deck_day: await openTaskDay(page) },
      })
      expect(deck.ok(), await deck.text()).toBeTruthy()
      await open(page, 'today')

      // ONE section, by time — the target, else the deadline: past first.
      const today = section(page, 'today')
      await expect(today.locator('[data-section-heading]')).toContainText('Today')
      expect(await idsIn(today)).toEqual([ids.over, ids.soon, ids.net])
      await expect(today.locator('[data-section-count]')).toHaveText('3')
      // Next week's target isn't today's.
      await expect(page.locator(`[data-lean-row="${ids.future}"]`)).toHaveCount(0)
      // The tints: over target blue, later today the faint blue.
      await expect(rowIn(today, ids.over)).toHaveAttribute('data-row-state', 'over')
      await expect(rowIn(today, ids.soon)).toHaveAttribute('data-row-state', 'soon')

      // On deck: the compact row.
      const decks = section(page, 'on-deck')
      const d = rowIn(decks, ids.deck)
      await expect(d).toHaveAttribute('data-compact-row', '')
      // The done square shows the horizon it set (a deadline task too,
      // Trent 2026-10-29); the lit deck icon.
      await expect(d.locator('[data-lean-done]')).toHaveAttribute('data-horizon-square', 'months')
      await expect(d.locator('[data-on-deck-active]')).toBeVisible()
      // "!", the deadline's DAY (no time), the grey project name.
      await expect(d.locator('[data-priority-tab]')).toHaveText('!')
      await expect(d.locator('[data-compact-deadline]')).toHaveText(/^[A-Z][a-z]+( night)?$/)
      await expect(d.locator('[data-compact-project]')).toHaveText((await projectFor(page)).name)
      // Never on a compact row: labels, the created date, the meta line.
      await expect(d.locator('[data-label-badges]')).toHaveCount(0)
      await expect(d.locator('[data-created]')).toHaveCount(0)
      await expect(d.locator('[data-lean-meta]')).toHaveCount(0)
      // One line.
      const box = (await d.locator('[data-lean-title]').boundingBox())!
      expect(box.height).toBeLessThan(30)

      // A double-click opens the details, as on every row.
      await d.locator('[data-lean-title]').dblclick()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
    } finally {
      await cleanUp(page, Object.values(ids))
    }
  })
})

test.describe('Dashboard modes · Scan', () => {
  test.use({ viewport: { width: 1280, height: 600 } })

  test('sections in order; "Show 5 more" / "Show less"; sticky headings; counts only where a section claims', async ({
    authenticatedPage: page,
  }) => {
    const ids: number[] = []
    try {
      for (let i = 0; i < 7; i++) {
        ids.push(await create(page, { title: uniqueTitle(`MD weeks ${i}`), horizon: 'weeks' }))
      }
      const soon = await create(page, {
        title: uniqueTitle('MD coming'),
        deadline_at: new Date(Date.now() + 30 * HOUR).toISOString(),
      })
      ids.push(soon)
      await open(page, 'pick-mode')

      const order = await page
        .locator('section[data-mode-section]')
        .evaluateAll((s) => s.map((e) => e.getAttribute('data-mode-section')))
      expect(order).toEqual(['newest', 'coming-up', 'horizon-weeks'])
      // Counts: Coming up claims its rows; Newest and the horizon lists don't.
      await expect(section(page, 'coming-up').locator('[data-section-count]')).toHaveText('1')
      await expect(section(page, 'newest').locator('[data-section-count]')).toHaveCount(0)
      await expect(section(page, 'horizon-weeks').locator('[data-section-count]')).toHaveCount(0)

      // Five, then "Show 2 more", then "Show less".
      const weeks = section(page, 'horizon-weeks')
      await expect(weeks.locator('[data-lean-row]')).toHaveCount(5)
      await weeks.getByRole('button', { name: 'Show 2 more' }).click()
      await expect(weeks.locator('[data-lean-row]')).toHaveCount(7)
      await weeks.getByRole('button', { name: 'Show less' }).click()
      await expect(weeks.locator('[data-lean-row]')).toHaveCount(5)

      // Sticky: scrolled past its top, the heading stays under the top bar.
      const heading = section(page, 'newest').locator('[data-section-heading]')
      await expect(heading).toHaveCSS('position', 'sticky')
      // The section's third row at the top of the window: its heading and
      // first rows are above it, its last rows still below.
      const third = section(page, 'newest').locator('[data-lean-row]').nth(2)
      await third.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      const sectionTop = (await section(page, 'newest').boundingBox())!.y
      const headingTop = (await heading.boundingBox())!.y
      expect(sectionTop).toBeLessThan(0)
      expect(headingTop).toBeGreaterThan(50)
      expect(headingTop).toBeLessThan(75)
    } finally {
      await cleanUp(page, ids)
    }
  })
})

test.describe('Dashboard modes · the sort pill', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('re-orders the category sections, not Newest; remembered; "Sort every section" does Newest too', async ({
    authenticatedPage: page,
  }) => {
    const low = await create(page, { title: uniqueTitle('MD low'), horizon: 'weeks', priority: 1 })
    const high = await create(page, {
      title: uniqueTitle('MD high'),
      horizon: 'weeks',
      priority: 4,
    })
    try {
      await open(page, 'pick-mode')
      // The view pill (P1, 2026-10-30): Scan's sort is on it, its menu sets it.
      const pill = page.locator('[data-mode-pill]')
      await expect(pill).toHaveText(/Scan\s*·\s*Newest/)
      // Newest first by default (high was made last).
      expect(await idsIn(section(page, 'horizon-weeks'))).toEqual([high, low])

      await (await openModeMenu(page)).locator('[data-sort-option="oldest"]').click()
      await expect(pill).toHaveText(/Scan\s*·\s*Oldest/)
      expect(await idsIn(section(page, 'horizon-weeks'))).toEqual([low, high])
      // Newest keeps its own order.
      expect(await idsIn(section(page, 'newest'))).toEqual([high, low])

      await page.reload()
      await page
        .locator(`[data-project-row] [data-project-chip="${(await projectFor(page)).id}"]`)
        .click()
      await expect(page.locator('[data-mode-pill]')).toHaveText(/Scan\s*·\s*Oldest/)
      expect(await idsIn(section(page, 'horizon-weeks'))).toEqual([low, high])

      await (await openModeMenu(page)).locator('[data-sort-everywhere]').click()
      await expect.poll(() => idsIn(section(page, 'newest'))).toEqual([low, high])
    } finally {
      await cleanUp(page, [low, high])
    }
  })
})

test.describe('Dashboard modes · project chips and All', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('the chips sit above Filters and narrow every mode; All lists every row, never folded or capped', async ({
    authenticatedPage: page,
  }) => {
    const mine = await create(page, {
      title: uniqueTitle('MD mine'),
      due_at: new Date(Date.now() - HOUR).toISOString(),
    })
    // More than a project group's preview (6 by default) holds.
    const more: number[] = []
    for (let i = 0; i < 9; i++)
      more.push(await create(page, { title: uniqueTitle(`MD many ${i}`) }))
    try {
      await page.goto('/?mode=today')
      // Above the Filters row, shown without opening it.
      const chips = page.locator('[data-project-row]')
      await expect(chips).toBeVisible()
      const filters = page.getByRole('button', { name: /Filters/ }).first()
      expect((await chips.boundingBox())!.y).toBeLessThan((await filters.boundingBox())!.y)
      // Narrowed to the project, Today shows its row only.
      await chips.locator(`[data-project-chip="${(await projectFor(page)).id}"]`).click()
      await expect(page.locator('[data-lean-row]')).toHaveCount(1)
      await expect(page.locator(`[data-lean-row="${mine}"]`)).toBeVisible()

      // All: every task — no Now folds, no On deck section, no group capped
      // ("Show all N"), in both of its views.
      await pickMode(page, 'all')
      // The view is a SERVER preference (`default_grouping`): end on Now,
      // and put it back below whatever happens, for the specs after this one.
      for (const view of ['new', 'project'] as const) {
        await pickAllOrder(page, view)
        await expect(page.locator('[data-lean-row]')).toHaveCount(10)
        await expect(page.locator(`[data-lean-row="${mine}"]`)).toBeVisible()
        await expect(page.getByRole('button', { name: /^Show all \d+/ })).toHaveCount(0)
        await expect(page.locator('[data-now-fold]')).toHaveCount(0)
        await expect(page.locator('[data-deck-section]')).toHaveCount(0)
      }
    } finally {
      await page.request.patch('/api/user/preferences', { data: { default_grouping: 'project' } })
      await cleanUp(page, [mine, ...more])
    }
  })
})

for (const width of [375, 402]) {
  test.describe(`Dashboard modes · phone ${width}`, () => {
    test.use({ viewport: { width, height: 812 }, hasTouch: true, isMobile: true })

    test('the view pill (P1) and its menu fit, clear of the tab bar and the FABs, at 100% and 119% text', async ({
      authenticatedPage: page,
    }) => {
      const id = await create(page, { title: uniqueTitle('MD phone'), horizon: 'weeks' })
      try {
        await open(page, 'pick-mode')
        for (const root of ['16px', '19.04px']) {
          await page.evaluate((size) => (document.documentElement.style.fontSize = size), root)
          const dock = (await page.locator('[data-mode-dock]').boundingBox())!
          expect(dock.x, root).toBeGreaterThanOrEqual(0)
          expect(dock.x + dock.width, root).toBeLessThanOrEqual(width)
          await expect(page.locator('[data-mode-dock] [data-mode-pill]')).toBeVisible()
          const tabs = (await page.locator('nav.fixed').boundingBox())!
          expect(dock.y + dock.height, root).toBeLessThanOrEqual(tabs.y)
          const fabs = (await page.locator('[data-fab-stack]').boundingBox())!
          const overlaps =
            dock.x < fabs.x + fabs.width &&
            dock.x + dock.width > fabs.x &&
            dock.y < fabs.y + fabs.height &&
            dock.y + dock.height > fabs.y
          expect(overlaps, `${root}: the dock and the FAB column`).toBe(false)
        }
        // The menu keeps the 16px gutter from both edges (2026-10-30).
        const menu = await openModeMenu(page)
        await expect(menu).toBeVisible()
        const m = (await menu.boundingBox())!
        expect(m.x).toBeGreaterThanOrEqual(16)
        expect(m.x + m.width).toBeLessThanOrEqual(width - 16)
        await page.keyboard.press('Escape')
        // The page never scrolls sideways.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        )
      } finally {
        await cleanUp(page, [id])
      }
    })
  })
}

test.describe('Today · Late, then Today', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  // Trent, 2026-10-29 (O3): a passed DEADLINE is Late, above Today, under its
  // own heading; over target alone stays in Today.
  test('a passed deadline is Late, above Today; over target alone is Today', async ({
    authenticatedPage: page,
  }) => {
    const now = Date.now()
    const ids = {
      late: await create(page, {
        title: uniqueTitle('MD late'),
        deadline_at: new Date(now - 3 * HOUR).toISOString(),
      }),
      over: await create(page, {
        title: uniqueTitle('MD over'),
        due_at: new Date(now - 2 * HOUR).toISOString(),
      }),
    }
    try {
      await open(page, 'today')
      const late = section(page, 'late')
      await expect(late.locator('[data-section-heading]')).toContainText('Late')
      expect(await idsIn(late)).toEqual([ids.late])
      expect(await idsIn(section(page, 'today'))).toEqual([ids.over])
      // Late sits above Today.
      const order = await page
        .locator('section[data-mode-section]')
        .evaluateAll((s) => s.map((e) => e.getAttribute('data-mode-section')))
      expect(order.indexOf('late')).toBeLessThan(order.indexOf('today'))
    } finally {
      await cleanUp(page, Object.values(ids))
    }
  })
})

test.describe('Scan · plain squares, the horizon dot', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  // Trent, 2026-10-29: "fully consistent checkboxes everywhere" — the square
  // is plain in the Horizon sections too; the horizon is the meta line's dot,
  // unset drawn as the Days dot (unset reads as Days since 2026-11-17).
  test('every square in Scan is plain, the Horizon sections included; each one-off wears its dot', async ({
    authenticatedPage: page,
  }) => {
    const made = {
      weeks: await create(page, { title: uniqueTitle('MD hz weeks'), horizon: 'weeks' }),
      months: await create(page, { title: uniqueTitle('MD hz months'), horizon: 'months' }),
      unset: await create(page, { title: uniqueTitle('MD hz unset') }),
    }
    try {
      await open(page, 'pick-mode')
      for (const [id, task] of [
        ['horizon-weeks', made.weeks],
        ['horizon-months', made.months],
        ['horizon-unset', made.unset],
        ['newest', made.months],
      ] as const) {
        const r = rowIn(section(page, id), task)
        await expect(r.locator('[data-lean-done] [data-horizon-border]')).toHaveCount(0)
        await expect(r.locator('[data-lean-meta] [data-horizon-dot]')).toHaveCount(1)
        // Scan's age step (GS2, 2026-10-29): made today, so the Today step,
        // the page itself — on the row's swipe foreground.
        await expect(r.locator('xpath=..')).toHaveAttribute('data-age-step', 'today')
      }
      const r = (id: string, task: number) =>
        rowIn(section(page, id), task).locator('[data-lean-meta] [data-horizon-dot] circle')
      // The Days dot's radius (4), a size up from Weeks' (3).
      expect(await r('horizon-weeks', made.weeks).getAttribute('r')).toBe('3')
      expect(await r('horizon-unset', made.unset).getAttribute('r')).toBe('4')
      expect(await r('horizon-unset', made.unset).getAttribute('fill')).toBe('currentColor')
    } finally {
      await cleanUp(page, Object.values(made))
    }
  })
})

/**
 * NOT YET (Trent, 2026-11-10, "number 3: 60%. and on deck stays full
 * strength"): Today's rows with a target later today draw at 60%; over
 * target, Late, the deadline net and On deck stay full; a row brightens when its target passes, with no
 * reload; select mode shows every row full.
 */
/**
 * PRIORITY LEADS (Trent, 2026-11-11): every Today section by priority —
 * Urgent, High, Medium, unset, Low (unset just below Medium) — On deck under
 * the default pill too; Medium says "Med" on the meta line, as Low says "Low",
 * in the same grey; unset says nothing.
 */
test.describe('Today · by priority, and the Med word', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('over target and On deck by priority, unset above Low; Med and Low words alike', async ({
    authenticatedPage: page,
  }) => {
    const now = Date.now()
    // Made Low first, with the earliest target and the oldest creation: the
    // time order and the Newest pill would both put them the other way.
    const order = [1, 0, 2, 3, 4]
    const over: Record<number, number> = {}
    for (const [i, priority] of order.entries())
      over[priority] = await create(page, {
        title: uniqueTitle(`PR over p${priority}`),
        priority,
        due_at: new Date(now - (10 - i) * HOUR).toISOString(),
      })
    const deck: Record<number, number> = {}
    for (const priority of [2, 0, 1])
      deck[priority] = await create(page, {
        title: uniqueTitle(`PR deck p${priority}`),
        priority,
        horizon: 'days',
      })
    const all = [...Object.values(over), ...Object.values(deck)]
    try {
      const day = await openTaskDay(page)
      for (const id of Object.values(deck)) {
        const res = await page.request.patch(`/api/tasks/${id}`, { data: { on_deck_day: day } })
        expect(res.ok(), await res.text()).toBeTruthy()
      }
      await open(page, 'today')
      const today = section(page, 'today')
      await expect(rowIn(today, over[4])).toBeVisible()
      expect(await idsIn(today)).toEqual([4, 3, 2, 0, 1].map((p) => over[p]))
      const onDeck = section(page, 'on-deck')
      await expect(rowIn(onDeck, deck[2])).toBeVisible()
      expect(await idsIn(onDeck)).toEqual([2, 0, 1].map((p) => deck[p]))
      // The compact row says Med / Low before the project, one grey run
      // ("Med · Project"); unset says nothing.
      const projectName = (await projectFor(page)).name
      const words = (p: number) =>
        rowIn(onDeck, deck[p]).locator('[data-compact-project]').locator('..')
      await expect(words(2)).toHaveText(`Med·${projectName}`)
      await expect(words(1)).toHaveText(`Low·${projectName}`)
      await expect(words(0)).toHaveText(projectName)
      await expect(rowIn(onDeck, deck[0]).locator('[data-compact-priority]')).toHaveCount(0)

      // The words: Med on Medium, Low on Low, nothing on unset — one grey.
      const med = rowIn(today, over[2]).locator('[data-lean-med]')
      const low = rowIn(today, over[1]).locator('[data-lean-low]')
      await expect(med).toHaveText('Med')
      await expect(low).toHaveText('Low')
      await expect(rowIn(today, over[0]).locator('[data-lean-med], [data-lean-low]')).toHaveCount(0)
      await expect(rowIn(today, over[3]).locator('[data-lean-med]')).toHaveCount(0)
      const look = (l: Locator) =>
        l.evaluate((el) => {
          const c = getComputedStyle(el)
          return [c.color, c.fontWeight, c.fontSize]
        })
      expect(await look(med)).toEqual(await look(low))
      // Low's title is no lighter than unset's (no weight or opacity change).
      const title = (id: number) =>
        rowIn(today, id)
          .locator('[data-lean-title]')
          .evaluate((el) => {
            const c = getComputedStyle(el)
            return [c.color, c.fontWeight, c.opacity]
          })
      expect(await title(over[1])).toEqual(await title(over[0]))
    } finally {
      await cleanUp(page, all)
    }
  })
})

test.describe('Today · not-yet rows dim', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('later today at 60%; over target, Late, the deadline net and On deck full; brightens when its target passes', async ({
    authenticatedPage: page,
  }) => {
    // Both clocks on mid-day (E2E-8b): "later today" is 40 minutes out but
    // before the day's end, and in the last minutes before the 3 AM day start
    // there was no "later" left (failed on CI at 02:58).
    // The browser's clock is this test's own (it installs it at `now` below).
    await pinClocks(page, mostRecent(13, 0), { browser: 'none' })
    const now = testNow().getTime()
    const soonAt = await laterToday(page)
    const ids = {
      soon: await create(page, { title: uniqueTitle('NY soon'), due_at: soonAt.toISOString() }),
      net: await create(page, {
        title: uniqueTitle('NY net'),
        deadline_at: DateTime.fromISO(`${await openTaskDay(page, 1)}T17:00`, { zone: TZ })
          .toUTC()
          .toISO(),
      }),
      over: await create(page, {
        title: uniqueTitle('NY over'),
        due_at: new Date(now - 2 * HOUR).toISOString(),
      }),
      late: await create(page, {
        title: uniqueTitle('NY late'),
        deadline_at: new Date(now - HOUR).toISOString(),
      }),
      deck: await create(page, { title: uniqueTitle('NY deck'), horizon: 'days' }),
    }
    try {
      const deck = await page.request.patch(`/api/tasks/${ids.deck}`, {
        data: { on_deck_day: await openTaskDay(page) },
      })
      expect(deck.ok(), await deck.text()).toBeTruthy()
      // The browser's clock, so the target can be made to pass.
      await page.clock.install({ time: new Date(now) })
      await open(page, 'today')

      const today = section(page, 'today')
      await expect(rowIn(today, ids.soon)).toHaveCSS('opacity', '0.6')
      await expect(rowIn(today, ids.soon)).toHaveAttribute('data-not-yet', '')
      // The deadline net: no target to wait for — full.
      await expect(rowIn(today, ids.net)).toHaveCSS('opacity', '1')
      await expect(rowIn(today, ids.net)).not.toHaveAttribute('data-not-yet')
      await expect(rowIn(today, ids.over)).toHaveCSS('opacity', '1')
      await expect(rowIn(today, ids.over)).not.toHaveAttribute('data-not-yet')
      await expect(rowIn(section(page, 'late'), ids.late)).toHaveCSS('opacity', '1')
      await expect(page.locator(`[data-lean-row="${ids.deck}"]`)).toHaveCSS('opacity', '1')

      // Select mode: every row at full strength.
      await cmdClickRow(rowIn(today, ids.over))
      await expect(page.locator('[data-selection-sheet]')).toBeVisible()
      await expect(rowIn(today, ids.soon)).toHaveCSS('opacity', '1')
      await page.keyboard.press('Escape')
      await expect(page.locator('[data-selection-sheet]')).toHaveCount(0)
      await page.mouse.move(0, 0)
      await expect(rowIn(today, ids.soon)).toHaveCSS('opacity', '0.6')

      // Its target passes: it brightens in place (over target, blue).
      await page.clock.fastForward(soonAt.getTime() - now + 60_000)
      await expect(rowIn(today, ids.soon)).toHaveAttribute('data-row-state', 'over')
      await expect(rowIn(today, ids.soon)).toHaveCSS('opacity', '1')
    } finally {
      await cleanUp(page, Object.values(ids))
    }
  })
})

/**
 * A SEARCH IGNORES THE MODE (Trent, 2026-11-10: Today said "1 result" and
 * showed nothing — the hit wasn't one of Today's): with text in the box the
 * list is every hit, the count is the rows shown, the pill is away; clearing
 * the search draws the mode again.
 */
test.describe('Today · a search looks at everything', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('a hit outside Today is listed and counted; clearing returns to Today', async ({
    authenticatedPage: page,
  }) => {
    const word = `zqneedle${Date.now()}`
    const ids = {
      today: await create(page, {
        title: `${word} over target`,
        due_at: new Date(Date.now() - 2 * HOUR).toISOString(),
      }),
      elsewhere: await create(page, { title: `${word} undated`, horizon: 'weeks' }),
    }
    try {
      await open(page, 'today')
      await expect(rowIn(section(page, 'today'), ids.today)).toBeVisible()
      await expect(page.locator(`[data-lean-row="${ids.elsewhere}"]`)).toHaveCount(0)
      await expect(page.locator('[data-mode-dock]')).toBeVisible()

      const search = page.getByRole('textbox', { name: 'Search tasks' })
      await search.fill(word)
      await expect(page.getByText(`2 results for “${word}”`)).toBeVisible()
      await expect(page.locator(`[data-lean-row="${ids.today}"]`)).toBeVisible()
      await expect(page.locator(`[data-lean-row="${ids.elsewhere}"]`)).toBeVisible()
      // No sections while searching, and no pill naming a view that isn't shown.
      await expect(page.locator('section[data-mode-section]')).toHaveCount(0)
      await expect(page.locator('[data-mode-dock]')).toHaveCount(0)

      await page.getByRole('button', { name: /clear search/i }).click()
      await expect(rowIn(section(page, 'today'), ids.today)).toBeVisible()
      await expect(page.locator(`[data-lean-row="${ids.elsewhere}"]`)).toHaveCount(0)
      await expect(page.locator('[data-mode-dock]')).toBeVisible()
    } finally {
      await cleanUp(page, Object.values(ids))
    }
  })
})
