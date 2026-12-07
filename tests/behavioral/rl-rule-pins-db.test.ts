/**
 * RL-: PINS FOR THE RULES MAP that need the database (2026-10-30;
 * src/lib/rule-registry.ts). "Today" is Tue 2026-10-20 in Chicago, the day
 * starting at 06:30 (pinned, as in tq-rollover.test.ts); Monday's rollover has
 * already run.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { DateTime } from 'luxon'

vi.mock('@/core/notifications/dismiss', async (importOriginal) => {
  // The sends are mocked; the badge count (getOverdueCount) is the real one.
  const actual = await importOriginal<typeof import('@/core/notifications/dismiss')>()
  return { ...actual, dismissNotificationsForTasks: vi.fn(), syncBadgeCount: vi.fn() }
})
vi.mock('@/core/webhooks/dispatch', () => ({ dispatchWebhookEvent: vi.fn() }))
vi.mock('@/lib/sync-events', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/sync-events')>()
  return { ...actual, emitSyncEvent: vi.fn() }
})

import { getDb } from '@/core/db'
import { pendingSlotNags } from '@/core/notifications/slot-nags'
import { pendingSlotNotifications } from '@/core/notifications/slot-reminders'
import { claimNagSend, stampNagSend, SLOT_NAG_KEY } from '@/core/notifications/nag-sends'
import { getOverdueCount } from '@/core/notifications/dismiss'
import { countCurrentlyDue } from '@/core/tasks/currently-due'
import { getTaskSegments } from '@/core/tasks/task-segments'
import { listTimeSlots } from '@/core/time-slots'
import { createTask, markDone } from '@/core/tasks'
import { skipOccurrence } from '@/core/tasks/skip'
import { getTaskById } from '@/core/tasks/read'
import { runTaskRollover } from '@/core/tasks/task-rollover'
import { queueStrippable } from '@/lib/task-segments'
import type { Task } from '@/types'
import { setupTestDb, teardownTestDb, TEST_TIMEZONE, TEST_USER_ID } from '../helpers/setup'

const tz = TEST_TIMEZONE
const u = { userId: TEST_USER_ID, userTimezone: tz }
const at = (local: string) => DateTime.fromISO(local, { zone: tz }).toUTC().toISO()!
const setClock = (local: string) => vi.setSystemTime(new Date(at(local)))

function makeAt(madeAt: string, input: Record<string, unknown>): Task {
  const now = new Date()
  setClock(madeAt)
  try {
    return createTask({ ...u, input: { title: 'Task', ...input } })
  } finally {
    vi.setSystemTime(now)
  }
}

function seedDay() {
  const db = getDb()
  db.prepare('DELETE FROM time_slots WHERE user_id = ?').run(TEST_USER_ID)
  db.prepare(
    'INSERT INTO time_slots (user_id, label, start_time, sort_order) VALUES (?, ?, ?, ?)',
  ).run(TEST_USER_ID, 'Morning', '06:30', 0)
  db.prepare(
    'UPDATE users SET morning_time = ?, day_start_time = ?, last_rollover_date = ? WHERE id = ?',
  ).run('08:30', '06:30', '2026-10-19', TEST_USER_ID)
}

describe('RL: the rollover and the attempts reset (database)', () => {
  beforeAll(() => setupTestDb())
  beforeEach(() => {
    setupTestDb()
    seedDay()
    vi.stubEnv('OPENTASK_TASK_QUEUE', '1')
    setClock('2026-10-20T06:00')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })
  afterAll(() => teardownTestDb())

  test('RL-TQ-ROLLOVER-WHO: the rollover strips exactly the one-offs queueStrippable names — its SQL twin ELIGIBLE_SQL agrees', () => {
    const due = at('2026-10-19T16:00')
    const kinds: [string, Record<string, unknown>][] = [
      ['None', { priority: 0 }],
      ['Medium', { priority: 2 }],
      ['High', { priority: 3 }],
      ['Urgent', { priority: 4 }],
      ['Deadline passed', { priority: 1, deadline_at: at('2026-10-19T17:00') }],
      ['Deadline ahead', { priority: 1, deadline_at: at('2026-10-25T17:00') }],
    ]
    const made = kinds.map(([title, extra]) =>
      makeAt('2026-10-19T09:00', { title, due_at: due, ...extra }),
    )
    const before = made.map((t) => getTaskById(t.id)!)
    setClock('2026-10-20T06:30')
    runTaskRollover({ now: new Date(at('2026-10-20T06:30')), userId: TEST_USER_ID })
    for (const t of before) {
      const after = getTaskById(t.id)!
      const stripped = after.due_at === null && after.queued_at !== null
      expect(stripped, t.title).toBe(queueStrippable(t))
    }
    // The kind test has both answers here.
    expect(before.filter(queueStrippable).map((t) => t.title)).toEqual(['None', 'Medium'])
  })

  test('RL-TGT-ATTEMPTS-RESET: done of a one-off, done and skip of a repeat leave attempts 0 and the checkpoint NULL', () => {
    setClock('2026-10-20T12:00')
    const oneOff = makeAt('2026-10-18T09:00', { title: 'One-off', due_at: at('2026-10-18T10:00') })
    const daily = { rrule: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0', due_at: at('2026-10-18T10:00') }
    const doneRepeat = makeAt('2026-10-18T09:00', { title: 'Done repeat', ...daily })
    const skipRepeat = makeAt('2026-10-18T09:00', { title: 'Skip repeat', ...daily })
    const db = getDb()
    const counted = db.prepare(
      "UPDATE tasks SET attempts = 3, attempts_counted_through = '2026-10-19' WHERE id = ?",
    )
    for (const t of [oneOff, doneRepeat, skipRepeat]) counted.run(t.id)

    markDone({ ...u, taskId: oneOff.id })
    markDone({ ...u, taskId: doneRepeat.id })
    skipOccurrence({ ...u, taskId: skipRepeat.id })

    const stored = db.prepare('SELECT attempts, attempts_counted_through FROM tasks WHERE id = ?')
    for (const t of [oneOff, doneRepeat, skipRepeat]) {
      expect(stored.get(t.id), t.title).toEqual({ attempts: 0, attempts_counted_through: null })
    }
  })
})

/**
 * Every minute of a day through the slot push and nag takes a few seconds, near
 * vitest's 5 s default: the room rm-slot-nags' whole-day tests (RN-001) give
 * the same loop. Not a race: the loop is fixed work.
 */
const WHOLE_DAY_TIMEOUT = 20_000

describe('RL: segments never notify (database)', () => {
  /** A minute's sends, as the tick runs them: slot pushes first, then the nag. */
  function tick(now: Date) {
    const pushes = pendingSlotNotifications(now)
    for (const p of pushes) stampNagSend(p.userId, SLOT_NAG_KEY, now)
    const nags = pendingSlotNags(now).filter((n) =>
      claimNagSend(n.userId, SLOT_NAG_KEY, n.intervalMinutes, now, n.timezone),
    )
    return [...pushes, ...nags]
  }

  beforeEach(() => {
    setupTestDb()
    vi.stubEnv('OPENTASK_TASK_QUEUE', '1')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })
  afterAll(() => teardownTestDb())

  /**
   * SEG-NEVER-NOTIFIED (task-segments.ts, "SEPARATE FROM THE TIME SLOTS"): a
   * task segment never makes the reminders channel push or nag, and never
   * counts in the badge. A user whose only open work is waiting segment rows
   * gets nothing all day; the control after it shows the same day DOES push
   * and badge once a reminder and an over-target task exist.
   */
  test(
    'RL-SEG-NEVER-NOTIFIED: a user with only waiting horizon-segment rows gets no slot push, no nag, no badge',
    () => {
      // Undated one-offs made a week ago: waiting in the Days and Weeks
      // segments, neither with a target.
      const days = makeAt('2026-01-08T10:00', { title: 'Sort the spice drawer', horizon: 'days' })
      const weeks = makeAt('2026-01-08T10:00', { title: 'Oil the gate hinge', horizon: 'weeks' })
      setClock('2026-01-15T05:00')
      const waiting = getTaskSegments(TEST_USER_ID, tz, new Date())
        .flatMap((seg) =>
          seg.tasks.map((r) => ({ id: r.task.id, horizon: seg.horizon, state: r.state })),
        )
        .filter((r) => r.state === 'waiting')
      expect(waiting).toEqual([
        { id: days.id, horizon: 'days', state: 'waiting' },
        { id: weeks.id, horizon: 'weeks', state: 'waiting' },
      ])
      // Every period of the day opens (07:00 to 20:30) and every nag mark
      // passes: not one send, and the badge stays at zero.
      const opens = listTimeSlots(TEST_USER_ID).map((sl) => sl.start_time)
      expect(opens.length).toBeGreaterThan(0)
      const sent: string[] = []
      for (let m = 5 * 60; m < 24 * 60; m++) {
        const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
        if (tick(new Date(at(`2026-01-15T${hhmm}`))).length > 0) sent.push(hhmm)
      }
      expect(sent).toEqual([])
      setClock('2026-01-15T23:59')
      expect(getOverdueCount(TEST_USER_ID)).toBe(0)
      expect(countCurrentlyDue(TEST_USER_ID, new Date())).toBe(0)

      // Control: the same user, a reminder in the first period and a task over
      // its target — the period pushes and the badge counts.
      makeAt('2026-01-15T23:59', {
        title: 'Feed the sourdough starter',
        is_reminder: true,
        due_at: at('2026-01-16T07:00'),
      })
      makeAt('2026-01-15T23:59', { title: 'Return the ladder', due_at: at('2026-01-16T06:00') })
      expect(tick(new Date(at('2026-01-16T07:00')))).toHaveLength(1)
      setClock('2026-01-16T07:00')
      expect(getOverdueCount(TEST_USER_ID)).toBe(1)
    },
    WHOLE_DAY_TIMEOUT,
  )
})
