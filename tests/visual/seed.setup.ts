/**
 * The visual harness's seed step (the `seed` project; every surface project
 * depends on it). See the header of tests/visual/parity.spec.ts for why each
 * step is here and in this order:
 *
 *  1. Stamp the task rollover as of the REAL clock (the fixture user's first
 *     stamp: nothing is stripped), so the minute cron, which runs on the
 *     shifted clock, finds the pinned day already done and never rolls it.
 *  2. Sign in on the real clock and save the session for the surface
 *     projects: a cookie the server sets while pinned expires seven days
 *     after the pinned instant, which the browser, on the real clock, has
 *     already passed.
 *  3. Pin the server's clock to X, then make every task, reminder and quota
 *     through the API, with every date worked out from X.
 *  4. Rewrite the stamps the API took from the running clock (a few seconds
 *     past X) to explicit instants from X, straight in the visual database.
 *
 * Every title is invented.
 */

import { test, expect, type APIRequestContext } from '@playwright/test'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'
import {
  STORAGE_STATE,
  visualInstant,
  VISUAL_DB,
  VISUAL_PASSWORD,
  VISUAL_USER,
  pinServer,
  undoEntries,
  writeSeeded,
} from './visual-at'

const X = visualInstant()
const iso = (d: DateTime) => d.toUTC().toISO() as string
/** X's own day at `hour:minute`, `days` days on (negative: back). */
const at = (days: number, hour: number, minute = 0) =>
  iso(X.plus({ days }).set({ hour, minute, second: 0, millisecond: 0 }))

async function post(request: APIRequestContext, url: string, data: Record<string, unknown>) {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url} ${JSON.stringify(data)}: ${await res.text()}`).toBeTruthy()
  return (await res.json()).data as Record<string, unknown>
}

/** Ids by key, written for parity.spec.ts (`seeded()` in visual-at.ts). */
type Made = Record<string, number>

test('seed the fixture user at X', async ({ page }) => {
  // Once per run, into globalSetup's fresh database: `--repeat-each` would
  // seed every task again.
  expect(undoEntries(), 'the seed runs once per run (no --repeat-each)').toBe(0)
  const stamp = await page.request.post('/api/test/rollover', { data: {} })
  expect(stamp.ok(), await stamp.text()).toBeTruthy()

  await page.goto('/login')
  await page.getByLabel('Username').fill(VISUAL_USER)
  await page.getByLabel('Password').fill(VISUAL_PASSWORD)
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL('/')
  await page.context().storageState({ path: STORAGE_STATE })

  // This build carries the harness's fixed build stamp (playwright.visual.config.ts).
  await page.goto('/settings')
  await expect(
    page.getByText('Nov 11, 10:30 AM').first(),
    'the .next under test was not built by the visual harness: run without E2E_PREBUILT=1',
  ).toBeVisible()

  await pinServer(page.request)
  const r = page.request
  const made: Made = {}
  const task = async (key: string, data: Record<string, unknown>) => {
    made[key] = (await post(r, '/api/tasks', { enrich: false, ...data })).id as number
  }

  // Tasks. Projects: 1 Inbox, 2 Garden, 3 Studio (globalSetup.ts).
  await task('overdue', {
    title: 'Repot the fern',
    project_id: 2,
    priority: 2,
    due_at: at(0, 8, 15),
  })
  await task('urgent', { title: 'Renew the parking permit', project_id: 1, priority: 4 })
  await task('tomorrow', {
    title: 'Sketch the gallery poster',
    project_id: 3,
    priority: 3,
    due_at: at(1, 9),
    notes: 'Two colour options, A3.',
  })
  await task('deadline', {
    title: 'Order the linen samples',
    project_id: 3,
    priority: 2,
    deadline_at: at(5, 17),
  })
  await task('repeat', {
    title: 'Water the herb boxes',
    project_id: 2,
    priority: 1,
    rrule: 'FREQ=DAILY',
    due_at: at(0, 7, 45),
  })
  await task('days1', { title: 'Tidy the desk drawer', project_id: 1, horizon: 'days' })
  await task('days2', { title: 'Return the library books', project_id: 1, horizon: 'days' })
  await task('weeks', { title: 'Clear the gutters', project_id: 2, horizon: 'weeks' })
  await task('later', { title: 'Frame the travel prints', project_id: 3, due_at: at(9, 18) })

  // Reminders, one per period (Morning, Afternoon, Evening).
  await task('remMorning', {
    title: 'Take the vitamins',
    is_reminder: true,
    rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0',
    due_at: at(0, 8),
  })
  await task('remAfternoon', {
    title: 'Stretch for five minutes',
    is_reminder: true,
    rrule: 'FREQ=DAILY;BYHOUR=14;BYMINUTE=0',
    due_at: at(0, 14),
  })
  await task('remEvening', {
    title: 'Lay out tomorrow’s clothes',
    is_reminder: true,
    rrule: 'FREQ=DAILY;BYHOUR=21;BYMINUTE=0',
    due_at: at(0, 21),
  })

  // Quotas: a daily, a weekly and a monthly, two with progress.
  await task('quotaDaily', {
    title: 'Glasses of water',
    is_tracked: true,
    progress_target: 8,
    rrule: 'FREQ=DAILY',
  })
  await task('quotaWeekly', {
    title: 'Swim sessions',
    is_tracked: true,
    progress_target: 3,
    rrule: 'FREQ=WEEKLY',
  })
  await task('quotaMonthly', {
    title: 'Letters to friends',
    is_tracked: true,
    progress_target: 2,
    rrule: 'FREQ=MONTHLY',
  })
  for (let i = 0; i < 3; i++) {
    await post(r, `/api/tasks/${made.quotaDaily}/progress`, { delta: 1 })
  }
  await post(r, `/api/tasks/${made.quotaWeekly}/progress`, { delta: 1 })

  // History: one task done today.
  await task('done', { title: 'Book the boiler service', project_id: 1, due_at: at(0, 9) })
  await post(r, `/api/tasks/${made.done}/done`, {})

  // 4. The stamps: every row the API made, moved off the running clock.
  const db = new Database(VISUAL_DB)
  try {
    // Made over the last days, never "just added" (src/lib/just-added.ts),
    // New ended (src/lib/new-tasks.ts), targets set the day they were made.
    const settle = db.prepare(
      `UPDATE tasks SET created_at = ?, updated_at = ?, new_ended_at = ?,
         target_set_at = CASE WHEN target_set_at IS NULL THEN NULL ELSE ? END
       WHERE id = ?`,
    )
    Object.values(made).forEach((id, i) => {
      const created = iso(X.minus({ days: 3, minutes: 7 * (i + 1) }))
      settle.run(created, created, created, created, id)
    })
    const done = iso(X.minus({ minutes: 20 }))
    db.prepare('UPDATE completions SET completed_at = ?').run(done)
    db.prepare('UPDATE progress_events SET logged_at = ?').run(iso(X.minus({ minutes: 40 })))
    db.prepare('UPDATE activity_log SET created_at = ?').run(iso(X.minus({ minutes: 40 })))
    db.prepare('UPDATE undo_log SET created_at = ?').run(iso(X.minus({ minutes: 40 })))
  } finally {
    db.close()
  }

  // The periods the server gave the user at startup (globalSetup.ts).
  const slots = await r.get('/api/time-slots')
  expect(slots.ok()).toBeTruthy()
  expect((await slots.json()).data.count).toBeGreaterThan(0)

  writeSeeded({ ...made, undoEntries: undoEntries() })
})
