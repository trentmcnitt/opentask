import { test, expect, waitForPrefsLoaded, waitForTaskCreate } from './fixtures'

/**
 * AI feature E2E tests.
 *
 * E2E tests run without OPENTASK_AI_ENABLED set, so AI is fully disabled.
 * These tests verify graceful degradation: the app works normally and
 * AI-dependent UI elements don't render.
 */
test.describe('AI features (disabled)', () => {
  test('AI Status menu item is hidden when AI is disabled', async ({ authenticatedPage: page }) => {
    // Open the hamburger menu
    await page.getByRole('button', { name: 'Menu' }).click()

    // Settings menu item should be visible (confirms menu opened)
    await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeVisible()

    // AI Status menu item should NOT render when AI is disabled
    await expect(page.getByRole('menuitem', { name: 'AI Status' })).not.toBeVisible()
  })

  test('AI control does not render when AI is disabled', async ({ authenticatedPage: page }) => {
    // Reload and wait until the preferences read has landed with the rows in:
    // the control is drawn from it (`ai_available`), so a check before it
    // would pass on any build. (It used to look for "tasks highlighted", a
    // label the app no longer has anywhere.)
    await waitForPrefsLoaded(
      page,
      () => page.reload(),
      page.locator('[id^="task-row-"], .text-4xl').first(),
    )
    await expect(page.getByRole('button', { name: 'AI settings' })).toHaveCount(0)
  })

  test('task creation works normally without AI enrichment', async ({
    authenticatedPage: page,
  }) => {
    const taskTitle = `E2E test task ${Date.now()}`

    // Use the quick-add input to create a task
    const quickAddInput = page.getByRole('textbox', { name: 'Quick add task' })
    await expect(quickAddInput).toBeVisible({ timeout: 5000 })
    await quickAddInput.fill(taskTitle)
    const created = waitForTaskCreate(page)
    await quickAddInput.press('Enter')
    const id = (await (await created).json()).data.id as number

    try {
      // The new task is listed in the Just now card, and the card's tap shows
      // its real row (the title link). An undated task isn't relevant now, so
      // in Now the row starts behind its project's "+ N more" fold.
      const entry = page.locator('[data-just-added-card]').getByText(taskTitle)
      await expect(entry).toBeVisible({ timeout: 10000 })
      await entry.click()
      await expect(page.getByRole('link', { name: taskTitle })).toBeVisible()
    } finally {
      // Trashed, not left for later specs (see quick-add.spec.ts).
      await page.request.delete(`/api/tasks/${id}`)
    }
  })
})
