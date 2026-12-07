import { test, expect, showAllNow, uniqueTitle, waitForTaskCreate } from './fixtures'

test.describe('Search', () => {
  test('search filters task list, clear restores it', async ({ authenticatedPage: page }) => {
    // Seeded tasks due later sit behind their projects' folds in Now (the
    // dashboard's default view): lift them.
    await showAllNow(page)
    // Verify initial tasks are visible
    await expect(page.getByText('Morning routine')).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('Review PRs')).toBeVisible()

    // The search input is already visible (textbox "Search tasks")
    const searchInput = page.getByRole('textbox', { name: 'Search tasks' })
    await expect(searchInput).toBeVisible({ timeout: 3000 })

    // Search for "standup" — matches "Weekly standup" which no other test mutates
    await searchInput.fill('standup')

    // Wait for debounce and results
    await expect(page.getByText(/result/i)).toBeVisible({ timeout: 5000 })

    // Should see Weekly standup
    await expect(page.getByText('Weekly standup')).toBeVisible()

    // Clear search via the clear button
    const clearBtn = page.getByRole('button', { name: /clear search/i })
    if (await clearBtn.isVisible()) {
      await clearBtn.click()
    } else {
      // Fallback: clear the input manually
      await searchInput.fill('')
    }

    // Should see other tasks again after clearing
    await expect(page.getByText('Review PRs')).toBeVisible({ timeout: 5000 })
  })

  /**
   * Regression: search hits used to be rendered from their own fetched copy,
   * so acting on one never touched the list you were looking at. Completing a
   * task from the results left it sitting there until the query was re-run.
   * These two assert the results are a live view of the task list — without
   * re-searching.
   */
  test('completing a task from the results removes it without re-searching', async ({
    authenticatedPage: page,
  }) => {
    // Create the subject rather than borrowing a seeded task: this test
    // completes it, and every spec here shares one database. The search word
    // is unique too, so a retried attempt never finds the last one's task, and
    // the task is trashed afterwards whatever happens.
    const word = uniqueTitle('Zarquon')
    const title = `${word} search subject`
    let id: number | null = null
    try {
      const quickAdd = page.getByRole('textbox', { name: 'Quick add task' })
      await expect(quickAdd).toBeVisible({ timeout: 5000 })
      await quickAdd.fill(title)
      // Armed before the Enter, and the id taken at once, so `finally` can always trash it.
      const posted = waitForTaskCreate(page)
      await quickAdd.press('Enter')
      id = (await (await posted).json()).data.id as number
      // It landed (the Just added card names it). Its real row may sit past its
      // project group's "Show all" cap in All; the search below brings it up.
      await expect(page.locator('[data-just-added-card]').getByText(title)).toBeVisible({
        timeout: 5000,
      })

      const searchInput = page.getByRole('textbox', { name: 'Search tasks' })
      await searchInput.fill(word)
      await expect(page.getByText(`1 result for “${word}”`)).toBeVisible({ timeout: 5000 })

      await page.getByRole('button', { name: `Mark "${title}" as done` }).click()

      // The query is still active — the row and the count both update in place
      await expect(page.getByText(`0 results for “${word}”`)).toBeVisible({ timeout: 5000 })
      await expect(page.getByText(title)).toHaveCount(0)
      await expect(searchInput).toHaveValue(word)
    } finally {
      if (id !== null) await page.request.post('/api/tasks/bulk/delete', { data: { ids: [id] } })
    }
  })

  /**
   * Regression: the delete handlers used to trim the hit set as well as the
   * task list, so Undo put the task back in `tasks` but its id was gone from
   * the results and it never came back until the query was re-run. The hit
   * set is now left alone — rows render out of `tasks`, so a deleted hit
   * drops out by itself and an undone one returns by itself.
   */
  test('undoing a delete from the results puts the task back in them', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const word = uniqueTitle('Blorptastic')
    const title = `${word} search subject`
    const created = await page.request.post('/api/tasks', { data: { title } })
    expect(created.ok()).toBeTruthy()
    const id = (await created.json()).data.id as number

    try {
      await page.reload()
      const searchInput = page.getByRole('textbox', { name: 'Search tasks' })
      await expect(searchInput).toBeVisible({ timeout: 5000 })
      await searchInput.fill(word)
      const oneResult = page.getByText(`1 result for “${word}”`)
      const noResults = page.getByText(`0 results for “${word}”`)
      await expect(oneResult).toBeVisible({ timeout: 5000 })

      // Both delete paths used to trim the hit set: the single-task one
      // (keyboard focus + Delete) and the bulk one (a selection + Delete).
      // A click in the row's padding (clear of the title link, which
      // navigates) gives it keyboard focus without selecting it.
      const paths = [
        { name: 'single', select: [] as string[], toast: 'Task moved to trash' },
        { name: 'bulk', select: ['Space'], toast: '1 task deleted' },
      ]
      for (const path of paths) {
        const row = page.locator(`#task-row-${id}`)
        await row.click({ position: { x: 4, y: 4 } })
        await expect(row).toBeFocused()
        for (const key of path.select) await page.keyboard.press(key)
        await page.keyboard.press('Delete')
        await expect(noResults, `${path.name} delete`).toBeVisible({ timeout: 5000 })
        await expect(row).toHaveCount(0)

        await page
          .locator('[data-sonner-toast]')
          .filter({ hasText: path.toast })
          .getByRole('button', { name: 'Undo' })
          .click()

        // Back, with the query still active and never re-run.
        await expect(oneResult, `${path.name} undo`).toBeVisible({ timeout: 5000 })
        await expect(page.locator(`#task-row-${id}`)).toBeVisible()
        await expect(searchInput).toHaveValue(word)
      }
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })

  test('advancing a recurring task from the results keeps it in the list', async ({
    authenticatedPage: page,
  }) => {
    // Negative control for the test above: rendering the results out of the
    // live task list must not drop a row that is still there, only one that
    // genuinely left. "Weekly standup" is used by no other spec.
    const searchInput = page.getByRole('textbox', { name: 'Search tasks' })
    await expect(searchInput).toBeVisible({ timeout: 3000 })

    await searchInput.fill('standup')
    await expect(page.getByText('1 result for “standup”')).toBeVisible({ timeout: 5000 })

    await page.getByRole('button', { name: 'Advance "Weekly standup" to next occurrence' }).click()

    await expect(page.getByText(/advanced/i)).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('1 result for “standup”')).toBeVisible()
    await expect(page.getByText('Weekly standup')).toBeVisible()
  })
})
