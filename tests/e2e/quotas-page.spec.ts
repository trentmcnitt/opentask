/**
 * The Quotas page (REDESIGN-V03 §5): its chips, the ?quota= deep link, labels
 * and search. One file with the Track panel and a chip's reminder periods,
 * track.spec.ts, until 2026-12-07.
 */
import { test, expect } from './fixtures'
import { cleanUpLater, cleanUpMadeTasks, createTask, holdChipOpen } from './quota-helpers'
import type { Page } from '@playwright/test'

test.afterEach(async ({ authenticatedPage: page }) => {
  await cleanUpMadeTasks(page)
})

/**
 * The Quotas page (§5) — where quotas are made, looked into and retired, as
 * opposed to the dashboard's Track panel, which is where they are tapped. The
 * page IS that panel (`QuotasSummary`), with no second view since 2026-10-16
 * (Trent: "that Details view is pointless… We're going to get rid of that
 * special view").
 */
test.describe('Quotas page', () => {
  test('is the Quotas panel alone, whose chips count and subtract as on the dashboard', async ({
    authenticatedPage: page,
  }) => {
    const id = await createTask(page, {
      title: `Probe summary chip ${Date.now()}`,
      progress_target: 3,
      rrule: 'FREQ=WEEKLY',
    })
    await page.goto('/quotas')
    const summary = page.locator('[data-quotas-summary]')
    await expect(summary).toBeVisible()
    await expect(summary.getByRole('button', { name: 'New quota' })).toBeVisible()
    // No Summary/Details switch any more, and no second view behind it. (The
    // selection bar's Details only exists while chips are selected.)
    await expect(page.getByRole('group', { name: 'Quotas view' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Details', exact: true })).toHaveCount(0)

    // The dashboard's panel itself, not a copy — one "Quotas" region, and
    // none of what only the dashboard needs (the phone's section fold, the
    // redundant heading). No chips/rows switch: chips are the only layout.
    const panel = page.getByRole('region', { name: 'Quotas' })
    await expect(panel).toHaveCount(1)
    await expect(panel.getByRole('button', { name: /^Show as (rows|chips)$/ })).toHaveCount(0)
    await expect(panel.locator('[data-track-section-toggle]')).toHaveCount(0)
    await expect(panel.locator('[data-track-heading]')).toHaveCount(0)

    // Tap +1, right-click −1, hold-then-Details for the bubble — nothing
    // logged by the hold.
    const chip = panel.locator(`[data-track-chip="${id}"]`)
    const count = chip.locator('[data-track-count]')
    await expect(count).toHaveAttribute('data-count', '0/3')
    await chip.click()
    await expect(count).toHaveAttribute('data-count', '1/3')
    await chip.click({ button: 'right' })
    await expect(count).toHaveAttribute('data-count', '0/3')
    const pop = await holdChipOpen(page, chip)
    await expect(pop).toContainText('Periods met')
    await page.keyboard.press('Escape')
    await expect(pop).toHaveCount(0)
    await expect(count).toHaveAttribute('data-count', '0/3')
  })

  /**
   * What the Details list was for, now behind a chip: "met N×" is the
   * bubble's record (met, missed, streak, since), the editor is its Open, and
   * retiring one is its trash can.
   */
  test('a quota made here lands as a chip, with its record, editor and trash in its bubble', async ({
    authenticatedPage: page,
  }) => {
    // One quota already there, so the page is the panel, not the empty state.
    await createTask(page, {
      title: `Probe summary anchor ${Date.now()}`,
      progress_target: 2,
      rrule: 'FREQ=WEEKLY',
    })
    await page.goto('/quotas')
    const summary = page.locator('[data-quotas-summary]')
    await summary.getByRole('button', { name: 'New quota' }).click()
    // A modal, not an inline form.
    const form = page.getByRole('dialog')
    await expect(form).toBeVisible()
    await form.getByRole('textbox').first().fill(`Probe summary new ${Date.now()}`)
    const created = page.waitForResponse(
      (r) => r.url().endsWith('/api/tasks') && r.request().method() === 'POST',
    )
    await form.getByRole('button', { name: 'Create' }).click()
    // Made through the UI, so `createTask` never saw it — register it by hand
    // or the afterEach has nothing to clean up.
    const newId = (await (await created).json()).data.id as number
    cleanUpLater(newId)
    const chip = page.locator(`[data-track-chip="${newId}"]`)
    await expect(chip).toBeVisible()

    // A brand new quota has never been met, and says so; it has no record to
    // miss either. The record is fetched as the bubble opens.
    let pop = await holdChipOpen(page, chip)
    const record = pop.locator('[data-quota-record]')
    await expect(record).toHaveAttribute('data-quota-record', 'ready')
    await expect(record.locator('[data-quota-met]')).toHaveText('Never yet')
    await expect(record.locator('[data-quota-missed]')).toHaveText('Never')
    await expect(record.locator('[data-quota-streak]')).toHaveText('None yet')
    await expect(record).toContainText('Tracking since')

    // Open is the editor, as a MODAL over the page.
    await pop.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page).toHaveURL(/\/quotas$/)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // And the bubble's trash can retires it.
    pop = await holdChipOpen(page, chip)
    await pop.getByRole('button', { name: /to Trash/ }).click()
    await expect(chip).toHaveCount(0)
  })

  /**
   * The streak counts the period in progress once it is met — a run kept
   * alive right now should not read one short until the period closes.
   */
  test('a met quota’s bubble counts this period into its streak', async ({
    authenticatedPage: page,
  }) => {
    const id = await createTask(page, {
      title: `Probe streak ${Date.now()}`,
      progress_target: 2,
      rrule: 'FREQ=WEEKLY',
    })
    expect(
      (await page.request.post(`/api/tasks/${id}/progress`, { data: { delta: 2 } })).ok(),
    ).toBeTruthy()
    await page.goto('/quotas')
    // Met at load, so put away: "Show met" brings it back to hold.
    const showMet = page.getByRole('button', { name: /show the met ones/ })
    await showMet.click()
    try {
      const chip = page.locator(`[data-track-chip="${id}"]`)
      await expect(chip.locator('[data-track-count]')).toHaveAttribute('data-count', '2/2')
      const pop = await holdChipOpen(page, chip)
      await expect(pop.locator('[data-quota-streak]')).toHaveText('1 in a row')
      // Closed periods only: this week has not closed yet.
      await expect(pop.locator('[data-quota-met]')).toHaveText('Never yet')
      await page.keyboard.press('Escape')
    } finally {
      // "Show met" lives in the fold store every test shares.
      await page.getByRole('button', { name: /hide the met ones/ }).click()
    }
  })

  /**
   * §5/A3+A4 over the API, split out of the selection test (2026-09-21).
   *
   * Retiring takes the period rule with it: a bare "FREQ=WEEKLY" left on an
   * untracked task with no due date is evaluated as a schedule, and rrule.js
   * places it on an arbitrary weekday, so the task would surface on a day
   * nobody chose. There is no "stop tracking" button (see the editor test), so
   * the API is the whole of the retire path.
   */
  test('retiring a quota over the API takes its period rule with it, and Undo brings both back', async ({
    authenticatedPage: page,
  }) => {
    const retireId = await createTask(page, {
      title: 'Probe quota to retire',
      progress_target: 2,
      rrule: 'FREQ=WEEKLY',
    })
    await page.goto('/quotas')
    const chip = page.locator(`[data-track-chip="${retireId}"]`)
    await expect(chip).toBeVisible()

    const retired = await page.request.patch(`/api/tasks/${retireId}`, {
      data: { is_tracked: false, progress_target: 1 },
    })
    expect(retired.status()).toBe(200)
    const retiredBody = (await retired.json()).data
    expect(retiredBody.is_tracked).toBe(false)
    expect(retiredBody.rrule).toBeNull()
    expect(retiredBody.due_at).toBeNull()
    // It is no longer a quota, so it leaves this page. Reload rather than
    // waiting for the chip to be pushed out: this went through the API, so the
    // only thing that would move a page already open is the sync stream — and
    // asserting on a push makes the test depend on delivery timing rather than
    // on server state. Same for the reload after the undo below.
    await page.reload()
    await expect(chip).toHaveCount(0)

    // Undo puts it back, flag and rule together. This is the path that used
    // to throw inside undo's column allowlist and wedge the whole stack
    // (`is_tracked` was not on it), so a green 200 here is the contract.
    const undone = await page.request.post('/api/undo')
    expect(undone.status()).toBe(200)
    await page.reload()
    await expect(chip).toBeVisible()

    // And a quota refuses a snooze outright (§5/A4).
    const snoozed = await page.request.post(`/api/tasks/${retireId}/snooze`, {
      data: { until: new Date(Date.now() + 3_600_000).toISOString() },
    })
    expect(snoozed.status()).toBe(400)
  })

  /**
   * Rapid-tapping is how a count gets to three, so both taps of a double-tap
   * must land — and the dblclick riding behind them must not open anything
   * (Trent, 2026-09-06: "if I double-tap the +1 on Oatmeal Berries, then the
   * modal pops up").
   */
  test('double-tapping a chip counts twice and opens nothing', async ({
    authenticatedPage: page,
  }) => {
    const id = await createTask(page, {
      title: 'Probe rapid tap',
      progress_target: 5,
      rrule: 'FREQ=WEEKLY',
    })
    await page.goto('/quotas')
    const chip = page.locator(`[data-track-chip="${id}"]`)
    const count = chip.locator('[data-track-count]')
    await expect(count).toHaveAttribute('data-count', '0/5')
    await chip.dblclick()
    await expect(count).toHaveAttribute('data-count', '2/5')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('[data-track-popover]')).toHaveCount(0)
  })
})

test.describe('Quotas page — the ?quota= deep link', () => {
  /**
   * `?quota=<id>` — the Track widget's deep link. Trent, 2026-09-22: "quota
   * still opens up the full detail menu when really it should just
   * highlight it in the Quotas tab." Mirrors `?reminder=<id>` on
   * `/reminders` and `?task=<id>&highlight=1` on `/`.
   *
   * It lands on a CHIP now (2026-10-16), so the chip must be on the page even
   * when the page would hide it: a quota met at load is put away. It is shown
   * for the flash only, and put away again after it. (The other way a chip can
   * hide, a label cluster folded shut, is opened the same way — but the fold
   * store lives in memory, so a test's `goto` cannot carry a shut fold into
   * the deep link's page load.)
   */
  test('?quota=<id> brings a put-away chip into view, flashes it, and changes nothing', async ({
    authenticatedPage: page,
  }) => {
    const id = await createTask(page, {
      title: `Probe quota the widget links to ${Date.now()}`,
      progress_target: 1,
      is_tracked: true,
      rrule: 'FREQ=WEEKLY',
    })
    expect(
      (await page.request.post(`/api/tasks/${id}/progress`, { data: { delta: 1 } })).ok(),
    ).toBeTruthy()

    await page.goto(`/quotas?quota=${id}`)
    const chip = page.locator(`[data-track-chip="${id}"]`)
    await expect(chip).toHaveAttribute('data-quota-highlight', '')
    await expect(chip).toBeInViewport()
    // A link is a place to look, not an edit. Nothing opens.
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('[data-track-popover]')).toHaveCount(0)
    // The param is spent, so a reload does not flash the same chip again.
    await expect(page).toHaveURL('/quotas')
    // Once the flash has played, the page is as it would be without the link:
    // met at load, so put away.
    await expect(chip).toHaveCount(0)
    await page.reload()
    await expect(page.locator('[data-quotas-summary]')).toBeVisible()
    await expect(chip).toHaveCount(0)
  })
})

/**
 * The cluster (label) a chip sits under. Clusters and chips are siblings in one
 * wrapping row per period, so it is the nearest cluster title before the chip.
 */
function clusterOf(page: Page, id: number) {
  return page
    .locator(`[data-track-chip="${id}"]`)
    .locator('xpath=ancestor::li[1]/preceding-sibling::li[@data-track-cluster][1]')
}

test.describe('Quota labels', () => {
  /**
   * §5, Trent 2026-09-08: "I think we need to have one label for quotas… there's
   * a bunch of stuff for the kids and there are other things." The label is the
   * panel's grouping inside each period, so the picker in the editor and the
   * cluster a chip sits in are one feature and are tested as one.
   */
  test('a quota is grouped by its one label, and the picker moves it', async ({
    authenticatedPage: page,
  }) => {
    const ids: number[] = []
    // A quota that still carries TWO labels — six on Trent's corpus do, and
    // the migration deliberately left them alone. It belongs to the FIRST.
    // `create_label` is §7.2's opt-in: an unknown label is refused without it.
    ids.push(
      await createTask(page, {
        title: 'Probe label two-label',
        progress_target: 2,
        rrule: 'FREQ=WEEKLY',
        labels: ['health', 'kids'],
        create_label: true,
      }),
    )
    ids.push(
      await createTask(page, {
        title: 'Probe label house one',
        progress_target: 1,
        is_tracked: true,
        rrule: 'FREQ=MONTHLY',
        labels: ['house'],
        create_label: true,
      }),
    )

    await page.goto('/quotas')
    const panel = page.getByRole('region', { name: 'Quotas' })
    await expect(panel).toBeVisible()

    // Each lands under its own label, and the two-label one appears ONCE.
    await expect(clusterOf(page, ids[0])).toHaveAttribute('data-track-cluster', 'health')
    await expect(panel.locator(`[data-track-chip="${ids[0]}"]`)).toHaveCount(1)
    await expect(clusterOf(page, ids[1])).toHaveAttribute('data-track-cluster', 'house')

    // Picking a different label moves the chip to that cluster.
    const pop = await holdChipOpen(page, panel.locator(`[data-track-chip="${ids[1]}"]`))
    await pop.getByRole('button', { name: 'Open', exact: true }).click()
    const editor = page.getByRole('dialog')
    await expect(editor).toBeVisible()
    await expect(editor.getByRole('button', { name: 'house', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    const saved = page.waitForResponse(
      (r) => r.url().includes(`/api/tasks/${ids[1]}`) && r.request().method() === 'PATCH',
    )
    await editor.getByRole('button', { name: 'health', exact: true }).click()
    await editor.getByRole('button', { name: 'Save' }).click()
    expect((await saved).status()).toBe(200)
    await expect(clusterOf(page, ids[1])).toHaveAttribute('data-track-cluster', 'health')

    // A label the registry has never heard of is typed in the same picker and
    // registered by the save itself (`create_label`), so the new quota has a
    // cluster of its own the moment it exists.
    await page.getByRole('button', { name: 'New quota' }).click()
    const form = page.getByRole('dialog')
    await form.getByRole('textbox').first().fill('Probe label brand new')
    await form.getByRole('button', { name: '+ New' }).click()
    await form.getByRole('textbox', { name: 'New label' }).fill('probe-domain')
    await form.getByRole('textbox', { name: 'New label' }).press('Enter')
    await expect(form.getByRole('button', { name: 'probe-domain' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    const created = page.waitForResponse(
      (r) => r.url().endsWith('/api/tasks') && r.request().method() === 'POST',
    )
    await form.getByRole('button', { name: 'Create' }).click()
    // Made through the UI, so `createTask` never saw it — register it by hand
    // or the afterEach has nothing to clean up.
    const newId = (await (await created).json()).data.id as number
    cleanUpLater(newId)
    ids.push(newId)
    await expect(clusterOf(page, newId)).toHaveAttribute('data-track-cluster', 'probe-domain')
  })
})

/** Three quotas under two run-unique labels, one of them met at load. */
async function seedSearchable(page: Page) {
  const tag = `srch${Date.now()}`
  const labelA = `zz-${tag}-a`
  const labelB = `zz-${tag}-b`
  const zebra = await createTask(page, {
    title: `${tag} Zebra open`,
    progress_target: 2,
    rrule: 'FREQ=WEEKLY',
    labels: [labelA],
    create_label: true,
  })
  const zebraMet = await createTask(page, {
    title: `${tag} Zebra met`,
    progress_target: 1,
    // A target of 1 is only a quota when it says so.
    is_tracked: true,
    rrule: 'FREQ=WEEKLY',
    labels: [labelA],
    create_label: true,
  })
  const walrus = await createTask(page, {
    title: `${tag} Walrus`,
    notes: `okapi-${tag} lives in the notes`,
    progress_target: 2,
    rrule: 'FREQ=MONTHLY',
    labels: [labelB],
    create_label: true,
  })
  expect(
    (await page.request.post(`/api/tasks/${zebraMet}/progress`, { data: { delta: 1 } })).ok(),
  ).toBeTruthy()
  return { tag, labelA, labelB, zebra, zebraMet, walrus }
}

/**
 * Search on /quotas (Trent, 2026-09-29: "we need to be able to search quotas on
 * the quotas screen. There's no search field."). The Reminders page's pattern
 * and its matcher: title and notes, case-insensitive. Searching narrows what is
 * rendered and never touches the user's folds or what "Show met" put away, so
 * clearing it leaves the page exactly as it was.
 */
test.describe('Quotas page — search', () => {
  test('summary: narrows across periods, opens folded clusters, and clearing restores the folds', async ({
    authenticatedPage: page,
  }) => {
    const { tag, labelA, zebra, zebraMet, walrus } = await seedSearchable(page)
    await page.goto('/quotas')
    const panel = page.getByRole('region', { name: 'Quotas' })
    const chip = (id: number) => panel.locator(`[data-track-chip="${id}"]`)
    const monthly = panel.locator('[data-quota-period="MONTHLY"]')
    const clusterToggle = panel.locator(
      `[data-quota-period="WEEKLY"] [data-track-cluster="${labelA}"] button`,
    )

    await expect(chip(zebra)).toBeVisible()
    await expect(chip(walrus)).toBeVisible()
    // Met at load: put away.
    await expect(chip(zebraMet)).toHaveCount(0)

    // Fold the zebra cluster shut — the state search must not disturb.
    await clusterToggle.click()
    await expect(clusterToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(chip(zebra)).toBeHidden()

    const field = page.getByRole('textbox', { name: 'Search quotas' })
    await expect(field).toBeVisible()
    await field.fill(`${tag} zebra`)

    const count = page.locator('[data-search-count]')
    await expect(count).toHaveAttribute('data-search-count', '2')
    // A match is never behind a fold, and a met match is not put away.
    await expect(chip(zebra)).toBeVisible()
    await expect(chip(zebraMet)).toBeVisible()
    // The other label's quota is gone, and with it every period that held
    // no match.
    await expect(chip(walrus)).toHaveCount(0)
    await expect(panel.locator('[data-quota-period]')).toHaveCount(1)
    // A result cannot be folded away: the cluster heading is plain text.
    await expect(clusterToggle).toHaveCount(0)

    // The chip's editor still opens from a result.
    const pop = await holdChipOpen(page, chip(zebra))
    await pop.getByRole('button', { name: 'Open', exact: true }).click()
    const editor = page.getByRole('dialog')
    await expect(editor).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
    await expect(count).toHaveAttribute('data-search-count', '2')

    // Notes are searched too, matching the Tasks and Reminders pages.
    await field.fill(`okapi-${tag}`)
    await expect(count).toHaveAttribute('data-search-count', '1')
    await expect(chip(walrus)).toBeVisible()
    await expect(monthly).toBeVisible()
    await expect(chip(zebra)).toHaveCount(0)

    await field.fill(`nothing matches ${tag}`)
    await expect(count).toHaveAttribute('data-search-count', '0')
    await expect(page.getByText('No quota here says that.')).toBeVisible()

    // Clearing restores the page as it was: the fold still shut, the met
    // quota still put away, everything else back.
    await page.getByRole('button', { name: 'Clear search' }).click()
    await expect(count).toHaveCount(0)
    await expect(chip(walrus)).toBeVisible()
    await expect(clusterToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(chip(zebra)).toBeHidden()
    await expect(chip(zebraMet)).toHaveCount(0)

    // Put the fold back: the fold store is shared by every test.
    await clusterToggle.click()
    await expect(clusterToggle).toHaveAttribute('aria-expanded', 'true')

    // Cmd/Ctrl+K focuses the field, as on Tasks and Reminders.
    await page.locator('[data-quotas-summary] h1').click()
    await expect(field).not.toBeFocused()
    await page.keyboard.press('ControlOrMeta+k')
    await expect(field).toBeFocused()
  })

  test('the ?quota= deep link still lands, and its chip stays while it matches', async ({
    authenticatedPage: page,
  }) => {
    const { tag, walrus } = await seedSearchable(page)
    await page.goto(`/quotas?quota=${walrus}`)
    const chip = page.locator(`[data-track-chip="${walrus}"]`)
    await expect(chip).toBeVisible()
    const field = page.getByRole('textbox', { name: 'Search quotas' })
    await field.fill(`okapi-${tag}`)
    await expect(page.locator('[data-search-count]')).toHaveAttribute('data-search-count', '1')
    await expect(chip).toBeVisible()
  })

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 375, height: 812 } })

    test('the search icon opens the field and narrows the quotas', async ({
      authenticatedPage: page,
    }) => {
      const { tag, zebra, walrus } = await seedSearchable(page)
      await page.goto('/quotas')
      const panel = page.getByRole('region', { name: 'Quotas' })
      await expect(panel.locator(`[data-track-chip="${walrus}"]`)).toBeVisible()
      await page.getByRole('button', { name: 'Search', exact: true }).click()
      const field = page.getByRole('textbox', { name: 'Search quotas' })
      await expect(field).toBeVisible()
      await field.fill(`${tag} zebra`)
      const count = page.locator('[data-search-count]')
      await expect(count).toHaveAttribute('data-search-count', '2')
      await expect(panel.locator(`[data-track-chip="${zebra}"]`)).toBeVisible()
      await expect(panel.locator(`[data-track-chip="${walrus}"]`)).toHaveCount(0)
      await page.getByRole('button', { name: 'Close search' }).click()
      await expect(count).toHaveCount(0)
      await expect(panel.locator(`[data-track-chip="${walrus}"]`)).toBeVisible()
    })
  })
})
