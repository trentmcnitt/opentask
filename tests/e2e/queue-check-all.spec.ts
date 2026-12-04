/**
 * CHECK ALL ON THE TASK QUEUE CARD (RULE SEL-CHECK-ALL, 2026-12-04): with
 * Select on, the actions line reads "N of M · Check all" beside the Select
 * pill; Check all picks every waiting row of the page, then reads "Uncheck
 * all". Invented titles; every task trashed in `finally`.
 */
import path from 'path'
import Database from 'better-sqlite3'
import { test, expect, uniqueTitle } from './fixtures'
import type { Page } from '@playwright/test'

/** A settled `days` one-off made two days ago: it waits in today's Days segment. */
async function daysTask(page: Page, title: string): Promise<number> {
  const res = await page.request.post('/api/tasks', { data: { title, horizon: 'days' } })
  const id = (await res.json()).data.id as number
  const db = new Database(path.join(process.cwd(), 'data', 'test-e2e.db'))
  try {
    db.prepare(
      `UPDATE tasks SET new_ended_at = created_at, created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-2 day') WHERE id = ?`,
    ).run(id)
  } finally {
    db.close()
  }
  return id
}

test.use({ viewport: { width: 390, height: 844 } })

test('the queue card: Select, then Check all picks the page’s waiting rows; Uncheck all none', async ({
  authenticatedPage: page,
}) => {
  const ids = [
    await daysTask(page, uniqueTitle('QC one')),
    await daysTask(page, uniqueTitle('QC two')),
  ]
  try {
    await page.goto('/')
    const card = page.locator('[data-tasks-panel]')
    await expect(card.locator(`[data-segment-task="${ids[0]}"]`)).toBeVisible()
    await card.locator('[data-queue-select-toggle]:visible').click()
    const line = card.locator('[data-check-all-line]:visible')
    const total = Number((await line.innerText()).match(/of (\d+)/)![1])
    expect(total).toBeGreaterThanOrEqual(2)
    await expect(line).toHaveText(`0 of ${total}·Check all`)
    await line.getByRole('button', { name: 'Check all' }).click()
    await expect(page.locator('[data-queue-selection-bar]')).toContainText(`${total} selected`)
    await expect(line).toHaveText(`${total} of ${total}·Uncheck all`)
    await line.getByRole('button', { name: 'Uncheck all' }).click()
    await expect(line).toHaveText(`0 of ${total}·Check all`)
  } finally {
    await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
  }
})
