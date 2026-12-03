/**
 * THE DEFER FLOW (Trent, 2026-12-01, on his phone): the Defer button → hold →
 * Custom… → "Defer until…".
 *
 * - The time fields (`NumberBox`): a tap selects the value; the box may be
 *   empty while typing; an empty or out-of-range box goes back to its value
 *   on blur; Enter commits.
 * - The periods: drawn from the dashboard's own, so the menu's "Next period"
 *   and the picker's period row are there at once, however slow
 *   /api/time-slots is.
 * - The press: the row moves and the selection clears at once, before the
 *   server answers (the pending overlay); the toast waits for the answer.
 *
 * The seeded user at 375. The Defer button acts on a SELECTION here, so only
 * this spec's own task ever moves. Unique titles; trashed in `finally`.
 */
import { DateTime } from 'luxon'
import { test, expect, cmdClickRow, showAllNow, uniqueTitle } from './fixtures'
import type { Page } from '@playwright/test'

const TZ = process.env.E2E_TZ || 'America/Chicago'

async function createOverdue(page: Page): Promise<number> {
  const due = DateTime.now().setZone(TZ).minus({ hours: 2 }).startOf('minute')
  const res = await page.request.post('/api/tasks', {
    data: { title: uniqueTitle('DF task'), due_at: due.toUTC().toISO() },
  })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.id as number
}

async function trash(page: Page, ids: number[]) {
  if (ids.length) await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
}

/** Select the row and open the Defer button's hold menu. */
async function holdDefer(page: Page, id: number) {
  await page.goto('/')
  await showAllNow(page)
  await cmdClickRow(page.locator(`#task-row-${id}`))
  await expect(page.locator('[data-selection-sheet]')).toContainText('1 selected')
  const fab = page.locator('[data-snooze-all-fab]')
  await expect(fab).toHaveAccessibleName(/^Defer 1 selected/)
  // The menu a hold opens; a right-click opens the same one
  // (snooze-all.spec.ts covers the hold itself).
  await fab.click({ button: 'right' })
  await expect(page.getByRole('button', { name: 'Custom...' })).toBeVisible()
}

async function openCustom(page: Page) {
  await page.getByRole('button', { name: 'Custom...' }).click()
  const dialog = page.getByRole('dialog', { name: 'Defer until...' })
  await expect(dialog).toBeVisible()
  return dialog
}

test.use({ viewport: { width: 375, height: 812 } })

test('the time fields: a tap selects, empty while typing, back on blur', async ({
  authenticatedPage: page,
}) => {
  const ids = [await createOverdue(page)]
  try {
    await holdDefer(page, ids[0])
    const dialog = await openCustom(page)
    const hour = dialog.getByLabel('Hour')
    const minute = dialog.getByLabel('Minute')
    const startMinute = await minute.inputValue()

    // A tap selects the whole value, so a digit replaces it.
    await hour.click()
    const selected = await hour.evaluate((el) => {
      const input = el as HTMLInputElement
      return input.selectionStart === 0 && input.selectionEnd === input.value.length
    })
    expect(selected, 'the hour is selected on focus').toBe(true)
    await page.keyboard.type('7')
    await expect(hour).toHaveValue('7')

    // Backspace leaves the box empty while it has focus…
    await minute.click()
    await page.keyboard.press('Backspace')
    await expect(minute).toHaveValue('')
    // …and an empty box goes back to its value on blur.
    await hour.click()
    await expect(minute).toHaveValue(startMinute)
    await expect(hour).toHaveValue('7')

    // Out of range goes back too; Enter commits.
    await minute.click()
    await page.keyboard.type('75')
    await page.keyboard.press('Enter')
    await expect(minute).toHaveValue(startMinute)
    await minute.click()
    await page.keyboard.type('5')
    await page.keyboard.press('Enter')
    await expect(minute).toHaveValue('05')
  } finally {
    await trash(page, ids)
  }
})

test('the periods are there at once, however slow /api/time-slots is', async ({
  authenticatedPage: page,
}) => {
  const ids = [await createOverdue(page)]
  try {
    const slots = (await (await page.request.get('/api/time-slots')).json()).data.time_slots
    expect(slots.length).toBeGreaterThan(1)
    // A fetch that never answers while the test runs.
    await page.route('**/api/time-slots', () => {})
    await holdDefer(page, ids[0])
    await expect(page.getByText(/^Next period · /)).toBeVisible()
    const dialog = await openCustom(page)
    const periods = dialog.locator('[data-picker-periods]')
    for (const slot of slots) {
      await expect(
        periods.getByRole('button', { name: new RegExp(`^${slot.label}\\b`) }),
      ).toHaveCount(1)
    }
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await trash(page, ids)
  }
})

test('Defer moves the row and clears the selection before the server answers', async ({
  authenticatedPage: page,
}) => {
  const ids = [await createOverdue(page)]
  try {
    await holdDefer(page, ids[0])
    const dialog = await openCustom(page)
    const row = page.locator(`#task-row-${ids[0]}`)
    const before = await row.innerText()
    // The server answers only once the test says so.
    let answer: () => void = () => {}
    const answered = new Promise<void>((resolve) => (answer = resolve))
    await page.route('**/api/tasks/bulk/snooze', async (route) => {
      await answered
      await route.continue()
    })
    await dialog.getByRole('button', { name: 'Defer', exact: true }).click()
    // At once: the selection is gone and the row shows its new target.
    await expect(page.locator('[data-selection-sheet]')).toBeHidden()
    await expect.poll(() => row.innerText()).not.toBe(before)
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    answer()
    await expect(page.locator('[data-sonner-toast]').first()).toBeVisible()
    const task = (await (await page.request.get(`/api/tasks/${ids[0]}`)).json()).data
    expect(Date.parse(task.due_at)).toBeGreaterThan(Date.now())
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await trash(page, ids)
  }
})
