/**
 * Helpers the quota specs share (quota-panel, quota-chip-move, quotas-page:
 * one file, track.spec.ts, until 2026-12-07).
 */
import { expect, holdUntil } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * Tasks made by the running test, deleted by each spec's `afterEach`
 * (`cleanUpMadeTasks`) — and deliberately NOT by a `finally` inside the
 * test body.
 *
 * A body-level `finally` shares the test's own timeout. When the body times
 * out that budget is already spent, so the cleanup's first API call rejects
 * immediately and every row it was meant to remove survives into the retry.
 * Playwright gives hooks a separate budget once the test function has
 * finished, so an `afterEach` still runs. This is not a tolerance: it is the
 * difference between a cleanup that runs and one that provably cannot.
 *
 * What the old shape cost (2026-09-21): a quota-range test, then in
 * track.spec.ts, timed out on a slow CI runner, leaked its two probe quotas
 * into the shared E2E database, and both retries then failed on the
 * leftovers rather than on the thing under test — four red CI runs whose
 * retries were never diagnostic.
 */
const madeByThisTest: number[] = []
export function cleanUpLater(...ids: number[]): void {
  madeByThisTest.push(...ids)
}

export async function createTask(page: Page, body: Record<string, unknown>): Promise<number> {
  const res = await page.request.post('/api/tasks', { data: body })
  expect(res.ok()).toBeTruthy()
  const json = await res.json()
  const id = json.data.id as number
  cleanUpLater(id)
  return id
}

/** Each quota spec's `afterEach`: delete what the test made (see above). */
export async function cleanUpMadeTasks(page: Page): Promise<void> {
  // `splice` rather than a re-assignment: the list must be empty for the next
  // test even if a delete throws part-way through.
  const ids = madeByThisTest.splice(0)
  // Already-trashed rows answer 400 ("Task is already in trash"), which is the
  // normal case for anything the test deleted through the UI. Cleanup asserts
  // nothing; it only has to leave the database as it found it.
  for (const id of ids) await page.request.delete(`/api/tasks/${id}`)
}

/**
 * Into a chip's bubble — the trailing click is never a +1. On the dashboard a
 * press and hold opens it; on /quotas the hold SELECTS the chip (2026-10-16,
 * `useQuotaChipSelection`) and the bubble is the selection bar's Details.
 *
 * The hold lasts until the bubble (or the selection) shows, so neither may be
 * showing before it: close a bubble first, or the hold would end at once as a
 * tap.
 */
export async function holdChipOpen(page: Page, chip: ReturnType<Page['locator']>) {
  const pop = page.locator('[data-track-popover]')
  await expect(pop, 'a bubble is still open before the hold').toHaveCount(0)
  if (new URL(page.url()).pathname === '/quotas') {
    await expect(chip).not.toHaveAttribute('data-track-chip-selected')
    await holdUntil(chip, () => expect(chip).toHaveAttribute('data-track-chip-selected', ''))
    await page
      .locator('[data-quota-selection-bar]')
      .getByRole('button', { name: 'Details', exact: true })
      .click()
  } else {
    await holdUntil(chip, () => expect(pop).toBeVisible())
  }
  await expect(pop).toBeVisible()
  return pop
}
