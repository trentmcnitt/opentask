/**
 * The settings pieces of the 2026-10-10 task-model redesign:
 *
 * 1. Settings → Default snooze offers "Next period", it reads back after a
 *    reload, and a row's snooze tap on an overdue task then goes to the start
 *    of the next period (not +1 hour).
 * 2. Settings → Projects: a project's description, added with a live
 *    character count, saved, shown under the name after a reload, and cleared.
 *
 * The AI-context staleness nudge's left-bar test moved to
 * process-nav-and-ai-context.spec.ts (2026-10-14): the link is gone, and the
 * nudge now lives in Settings › AI.
 *
 * The E2E database is shared by every spec, so each test puts back what it
 * changed.
 */
import { computeSnoozeTime } from '@/lib/snooze'
import {
  test,
  expect,
  uniqueTitle,
  setPreferencesForTest,
  waitForPreferenceSave,
  waitForPrefsLoaded,
  mostRecent,
  pinClocks,
  serverDayStart,
  testNow,
} from './fixtures'

test.use({ viewport: { width: 1280, height: 900 } })

/**
 * Two pins (E2E-8b): one with a period still to start today (10:30 → the next
 * one), one with none left (22:30 → the top of the next hour, spec amendment
 * 17). The browser's Date is FIXED at the pin, so the tap's time is the app's
 * own `computeSnoozeTime('next_period', …, pin)` exactly — no hand mirror, no
 * "either side of the tap".
 */
for (const [hour, minute] of [
  [10, 30],
  [22, 30],
] as const) {
  test(`Default snooze "Next period": saved, read back, and used by a row tap (pinned ${hour}:${minute})`, async ({
    authenticatedPage: page,
  }) => {
    const pin = mostRecent(hour, minute)
    await pinClocks(page, pin, { browser: 'fixed' })
    const prefs = (await (await page.request.get('/api/user/preferences')).json()).data
    // Put back when the test ends, however it ends.
    await setPreferencesForTest(page, { default_snooze_option: prefs.default_snooze_option })
    const slots = (await (await page.request.get('/api/time-slots')).json()).data.time_slots as {
      start_time: string
    }[]
    expect(slots.length).toBeGreaterThan(0)
    // The seeded user's zone (tests/e2e/globalSetup.ts).
    const timezone = process.env.E2E_TZ || 'America/Chicago'

    const title = uniqueTitle('Next period tap')
    const created = await page.request.post('/api/tasks', {
      data: {
        title,
        priority: 1,
        due_at: new Date(testNow().getTime() - 2 * 60 * 60 * 1000).toISOString(),
      },
    })
    expect(created.ok()).toBe(true)
    const id = (await created.json()).data.id as number

    try {
      await page.goto('/settings')
      const select = page.getByRole('combobox', { name: 'Default defer' })
      await expect(select).toHaveValue(prefs.default_snooze_option)
      await expect(select.locator('option', { hasText: 'Next period' })).toHaveCount(1)

      const saved = waitForPreferenceSave(page, 'default_snooze_option')
      await select.selectOption('next_period')
      expect((await saved).ok()).toBe(true)
      await page.reload()
      await expect(select).toHaveValue('next_period')

      // The row's snooze tap on an overdue task: one tap, no menu, to the next period.
      const row = page.locator(`#task-row-${id}`)
      await waitForPrefsLoaded(page, () => page.goto('/'), row)
      await row.hover()
      const sent = page.waitForRequest(
        (r) => r.method() === 'POST' && r.url().endsWith(`/api/tasks/${id}/snooze`),
      )
      await row.getByRole('button', { name: `Defer "${title}"` }).click()
      const until = (JSON.parse((await sent).postData() ?? '{}') as { until: string }).until
      expect(new Date(until).toISOString()).toBe(
        computeSnoozeTime(
          'next_period',
          timezone,
          prefs.morning_time,
          await serverDayStart(page),
          slots,
          pin.toJSDate(),
        ),
      )
    } finally {
      await page.request.delete(`/api/tasks/${id}`)
    }
  })
}

test('Project description: add with a live count, read back, clear', async ({
  authenticatedPage: page,
}) => {
  const name = uniqueTitle('Described')
  const created = await page.request.post('/api/projects', { data: { name } })
  expect(created.ok()).toBe(true)
  const id = (await created.json()).data.id as number

  try {
    await page.goto('/settings')
    const row = page.locator(`[data-project-row="${id}"]`)
    await expect(row).toBeVisible()
    await row.hover()
    await row.getByRole('button', { name: 'Add description' }).click()

    const field = row.getByRole('textbox', { name: `Description of ${name}` })
    await expect(field).toBeFocused()
    await expect(field).toHaveAttribute('maxlength', '280')
    const count = row.locator('[data-project-description-count]')
    await expect(count).toHaveText('0/280')
    const text = 'Client work for Acme: calls, invoices, deliverables'
    await field.fill(text)
    await expect(count).toHaveText(`${text.length}/280`)

    const patched = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/projects/${id}`),
    )
    await row.getByRole('button', { name: 'Save' }).click()
    expect((await patched).ok()).toBe(true)

    await page.reload()
    const shown = row.getByRole('button', { name: `Edit description: ${text}` })
    await expect(shown).toBeVisible()
    expect((await (await page.request.get(`/api/projects/${id}`)).json()).data.description).toBe(
      text,
    )

    // Emptying the field clears it.
    await shown.click()
    await field.fill('')
    const cleared = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/projects/${id}`),
    )
    await row.getByRole('button', { name: 'Save' }).click()
    expect((await cleared).ok()).toBe(true)
    await expect(shown).toHaveCount(0)
    expect(
      (await (await page.request.get(`/api/projects/${id}`)).json()).data.description,
    ).toBeNull()
  } finally {
    await page.request.delete(`/api/projects/${id}`)
  }
})
