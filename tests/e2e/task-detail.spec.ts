import type { Page } from '@playwright/test'
import {
  test,
  expect,
  cmdClickRow,
  showAllNow,
  uniqueTitle,
  waitForPrefsLoaded,
  withPreferences,
} from './fixtures'

async function createTask(
  page: Page,
  title: string,
  extra: Record<string, unknown> = {},
): Promise<number> {
  const res = await page.request.post('/api/tasks', { data: { title, ...extra } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.id as number
}

async function taskField(page: Page, id: number, field: string): Promise<unknown> {
  return (await (await page.request.get(`/api/tasks/${id}`)).json()).data[field]
}

async function taskTitle(page: Page, id: number): Promise<string> {
  return (await taskField(page, id, 'title')) as string
}

/** Sonner's toasts, as opposed to anything else on the page. */
function toasts(page: Page) {
  return page.locator('[data-sonner-toast]')
}

/** Stage a title edit in the task page's panel without saving it. */
async function stageTitle(page: Page, from: string, to: string): Promise<void> {
  await page.getByText(from, { exact: true }).click()
  const titleInput = page.locator('textarea').first()
  await titleInput.fill(to)
  await titleInput.press('Enter')
  await expect(page.getByText(to, { exact: true })).toBeVisible()
}

test.describe('Task detail', () => {
  test('clicking task title navigates to detail page with fields visible', async ({
    authenticatedPage: page,
  }) => {
    // Seeded tasks due later sit behind their projects' folds in Now (the
    // dashboard's default view): lift them.
    await showAllNow(page)
    const taskLink = page.getByRole('link', { name: 'Review PRs' })
    await expect(taskLink).toBeVisible({ timeout: 5000 })
    await taskLink.click()

    // Should navigate to task detail page
    await page.waitForURL(/\/tasks\/\d+/, { timeout: 5000 })

    // Should see the task title (rendered as paragraph in QuickActionPanel)
    await expect(page.getByText('Review PRs')).toBeVisible()

    // In editable mode, QuickActionPanel shows interactive buttons for task fields
    // Verify project button (shows "Work" from seed data) and priority button are visible
    await expect(page.getByRole('button', { name: 'Work' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'High' })).toBeVisible()

    // Navigate back
    await page.goBack()
    await page.waitForURL('/', { timeout: 5000 })
  })

  test('edit title on detail page persists after reload', async ({ authenticatedPage: page }) => {
    // Its own task: renaming a seeded one (it was "Buy groceries") left it
    // renamed for every later spec that reads the seed by title.
    const before = uniqueTitle('Pick up parcel')
    const after = `${before} today`
    const id = await createTask(page, before)
    try {
      await page.goto(`/tasks/${id}`)

      // Click on the title to enter edit mode (rendered as paragraph in QuickActionPanel)
      const titleText = page.getByText(before, { exact: true })
      await expect(titleText).toBeVisible({ timeout: 3000 })
      await titleText.click()

      // The title should become an editable textarea (prominent variant uses textarea)
      const titleInput = page.locator('textarea').first()
      await expect(titleInput).toBeVisible({ timeout: 3000 })

      // Clear and type new title
      await titleInput.fill(after)
      await titleInput.press('Enter')

      // Verify the title shows in the UI (staged but not yet saved)
      await expect(page.getByText(after, { exact: true })).toBeVisible({ timeout: 3000 })

      // Click Save to persist the change, wait for the save toast before reloading
      await page.getByRole('button', { name: 'Save' }).click()
      await expect(page.getByText('Renamed', { exact: false })).toBeVisible({ timeout: 5000 })

      // Reload to verify persistence
      await page.reload()
      await expect(page.getByText(after, { exact: true })).toBeVisible({ timeout: 5000 })
      expect(await taskTitle(page, id)).toBe(after)
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })

  /*
   * Leaving with unsaved edits asks first; "Save" must store the edit BEFORE
   * the page goes, and a save that fails must keep the user (and the edit)
   * on the page.
   */
  test('save-and-leave stores the edit before the next page loads', async ({
    authenticatedPage: page,
  }) => {
    const tLeaveWithSaveProbe = uniqueTitle('Leave-with-save probe')
    const id = await createTask(page, tLeaveWithSaveProbe)
    try {
      await page.goto(`/tasks/${id}`)
      await stageTitle(page, tLeaveWithSaveProbe, `${tLeaveWithSaveProbe}, renamed`)

      await page.getByRole('button', { name: 'Back to dashboard' }).click()
      const dialog = page.getByRole('alertdialog', { name: 'Unsaved Changes' })
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await page.waitForURL('/')

      // Not polled: the page may only leave once the PATCH has landed, so the
      // new title is already stored by the time the dashboard loads.
      expect(await taskTitle(page, id)).toBe(`${tLeaveWithSaveProbe}, renamed`)

      // One toast: the save's own description, carrying Undo — not a second,
      // generic "Changes saved" on top of it.
      await expect(toasts(page)).toHaveCount(1)
      await expect(toasts(page)).toContainText('Renamed')
      await expect(toasts(page).getByRole('button', { name: 'Undo' })).toBeVisible()
      await expect(page.getByText('Changes saved')).toHaveCount(0)
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })

  test('a failed save-and-leave stays on the page with the edit', async ({
    authenticatedPage: page,
  }) => {
    const tFailedSaveProbe = uniqueTitle('Failed-save probe')
    const id = await createTask(page, tFailedSaveProbe)
    try {
      await page.goto(`/tasks/${id}`)
      await stageTitle(page, tFailedSaveProbe, `${tFailedSaveProbe}, renamed`)

      // Refuse the save once.
      await page.route(`**/api/tasks/${id}`, (route) =>
        route.request().method() === 'PATCH'
          ? route.fulfill({
              status: 500,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'The server said no', code: 'INTERNAL_ERROR' }),
            })
          : route.fallback(),
      )

      await page.getByRole('button', { name: 'Back to dashboard' }).click()
      const dialog = page.getByRole('alertdialog', { name: 'Unsaved Changes' })
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()

      await expect(page.getByText('The server said no')).toBeVisible()
      await expect(dialog).toHaveCount(0)
      await expect(toasts(page)).toHaveCount(1)
      expect(await taskTitle(page, id)).toBe(tFailedSaveProbe)

      // Still here, edit still staged: the panel's own Save now stores it.
      await page.unroute(`**/api/tasks/${id}`)
      await expect(page).toHaveURL(`/tasks/${id}`)
      await expect(page.getByText(`${tFailedSaveProbe}, renamed`, { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect.poll(() => taskTitle(page, id)).toBe(`${tFailedSaveProbe}, renamed`)
      await expect(page).toHaveURL(`/tasks/${id}`)
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })

  test('a save the editor declines stays on the page and says why', async ({
    authenticatedPage: page,
  }) => {
    const tDeclinedSaveProbe = uniqueTitle('Declined-save probe')
    // A quota's editor refuses a target outside 1..1000: nothing is sent, so
    // leaving must neither claim a save nor go.
    const id = await createTask(page, tDeclinedSaveProbe, {
      progress_target: 2,
      rrule: 'FREQ=WEEKLY',
    })
    try {
      await page.goto(`/tasks/${id}`)
      await expect(page.getByRole('heading', { name: 'Quota' })).toBeVisible()
      await page.getByLabel('Times per period').fill('0')
      const why = page.getByText('A target is a whole number from 1 to 1000.')
      await expect(why).toBeVisible()

      let patched = false
      page.on('request', (r) => {
        if (r.method() === 'PATCH' && r.url().includes(`/api/tasks/${id}`)) patched = true
      })

      await page.getByRole('button', { name: 'Back to quotas' }).click()
      const dialog = page.getByRole('alertdialog', { name: 'Unsaved Changes' })
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog).toHaveCount(0)

      await expect(page).toHaveURL(`/tasks/${id}`)
      await expect(why).toBeVisible()
      await expect(page.getByLabel('Times per period')).toHaveValue('0')
      await expect(toasts(page)).toHaveCount(0)
      expect(patched).toBe(false)
      expect(await taskField(page, id, 'progress_target')).toBe(2)
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })
})

test.describe('Task detail: every time', () => {
  // Every-time mode on the task page (editor PR 4c): its Save stays on the
  // page and comes back to this one; a changed schedule left unsaved is an
  // unsaved edit like any other, and save-and-leave stores it.
  test('every time: Save returns to this one; save-and-leave stores a changed schedule', async ({
    authenticatedPage: page,
  }) => {
    const tEveryTimePageProbe = uniqueTitle('Every-time page probe')
    const id = await createTask(page, tEveryTimePageProbe, {
      rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=16;BYMINUTE=0',
    })
    try {
      await page.goto(`/tasks/${id}`)
      const link = page.locator('[data-quick-panel-repeat-link]')
      await link.click()
      let region = page.getByRole('region', { name: 'Editing every time' })
      await region.getByRole('button', { name: 'Saturday' }).click()
      await region.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(region).toHaveCount(0)
      await expect(page).toHaveURL(`/tasks/${id}`)
      await expect(link).toContainText('F, Sa at 4:00 PM')
      expect(await taskField(page, id, 'rrule')).toBe(
        'FREQ=WEEKLY;BYDAY=FR,SA;BYHOUR=16;BYMINUTE=0',
      )

      await link.click()
      region = page.getByRole('region', { name: 'Editing every time' })
      await region.getByRole('button', { name: 'Sunday' }).click()
      await page.getByRole('button', { name: 'Back to dashboard' }).click()
      const dialog = page.getByRole('alertdialog', { name: 'Unsaved Changes' })
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await page.waitForURL('/')
      expect(await taskField(page, id, 'rrule')).toBe(
        'FREQ=WEEKLY;BYDAY=FR,SA,SU;BYHOUR=16;BYMINUTE=0',
      )
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })
})

/**
 * The page's Cancel (Trent, 2026-11-10: "Cancel does nothing right now"). It
 * drops the staged edits and leaves the way the back arrow does — the
 * dashboard for a task, whether the page was reached from the dashboard's
 * select bar or straight from a link or a push. Reset and Save stay.
 */
test.describe('Task detail: Cancel leaves', () => {
  const sheet = (page: Page) => page.locator('[data-selection-sheet]')

  test('select → Details → Cancel drops the edit and lands on the dashboard', async ({
    authenticatedPage: page,
  }) => {
    const title = uniqueTitle('Cancel from details')
    const id = await createTask(page, title, { priority: 1 })
    try {
      await withPreferences(page, { default_grouping: 'unified' }, async () => {
        const row = page.locator(`#task-row-${id}`)
        await waitForPrefsLoaded(page, () => page.goto('/'), row)
        await cmdClickRow(row)
        await sheet(page).getByRole('button', { name: 'Details', exact: true }).click()
        await page.waitForURL(`/tasks/${id}`)

        await stageTitle(page, title, `${title} (edited)`)
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()

        // No "unsaved changes" question: Cancel is the discard.
        await page.waitForURL('/')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await expect(row).toBeVisible()
        expect(await taskTitle(page, id)).toBe(title)
      })
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })

  test('opened straight from a link, Cancel lands on the dashboard', async ({
    authenticatedPage: page,
  }) => {
    const title = uniqueTitle('Cancel from a link')
    const id = await createTask(page, title)
    try {
      await page.goto(`/tasks/${id}`)
      await expect(page.getByText(title, { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await page.waitForURL('/')
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })

  test('Reset and Save stay on the page', async ({ authenticatedPage: page }) => {
    const title = uniqueTitle('Reset and save stay')
    const id = await createTask(page, title)
    try {
      await page.goto(`/tasks/${id}`)
      await stageTitle(page, title, `${title} (reset)`)
      await page.getByRole('button', { name: 'Reset', exact: true }).click()
      await expect(page.getByText(title, { exact: true })).toBeVisible()
      expect(new URL(page.url()).pathname).toBe(`/tasks/${id}`)

      await stageTitle(page, title, `${title} (saved)`)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect.poll(() => taskTitle(page, id)).toBe(`${title} (saved)`)
      expect(new URL(page.url()).pathname).toBe(`/tasks/${id}`)
      await expect(page.getByText(`${title} (saved)`, { exact: true })).toBeVisible()
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })
})
