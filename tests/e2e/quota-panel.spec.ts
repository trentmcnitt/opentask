/**
 * Track on the web (REDESIGN-V03 §5): a tracked task's row is a progress row —
 * count, bar, +1 and −1 — and reaching the target reads as "met" without
 * closing the task.
 *
 * The dashboard's Track panel (quota-chip-move.spec.ts: a chip's reminder
 * periods; quotas-page.spec.ts: the Quotas page). One file, track.spec.ts,
 * until 2026-12-07.
 */
import { test, expect, holdUntil, waitForPreferenceSave, showAllNow } from './fixtures'
import { cleanUpMadeTasks, createTask } from './quota-helpers'
import type { Page, Response, Route } from '@playwright/test'

test.afterEach(async ({ authenticatedPage: page }) => {
  await cleanUpMadeTasks(page)
})

const VIEWS = ['Now', 'Newest'] as const
type View = (typeof VIEWS)[number]
/** The view toggle persists server-side for the shared test user; tests put it back. */
async function pressedView(page: Page): Promise<View | null> {
  for (const v of VIEWS) {
    const b = page.getByRole('button', { name: v, exact: true })
    if ((await b.getAttribute('aria-pressed')) === 'true') return v
  }
  return null
}
async function switchView(page: Page, v: View) {
  const saved = waitForPreferenceSave(page, 'default_grouping')
  await page.getByRole('button', { name: v, exact: true }).click()
  await saved
}

test.describe('Track', () => {
  test('the Track panel shows a quota, logs +1 and −1, and reads "met" at target', async ({
    authenticatedPage: page,
  }) => {
    // A weekly quota whose rule "occurs" on some other weekday: the panel must
    // show it every day regardless.
    const id = await createTask(page, {
      title: 'Eggs for the kids',
      progress_target: 2,
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    })
    // A quota with a target of 1 — only the flag makes it one — on a different
    // period, so the chips say their periods and the header says none.
    const nightId = await createTask(page, {
      title: 'Date night',
      rrule: 'FREQ=MONTHLY',
      is_tracked: true,
    })

    let viewBefore: View | null = null
    try {
      await page.goto('/')
      const panel = page.getByRole('region', { name: 'Quotas' })
      await expect(panel).toBeVisible()
      // The quota as a chip — the panel's only layout (the rows view and its
      // "Show as rows" switch are gone, 2026-09-29).
      await expect(panel.getByRole('button', { name: /^Show as (rows|chips)$/ })).toHaveCount(0)
      const night = panel.locator(`[data-track-chip="${nightId}"]`)
      await expect(night).toContainText('Date night')
      // No period suffix on the chip's own count — the section it sits in
      // says the period now (Trent, 2026-09-23, the period-first redesign).
      await expect(night.locator('[data-track-count]')).toHaveAttribute('data-count', '0/1')
      // Each quota sits in ITS OWN period's section, not a shared one — a
      // monthly quota and a weekly quota never share a `data-quota-period`.
      // Scoped assertions rather than exact panel-wide counts throughout this
      // test: the shared E2E database may hold other quotas in other periods
      // (this file's own comments document that leakage risk above).
      const weekSection = panel.locator('[data-quota-period="WEEKLY"]')
      const monthSection = panel.locator('[data-quota-period="MONTHLY"]')
      await expect(weekSection).toBeVisible()
      await expect(monthSection).toBeVisible()
      await expect(weekSection.locator(`[data-track-chip="${id}"]`)).toHaveCount(1)
      await expect(monthSection.locator(`[data-track-chip="${nightId}"]`)).toHaveCount(1)
      await expect(monthSection.locator(`[data-track-chip="${id}"]`)).toHaveCount(0)
      // Each section's bar carries an accessible description combining fill
      // and elapsed time — never a specific number, since "how much of the
      // week is gone" depends on when the suite happens to run.
      await expect(weekSection.locator('[data-track-period-bar]')).toHaveAttribute(
        'aria-valuetext',
        /^\d+% done, \d+% of the week gone$/,
      )
      await expect(monthSection.locator('[data-track-period-bar]')).toHaveAttribute(
        'aria-valuetext',
        /^\d+% done, \d+% of the month gone$/,
      )
      // ...and the muted time-left clause reads one of its two shapes.
      // `toContainText` with a RegExp is a substring search, so no `^`/`$`
      // anchors here — the section holds plenty of other text around it.
      await expect(weekSection).toContainText(/\d+ days? left/)
      await expect(monthSection).toContainText(/\d+ days? left/)
      const stream = panel.getByRole('list', { name: 'Quotas' })
      await expect(stream).toHaveCount(1)
      await expect(stream).toContainText('Date night')
      await expect(stream).toContainText('Eggs for the kids')
      await expect(panel.locator('[data-track-heading]')).not.toContainText('this')
      const chip = panel.locator(`[data-track-chip="${id}"]`)
      const chipCount = chip.locator('[data-track-count]')
      await expect(chipCount).toHaveAttribute('data-count', '0/2')

      // Tap: +1, with a toast whose Undo takes it back — and the server ends
      // where the chip says it does.
      //
      // This is the ordering guard, so the two clicks must stay BACK TO BACK:
      // nothing here may wait for the +1 to reach the server, because the bug
      // it pins only exists while the +1 and the −1 are in flight together.
      // From a count of 0, applied in the wrong order, the server's
      // clamp-at-zero ate the −1 and left 1 behind — invisible until the next
      // reload, since the optimistic display shows the local value throughout.
      // `useTrackProgress` queues a task's logs for exactly this.
      //
      // Counting the responses rather than polling the count to 0 matters: the
      // task starts AT 0, so a poll would be satisfied by its own first read,
      // before either mutation had landed, and would pass on the broken code.
      // Waiting for both logs to come back and then reading once cannot.
      let settledLogs = 0
      const countLogs = (r: Response) => {
        if (r.request().method() === 'POST' && r.url().endsWith(`/api/tasks/${id}/progress`))
          settledLogs++
      }
      page.on('response', countLogs)
      await chip.click()
      await expect(chipCount).toHaveAttribute('data-count', '1/2')
      const toast = page
        .locator('[data-sonner-toast]')
        .filter({ hasText: 'Logged one for \u201cEggs for the kids\u201d \u00b7 1/2' })
      await expect(toast).toBeVisible()
      await toast.getByRole('button', { name: 'Undo' }).click()
      await expect(chipCount).toHaveAttribute('data-count', '0/2')
      await expect.poll(() => settledLogs).toBe(2)
      page.off('response', countLogs)
      expect(
        (await (await page.request.get(`/api/tasks/${id}`)).json()).data.progress_current,
      ).toBe(0)

      // Subtracting: shift-click and right-click. A hold no longer subtracts —
      // since 2026-09-06 it opens the detail sheet, and the swipe took over −1.
      await chip.click()
      await chip.click()
      // Met DURING the session: it stays put, green, for its 5-second
      // countdown — and taking it back below target (the next line, well
      // inside the 5s) cancels that, so it never leaves.
      await expect(chipCount).toHaveAttribute('data-count', '2/2')
      await chip.click({ modifiers: ['Shift'] })
      await expect(chipCount).toHaveAttribute('data-count', '1/2')
      await chip.click({ button: 'right' })
      await expect(chipCount).toHaveAttribute('data-count', '0/2')

      // A hold opens a popover anchored to the chip — the shape Trent asked
      // for on 2026-09-06 ("still the same concept but not hover"). It reads,
      // it does not edit, and the click trailing the hold is not a tap.
      const pop = page.locator('[data-track-popover]')
      await holdUntil(chip, () => expect(pop).toBeVisible())
      await expect(pop).toContainText('Never yet')
      await expect(pop.getByRole('textbox')).toHaveCount(0)
      await expect(chipCount).toHaveAttribute('data-count', '0/2')

      // Open is the answer to "how do I even edit the Track items": a quota is
      // an ordinary task, and it gets its OWN editor — no due date, no snooze
      // grid, no Done, none of which mean anything for "twice a week". It
      // opens AS A MODAL, in place — Trent, 2026-09-21: "whenever I do things
      // with tasks it opens a modal... that's how I like to work: with a
      // modal" — not a navigation, so the URL never changes.
      const urlBeforeOpen = page.url()
      await pop.getByRole('button', { name: 'Open' }).click()
      const editor = page.getByRole('dialog')
      await expect(editor).toBeVisible()
      expect(page.url()).toBe(urlBeforeOpen)
      // The bubble it was pressed from is gone — the editor replaced it.
      await expect(pop).toBeHidden()
      await expect(editor.getByRole('button', { name: 'Every week' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(editor.getByRole('button', { name: '+1 hr' })).toHaveCount(0)
      await expect(editor.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0)
      // The full page is still one button away.
      await expect(editor.getByRole('button', { name: 'Open full page' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)

      // In Now, with every fold lifted, it is not also a row in the list: the
      // panel is its only home there.
      viewBefore = await pressedView(page)
      const nowToggle = page.getByRole('button', { name: 'Now', exact: true })
      if (viewBefore !== 'Now') await switchView(page, 'Now')
      await expect(nowToggle).toHaveAttribute('aria-pressed', 'true')
      await showAllNow(page)
      await expect(page.locator(`#task-row-${id}`)).toHaveCount(0)
      await expect(chip).toBeVisible()
      await expect(chipCount).toHaveAttribute('data-count', '0/2')

      // Reaching the target is "met": a state, not an exit — and overflow
      // stays observable (Trent, Jul 26): the third egg shows as 3/2. Back to
      // back, well inside the met chip's 5-second countdown.
      await chip.click()
      await chip.click()
      await expect(chipCount).toHaveAttribute('data-count', '2/2')
      await chip.click()
      await expect(chipCount).toHaveAttribute('data-count', '3/2')

      // The task itself is still open — progress is not completion. Polled, not
      // read once: the count on screen is optimistic and the +1 behind it is
      // still on the wire (`useTrackProgress` sends a task's logs one at a
      // time), so a single read races the request it is checking on.
      await expect
        .poll(async () => {
          const res = await page.request.get(`/api/tasks/${id}`)
          const task = (await res.json()).data
          return { done: task.done, progress_current: task.progress_current }
        })
        .toEqual({ done: false, progress_current: 3 })
    } finally {
      // The view toggle persists server-side; put it back for later tests.
      if (viewBefore && viewBefore !== 'Now') await switchView(page, viewBefore)
    }
  })

  /**
   * The chip's popover Open button now opens `QuotaDetailModal` in place
   * (see the test above) instead of navigating to the task page — this pins
   * that its delete still goes through the same soft-delete-with-undo path
   * the Quotas page and the full-page editor use.
   */
  /**
   * The "Quotas" heading is plain text (2026-09-24: Trent kept flipping the
   * view by tapping it), and since 2026-09-29 there is no rows layout at all —
   * no "Show as rows / Show as chips" switch anywhere on the panel.
   */
  test('the heading is not a control, and there is no rows layout to switch to', async ({
    authenticatedPage: page,
  }) => {
    const id = await createTask(page, {
      title: 'Probe track view switch',
      progress_target: 2,
      rrule: 'FREQ=WEEKLY',
    })
    await page.goto('/')
    const panel = page.getByRole('region', { name: 'Quotas' })
    const chip = panel.locator(`[data-track-chip="${id}"]`)
    await expect(chip).toBeVisible()

    const heading = panel.locator('[data-track-heading]')
    await expect(heading).toHaveText('Quotas')
    await expect(panel.getByRole('button', { name: 'Quotas', exact: true })).toHaveCount(0)
    await heading.click()
    await expect(chip).toBeVisible()

    await expect(page.getByRole('button', { name: /^Show as (rows|chips)$/ })).toHaveCount(0)
    await expect(page.locator('[data-track-view-switch], [data-track-view-toggle]')).toHaveCount(0)
  })

  test('a long title wraps onto a second line instead of ellipsising', async ({
    authenticatedPage: page,
  }) => {
    // Trent, 2026-10-12: long quota titles used to wrap; "…" hid what they were.
    await page.setViewportSize({ width: 390, height: 844 })
    const title = 'Probe wrap — 30 min: inbound replies, one application, refresh the career notes'
    const id = await createTask(page, { title, progress_target: 2, rrule: 'FREQ=WEEKLY' })
    await page.goto('/')
    const panel = page.getByRole('region', { name: 'Quotas' })
    const chip = panel.locator(`[data-track-chip="${id}"]`)
    // A phone folds each period to its bar; open them so the chip is drawn.
    await expect(panel.locator('[data-track-period-toggle]').first()).toBeVisible()
    for (const toggle of await panel
      .locator('[data-track-period-toggle][aria-expanded="false"]')
      .all()) {
      await toggle.click()
    }
    await expect(chip).toBeVisible()
    await expect(chip).toContainText(title)
    // Taller than the one-line 28px chip, and nothing clipped.
    expect((await chip.boundingBox())!.height).toBeGreaterThan(30)
    const clipped = await chip.evaluate((el) =>
      Array.from(el.querySelectorAll('span')).some((s) => s.scrollWidth > s.clientWidth + 1),
    )
    expect(clipped).toBe(false)
  })

  test("deletes a quota from the chip's modal, with an Undo", async ({
    authenticatedPage: page,
  }) => {
    const id = await createTask(page, {
      title: 'Probe track modal delete',
      progress_target: 2,
      rrule: 'FREQ=WEEKLY',
    })
    await page.goto('/')
    const panel = page.getByRole('region', { name: 'Quotas' })
    await expect(panel).toBeVisible()
    const chip = panel.locator(`[data-track-chip="${id}"]`)
    await expect(chip).toBeVisible()

    const pop = page.locator('[data-track-popover]')
    await holdUntil(chip, () => expect(pop).toBeVisible())
    await pop.getByRole('button', { name: 'Open' }).click()
    const editor = page.getByRole('dialog')
    await expect(editor).toBeVisible()

    const deleted = page.waitForResponse(
      (r) => r.url().includes('/api/tasks/bulk/delete') && r.request().method() === 'POST',
    )
    await editor.getByRole('button', { name: 'Move to Trash' }).click()
    expect((await deleted).status()).toBe(200)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator(`[data-track-chip="${id}"]`)).toHaveCount(0)

    // The same Undo every soft delete offers.
    await page.locator('[data-sonner-toast]').getByRole('button', { name: 'Undo' }).click()
    await expect(page.locator(`[data-track-chip="${id}"]`)).toBeVisible()
  })

  test('a quota edits its cadence in its own editor, and is retired by deleting', async ({
    authenticatedPage: page,
  }) => {
    const id = await createTask(page, {
      title: 'Walk the dog',
      progress_target: 3,
      is_tracked: true,
      rrule: 'FREQ=WEEKLY',
    })

    await page.goto(`/tasks/${id}`)
    const editor = page.locator(`[data-quota-detail="${id}"]`)
    await expect(editor).toBeVisible()

    // Target, flag and rule travel together in one PATCH — validation rejects
    // a bare FREQ rrule that does not also say the task is tracked.
    await editor.getByRole('textbox', { name: 'Times per period' }).fill('5')
    await editor.getByRole('button', { name: 'Every day' }).click()
    // Armed before the click: a PATCH that answers before the listener exists
    // would leave this wait hanging until the test times out.
    const saved = page.waitForResponse(
      (r) => r.url().includes(`/api/tasks/${id}`) && r.request().method() === 'PATCH',
    )
    await editor.getByRole('button', { name: 'Save' }).click()
    expect((await saved).ok()).toBeTruthy()

    await page.reload()
    const after = page.locator(`[data-quota-detail="${id}"]`)
    await expect(after.getByRole('button', { name: 'Every day' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(after.getByRole('textbox', { name: 'Times per period' })).toHaveValue('5')

    // A quota is retired by deleting it, not by being turned back into a
    // task: there is no "stop tracking", because a quota is its own kind of
    // thing rather than a task wearing a counter.
    await expect(after.getByRole('button', { name: 'Stop tracking' })).toHaveCount(0)
    await expect(after.getByRole('button', { name: 'Move to Trash' })).toBeVisible()
  })

  // A quota's priority paces its period's nag while its prompt waits (Trent,
  // 2026-10-22): the editor has the reminder editor's priority row — the same
  // chips and hint (`PriorityChips`) — and a save sends priority alone.
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 375, height: 812 },
  ]) {
    test(`a quota's priority is the reminder editor's row, saved with an Undo (${viewport.width}px)`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize(viewport)
      const id = await createTask(page, {
        title: 'Water the plants',
        progress_target: 3,
        is_tracked: true,
        rrule: 'FREQ=WEEKLY',
      })
      const priorityOf = async () =>
        (await (await page.request.get(`/api/tasks/${id}`)).json()).data.priority

      await page.goto(`/tasks/${id}`)
      const editor = page.locator(`[data-quota-detail="${id}"]`)
      await expect(editor.locator('[data-priority-chip="0"]')).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(editor.getByText('Also sets how often its period nags.')).toBeVisible()

      await editor.locator('[data-priority-chip="3"]').click()
      await expect(editor.locator('[data-priority-chip="3"]')).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      const saved = page.waitForResponse(
        (r) => r.url().includes(`/api/tasks/${id}`) && r.request().method() === 'PATCH',
      )
      await editor.getByRole('button', { name: 'Save' }).click()
      const response = await saved
      expect(response.status()).toBe(200)
      // Only what was touched travels: no target, rule or label with it.
      expect(response.request().postDataJSON()).toEqual({ priority: 3 })
      await expect.poll(priorityOf).toBe(3)

      // The same Undo every quota edit offers.
      await page.locator('[data-sonner-toast]').getByRole('button', { name: 'Undo' }).click()
      await expect.poll(priorityOf).toBe(0)
    })
  }

  /**
   * §5, Trent 2026-09-09, choosing variation G of the `track-by-label` mockup:
   * a cluster's heading is a PEER of its chips rather than a box around them
   * — asserted as DOM shape (same flex parent, one wrapping list).
   *
   * Amended the same day, on the dev build: a title landing mid-row after the
   * previous cluster's last chip read as confusing rather than compact, so
   * every title started its own row from then on.
   *
   * REDESIGNED 2026-09-23 (`mock4`): the panel now groups by PERIOD first —
   * this cluster stream lives INSIDE one period's section
   * (`[data-quota-period]`), not the whole panel — and a title's row is now
   * its OWN, full stop: chips wrap in below it rather than sharing its line
   * while open, where the 09-09 design let them. Both are measured as
   * equalities, not tolerances: the title's left edge IS its section's left
   * edge, and zero chips overlap its row on EITHER side.
   */
  test('each label title starts a row, in label order, the no-label cluster last — inside one period section', async ({
    authenticatedPage: page,
  }) => {
    const ids: number[] = []
    // "dev" and "work" are registered by the seed, and sort in that order.
    // All three WEEKLY, so all three land in one section and its label
    // ordering is the thing under test — different periods would put each in
    // its own single-cluster section, with nothing left to order.
    const devId = await createTask(page, {
      title: 'Probe stream dev quota',
      progress_target: 2,
      rrule: 'FREQ=WEEKLY',
      labels: ['dev'],
      create_label: true,
    })
    const workId = await createTask(page, {
      title: 'Probe stream work quota',
      progress_target: 3,
      rrule: 'FREQ=WEEKLY',
      labels: ['work'],
      create_label: true,
    })
    const bareId = await createTask(page, {
      title: 'Probe stream bare quota',
      progress_target: 1,
      is_tracked: true,
      rrule: 'FREQ=WEEKLY',
    })
    // A different period, so the section-scoping half of this test has
    // something to prove: this quota must stay OUT of the WEEKLY section.
    const monthlyId = await createTask(page, {
      title: 'Probe stream monthly quota',
      progress_target: 1,
      is_tracked: true,
      rrule: 'FREQ=MONTHLY',
      labels: ['dev'],
    })
    ids.push(devId, workId, bareId, monthlyId)

    await page.goto('/')
    const panel = page.getByRole('region', { name: 'Quotas' })
    await expect(panel).toBeVisible()

    // Exactly one WEEKLY section for the whole panel, however many weekly
    // quotas exist — `groupByPeriod` merges them into one group — so this
    // locator resolves to one element regardless of what the shared E2E
    // database otherwise holds.
    const weekSection = panel.locator('[data-quota-period="WEEKLY"]')
    const monthSection = panel.locator('[data-quota-period="MONTHLY"]')
    await expect(weekSection).toBeVisible()
    const stream = weekSection.locator(':scope > ul')

    // One list holds every cluster in this section: no card, no sub-list,
    // per label.
    await expect(stream).toHaveCount(1)
    // '' is the no-label cluster's key: a label name is validated non-empty,
    // so it is the one key no real label can collide with.
    for (const key of ['dev', 'work', '']) {
      await expect(stream.locator(`[data-track-cluster="${key}"]`)).toBeVisible()
    }

    // A title and the chips it introduces are siblings — direct children of
    // the same wrapping list.
    for (const [key, id] of [
      ['dev', devId],
      ['work', workId],
      ['', bareId],
    ] as const) {
      await expect(stream.locator(`:scope > li[data-track-cluster="${key}"]`)).toHaveCount(1)
      await expect(stream.locator(`:scope > li:has([data-track-chip="${id}"])`)).toHaveCount(1)
    }

    // ...and that parent is the wrapping flex row itself.
    expect(
      await stream.evaluate((el) => {
        const s = getComputedStyle(el)
        return { display: s.display, wrap: s.flexWrap }
      }),
    ).toEqual({ display: 'flex', wrap: 'wrap' })

    // Alphabetical by label, and the unlabelled cluster is the leftovers —
    // last however the names happen to sort.
    const order = await stream
      .locator('[data-track-cluster]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-track-cluster')))
    expect(order.indexOf('dev')).toBeLessThan(order.indexOf('work'))
    // The panel calls the no-label group "Other"; the Quotas page still says
    // "Unlabelled", which has a card header with room for the longer word.
    //
    // Read off the name span, not the whole heading: the heading also carries
    // the cluster's shut-state summary ("1 left"), which is in the DOM at
    // every width — it is CSS, not React, that decides whether it shows, so
    // that the fold's default needs no JavaScript to paint correctly.
    await expect(stream.locator('[data-track-cluster=""] [data-track-cluster-name]')).toHaveText(
      'Other',
    )
    expect(order[order.length - 1]).toBe('')

    // EVERY title starts its own row AND ends it (Trent, 2026-09-23: a
    // label's chips wrap in below it now, never beside it): its left edge is
    // the section's own left edge, and no chip overlaps its row at all — not
    // just to the left, which is all the 09-09 layout needed to rule out.
    const rowStarts = await stream.evaluate((ul) => {
      const listLeft = ul.getBoundingClientRect().left
      const chips = [...ul.querySelectorAll('[data-track-chip]')].map((c) =>
        c.getBoundingClientRect(),
      )
      return [...ul.querySelectorAll('[data-track-cluster]')].map((el) => {
        const r = el.getBoundingClientRect()
        return {
          cluster: el.getAttribute('data-track-cluster'),
          offsetFromListLeft: r.left - listLeft,
          // Vertical overlap only, no left/right split — a boolean about
          // boxes, with no pixel slack in it.
          chipsOnItsRow: chips.filter((c) => c.bottom > r.top && c.top < r.bottom).length,
        }
      })
    })
    expect(rowStarts.length).toBe(3)
    for (const t of rowStarts) {
      expect({ cluster: t.cluster, offset: t.offsetFromListLeft }).toEqual({
        cluster: t.cluster,
        offset: 0,
      })
      expect({ cluster: t.cluster, chipsOnItsRow: t.chipsOnItsRow }).toEqual({
        cluster: t.cluster,
        chipsOnItsRow: 0,
      })
    }

    // Each WEEKLY quota is in this section's stream exactly once, with no
    // period suffix on its chip any more — the section already says it. The
    // MONTHLY quota is elsewhere: a section holds only its own period.
    for (const id of [devId, workId, bareId]) {
      await expect(stream.locator(`[data-track-chip="${id}"]`)).toHaveCount(1)
    }
    await expect(weekSection.locator(`[data-track-chip="${monthlyId}"]`)).toHaveCount(0)
    await expect(monthSection.locator(`[data-track-chip="${monthlyId}"]`)).toBeVisible()
    await expect(stream.locator(`[data-track-chip="${devId}"] [data-track-count]`)).toHaveAttribute(
      'data-count',
      '0/2',
    )
    await expect(
      stream.locator(`[data-track-chip="${workId}"] [data-track-count]`),
    ).toHaveAttribute('data-count', '0/3')
    await expect(
      stream.locator(`[data-track-chip="${bareId}"] [data-track-count]`),
    ).toHaveAttribute('data-count', '0/1')
  })

  /**
   * Was "…a finished label stacks at the foot…" — that chip stack
   * (`FinishedClusters`) does not exist inside a period section (Trent,
   * 2026-09-23: disliked the green box specifically there; the section's own
   * heading already says "M of M"). What replaces it is STILL BEING DECIDED
   * (see `finishedClusterInSection`), so for now a fully put-away cluster
   * simply leaves the section with nothing standing in for it — which is what
   * this test now pins, alongside the parts that did not change: put-away
   * happens at load, not mid-session, and the header's "X of Y" toggle is
   * still the only way back.
   */
  test('met at load is put away; met mid-session fades and goes 5s later, no reload', async ({
    authenticatedPage: page,
  }) => {
    // A run-unique label, so this cluster holds exactly these two.
    const label = `zz-hide-${Date.now()}`
    const done = await createTask(page, {
      title: 'Hide probe done',
      progress_target: 1,
      is_tracked: true,
      rrule: 'FREQ=MONTHLY',
      labels: [label],
      create_label: true,
    })
    const open = await createTask(page, {
      title: 'Hide probe open',
      progress_target: 1,
      is_tracked: true,
      rrule: 'FREQ=MONTHLY',
      labels: [label],
    })
    expect(
      (await page.request.post(`/api/tasks/${done}/progress`, { data: { delta: 1 } })).ok(),
    ).toBeTruthy()

    // Playwright's clock from here on, so the 5-second countdown is jumped
    // with `fastForward`, never waited out.
    await page.clock.install()
    await page.goto('/')
    const panel = page.getByRole('region', { name: 'Quotas' })
    const monthSection = panel.locator('[data-quota-period="MONTHLY"]')
    const cluster = monthSection.locator(`[data-track-cluster="${label}"]`)
    const doneChip = panel.locator(`[data-track-chip="${done}"]`)
    const openChip = panel.locator(`[data-track-chip="${open}"]`)
    const toggle = panel.locator('[data-track-met-toggle]')

    // Met at load: put away. The label stays for its unmet quota, inside its
    // period's own section, and says how many it has closed beside its name.
    await expect(monthSection).toBeVisible()
    await expect(openChip).toBeVisible()
    await expect(doneChip).toHaveCount(0)
    await expect(cluster.locator('[data-track-cluster-met]')).toHaveText('1')
    await expect(toggle).toHaveText(/^\d+ of \d+$/)

    // Met now, mid-session: it stays where it is, green, fading — nothing
    // vanishes under the finger (Trent, 2026-09-22) — and 5 seconds later it
    // is put away without a reload (Trent, 2026-09-28), taking the finished
    // label with it: no chip, no box, nothing else takes its place.
    await openChip.click()
    await expect(openChip.locator('[data-track-count]')).toHaveAttribute('data-count', '1/1')
    await expect(openChip).toBeVisible()
    await expect(cluster).toBeVisible()
    await expect(
      panel.locator(`li[data-track-leaving]:has([data-track-chip="${open}"])`),
    ).toHaveCount(1)
    await expect
      .poll(async () => (await (await page.request.get(`/api/tasks/${open}`)).json()).data)
      .toMatchObject({ progress_current: 1 })
    await page.clock.fastForward('00:05')
    await expect(openChip).toHaveCount(0)
    await expect(cluster).toHaveCount(0)

    // A load agrees. The section's own heading still counts it (asserted via
    // the header's toggle below): the panel's period math runs over every
    // quota, not just the ones still on screen.
    await page.reload()
    await expect(cluster).toHaveCount(0)
    await expect(openChip).toHaveCount(0)
    await expect(doneChip).toHaveCount(0)

    // The header count is still the only way back — panel-wide, unaffected
    // by which section a quota happens to sit in.
    await expect(toggle).toBeVisible()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(cluster).toBeVisible()
    await expect(doneChip).toBeVisible()
    await expect(openChip).toBeVisible()
    await toggle.click()
    await expect(cluster).toHaveCount(0)
  })

  test('an ordinary task is a row in the day, not a line in the panel', async ({
    authenticatedPage: page,
  }) => {
    const id = await createTask(page, { title: 'Plain one-off task' })
    let before: View | null = null
    try {
      await page.goto('/')
      await expect(page.getByRole('button', { name: 'Now', exact: true })).toBeVisible()
      before = await pressedView(page)
      if (before !== 'Now') await switchView(page, 'Now')
      // An undated, unprioritised one-off isn't relevant now: it sits behind
      // its project's "+ N more" fold, which Show all lifts.
      await showAllNow(page)
      const row = page.locator(`#task-row-${id}`)
      await expect(row).toBeVisible()
      await expect(page.locator(`[data-track-chip="${id}"]`)).toHaveCount(0)
    } finally {
      if (before && before !== 'Now') await switchView(page, before)
    }
  })

  /**
   * §5, amended 2026-09-08 (Trent): "a quota is not a task. It appears on the
   * Quotas page and in the Track panel and nowhere else." It used to be a plain
   * row in the All list wearing a "1 / 3 this week" chip, which put a thing
   * with no due date, no snooze and no Done in among things that have all
   * three. This pins both halves: gone from the list, still in the panel.
   */
  test('a quota is absent from the task list but still in the Track panel', async ({
    authenticatedPage: page,
  }) => {
    const id = await createTask(page, {
      title: 'Chip quota',
      progress_target: 3,
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    })
    let before: View | null = null
    let siblingProjectId: number | null = null
    try {
      const logged = await page.request.post(`/api/tasks/${id}/progress`, { data: { delta: 1 } })
      expect(logged.ok()).toBeTruthy()
      await page.goto('/')
      await expect(page.getByRole('button', { name: 'Now', exact: true })).toBeVisible()
      before = await pressedView(page)
      if (before !== 'Now') await switchView(page, 'Now')

      // A plain task is here, so an empty assertion below cannot pass by the
      // list simply not having rendered. In a project of its own: Show all
      // caps each project group (`project_preview_count`), and the shared
      // user's Inbox holds more than that.
      const project = await page.request.post('/api/projects', {
        data: { name: `Track sibling ${Date.now()}` },
      })
      expect(project.ok()).toBeTruthy()
      siblingProjectId = (await project.json()).data.id as number
      const plainId = await createTask(page, {
        title: 'Plain sibling task',
        project_id: siblingProjectId,
      })
      await page.reload()
      if ((await pressedView(page)) !== 'Now') await switchView(page, 'Now')
      await showAllNow(page)
      await expect(page.locator(`#task-row-${plainId}`)).toBeVisible()
      await expect(page.locator(`#task-row-${id}`)).toHaveCount(0)

      // ...and the panel above the list still has it, with its count.
      const chip = page.locator(`[data-track-chip="${id}"]`)
      await expect(chip).toBeVisible()
      await expect(chip.locator('[data-track-count]')).toHaveAttribute('data-count', '1/3')
    } finally {
      if (before && before !== 'Now') await switchView(page, before)
      if (siblingProjectId !== null) await page.request.delete(`/api/projects/${siblingProjectId}`)
    }
  })
})

test.describe('Undo of a log', () => {
  /**
   * Trent, 2026-11-04 (Daily Walks, 2/day): +1 on the chip, Cmd-Z a second
   * later — the toast said undone, the server was back at 0, the chip stayed
   * at 1. The chip pinned its answer until the task prop "changed", keyed to
   * the prop's count: the undo's refetch brought 0, the same 0 it was pinned
   * against, so the pin held for good. It is keyed to `updated_at` now.
   *
   * The ordering is made, not hoped for: the dashboard's task refetches are
   * held while the +1 and the undo go through (so the prop never shows the
   * 1 between them), then released — they reach the server after the undo.
   */
  test('+1 on a chip, then Cmd-Z: the chip shows 0 again', async ({ authenticatedPage: page }) => {
    const id = await createTask(page, {
      title: 'Probe undo walk',
      progress_target: 2,
      rrule: 'FREQ=DAILY',
    })
    await page.goto('/')
    const chip = page.getByRole('region', { name: 'Quotas' }).locator(`[data-track-chip="${id}"]`)
    const count = chip.locator('[data-track-count]')
    await expect(count).toHaveAttribute('data-count', '0/2')

    const held: Route[] = []
    const hold = (route: Route) => void held.push(route)
    await page.route('**/api/tasks?limit=1000', hold)

    const logged = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith(`/api/tasks/${id}/progress`),
    )
    await chip.click()
    await logged
    await expect(count).toHaveAttribute('data-count', '1/2')

    const undone = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/undo',
    )
    await page.keyboard.press('ControlOrMeta+z')
    expect((await undone).ok()).toBeTruthy()

    await page.unroute('**/api/tasks?limit=1000', hold)
    for (const route of held.splice(0)) await route.continue()
    await expect(count).toHaveAttribute('data-count', '0/2')
    const task = (await (await page.request.get(`/api/tasks/${id}`)).json()).data
    expect(task.progress_current).toBe(0)
  })
})
