/**
 * The header's snooze-all clock (desktop). A plain tap sends every overdue
 * task to the NEXT PERIOD by default — the next time slot to start — and a
 * setting flips it back to the default snooze option (Trent, 2026-09-22: "I
 * want the default bulk snooze... to default to next period. Add a settings
 * item to toggle that").
 *
 * A tap snoozes EVERY overdue task the shared test user has, seeded ones
 * other specs rely on included, so each tap is taken back with the toast's
 * Undo before the test moves on.
 */
import { test, expect, mostRecent, pinClocks, serverDayStart, testNow } from './fixtures'
import type { Page } from '@playwright/test'
import { DateTime } from 'luxon'
import { computeSnoozeTime } from '@/lib/snooze'
import { nextPeriodStart } from '@/lib/time-slot-assign'

const TEST_TZ = process.env.E2E_TZ || 'America/Chicago'

async function setBulkDefault(page: Page, value: 'next_period' | 'default_option') {
  const res = await page.request.patch('/api/user/preferences', {
    data: { bulk_snooze_default: value },
  })
  expect(res.ok()).toBeTruthy()
}

async function slotsOf(page: Page): Promise<{ start_time: string }[]> {
  return (await (await page.request.get('/api/time-slots')).json()).data.time_slots
}

async function dueMillis(page: Page, id: number): Promise<number> {
  const task = (await (await page.request.get(`/api/tasks/${id}`)).json()).data
  return DateTime.fromISO(task.due_at).toMillis()
}

/** Tap the clock, wait for the sweep to land, and return its toast. */
async function tapClock(page: Page) {
  const done = page.waitForResponse(
    (r) => r.url().endsWith('/api/tasks/bulk/snooze') && r.request().method() === 'POST',
  )
  // The top bar's clock — the snooze FAB carries the same label from `md` up.
  await page
    .locator('header')
    .getByRole('button', { name: /hold for options/ })
    .click()
  expect((await done).ok()).toBeTruthy()
  return page.locator('[data-sonner-toast]').filter({ hasText: /^Deferred \d+ / })
}

test.describe('Snooze-all clock', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  // Two pins (E2E-8b): 10:30, with periods still to come today, and 21:30,
  // after the last one has begun (the next period is tomorrow's first). The
  // browser's Date is FIXED at the pin, so the times the tap sends are the
  // app's own `nextPeriodStart` / `computeSnoozeTime` at the pin, exactly —
  // no hand mirror, and no two-hour window for the flipped default.
  for (const [hour, minute] of [
    [10, 30],
    [21, 30],
  ] as const) {
    test(`a tap goes to the next period; the setting flips it to the default snooze (pinned ${hour}:${minute})`, async ({
      authenticatedPage: page,
    }) => {
      const pin = mostRecent(hour, minute, TEST_TZ)
      await pinClocks(page, pin, { browser: 'fixed' })
      const slots = await slotsOf(page)
      const prefs = (await (await page.request.get('/api/user/preferences')).json()).data
      const res = await page.request.post('/api/tasks', {
        data: {
          title: 'Snooze-all clock probe',
          priority: 1,
          due_at: pin.minus({ hours: 2 }).toUTC().toISO(),
        },
      })
      expect(res.ok()).toBeTruthy()
      const id = (await res.json()).data.id as number

      try {
        // Default: the next period.
        await setBulkDefault(page, 'next_period')
        await page.goto('/')
        let toast = await tapClock(page)
        await expect(toast).toBeVisible()
        expect(await dueMillis(page, id)).toBe(
          Date.parse(nextPeriodStart(slots, TEST_TZ, pin.toJSDate())!),
        )
        await toast.getByRole('button', { name: 'Undo' }).click()
        await expect.poll(() => dueMillis(page, id)).toBeLessThan(testNow().getTime())

        // Flipped: the user's default snooze option, as the app computes it.
        await setBulkDefault(page, 'default_option')
        await page.reload()
        toast = await tapClock(page)
        await expect(toast).toBeVisible()
        expect(await dueMillis(page, id)).toBe(
          Date.parse(
            computeSnoozeTime(
              prefs.default_snooze_option,
              TEST_TZ,
              prefs.morning_time,
              await serverDayStart(page),
              slots,
              pin.toJSDate(),
            ),
          ),
        )
        await toast.getByRole('button', { name: 'Undo' }).click()
        await expect.poll(() => dueMillis(page, id)).toBeLessThan(testNow().getTime())
      } finally {
        await setBulkDefault(page, 'next_period')
        await page.request.delete(`/api/tasks/${id}`)
      }
    })
  }

  // The snooze FAB is on desktop too (Trent, 2026-09-28). Opening its menu
  // snoozes nothing, so the shared user's tasks are left alone.
  test('the FAB opens its options on a right-click or a mouse hold', async ({
    authenticatedPage: page,
  }) => {
    const fab = page.locator('[data-snooze-all-fab]')
    const menu = page.getByRole('menu', { name: 'Defer options' })
    // Opening the menu must never snooze anything, release included.
    const snoozes: string[] = []
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('/api/tasks/bulk/')) snoozes.push(r.url())
    })
    await expect(fab).toBeVisible()
    await expect(fab).toHaveCSS('cursor', 'pointer')

    await fab.click({ button: 'right' })
    await expect(menu).toBeVisible()
    // The FAB is in the bottom corner, so the menu opens upward, on screen.
    const box = (await menu.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height)
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()

    // Held past the 400ms long-press, released with the menu already open.
    await fab.hover()
    await page.mouse.down()
    await expect(menu).toBeVisible()
    await page.mouse.up()
    await expect(menu).toBeVisible()
    // A request would be sent on the release itself; let the page settle
    // on the open menu before counting.
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    expect(snoozes).toEqual([])
  })

  // The top-bar clock and the FAB are one component (`SnoozeOverdueTrigger`):
  // the clock opens its menu on a right-click too, and its corner badge says
  // where a plain press goes — "Next" under the default next-period setting,
  // the snooze option otherwise. Nothing here snoozes anything.
  test('the top-bar clock opens its options on a right-click, and its badge follows the setting', async ({
    authenticatedPage: page,
  }) => {
    const clock = page.locator('header').getByRole('button', { name: /hold for options/ })
    const badge = clock.locator('[data-snooze-default-label]')
    const menu = page.getByRole('menu', { name: 'Defer options' })
    const snoozes: string[] = []
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('/api/tasks/bulk/')) snoozes.push(r.url())
    })

    try {
      await setBulkDefault(page, 'next_period')
      await page.goto('/')
      await expect(badge).toHaveText('Next')
      // Both triggers count the same list, the one a press sweeps.
      await expect(clock).toHaveAccessibleName(
        (await page.locator('[data-snooze-all-fab]').getAttribute('aria-label'))!,
      )

      await clock.click({ button: 'right' })
      await expect(menu).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(menu).toBeHidden()

      await setBulkDefault(page, 'default_option')
      await page.reload()
      await expect(badge).toHaveText(/^(\+\d+[hm](\d+m)?|AM)$/)
      expect(snoozes).toEqual([])
    } finally {
      await setBulkDefault(page, 'next_period')
    }
  })
})
