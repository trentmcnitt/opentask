/**
 * The one-day move (2026-11-21): a reminder or a quota prompt moved to a
 * later period for today only. Rules RM-MOVE-STORE, RM-MOVE-PLACE,
 * RM-MOVE-TARGET, RM-MOVE-COMMIT (src/core/tasks/reminder-move.ts,
 * src/lib/time-slot-assign.ts). The default periods: Early morning 07:00,
 * Morning 09:00, Midday 12:00, Afternoon 16:00, Evening 20:30.
 */
import { describe, test, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { DateTime } from 'luxon'

vi.mock('@/core/notifications/dismiss', () => ({
  dismissNotificationsForTasks: vi.fn(),
  dismissPromptNotifications: vi.fn(),
  syncBadgeCount: vi.fn(),
  getOverdueCount: vi.fn().mockReturnValue(0),
}))
vi.mock('@/core/webhooks/dispatch', () => ({ dispatchWebhookEvent: vi.fn() }))

import { getDb } from '@/core/db'
import { createTask, markDone, updateTask } from '@/core/tasks'
import { moveForToday } from '@/core/tasks/reminder-move'
import { getRemindersBySlot } from '@/core/tasks/reminders'
import { getQuotaPromptsBySlot } from '@/core/tasks/quota-prompts'
import { pendingReminderNags, REMINDER_NAG_SOURCE } from '@/core/notifications/reminder-nags'
import { planTick } from '@/core/notifications/tick'
import {
  dismissNotificationsForTasks,
  dismissPromptNotifications,
} from '@/core/notifications/dismiss'
import { listTimeSlots } from '@/core/time-slots'
import { executeRedo, executeUndo } from '@/core/undo'
import { ValidationError } from '@/core/errors'
import { validateTaskUpdate } from '@/core/validation'
import { setupTestDb, teardownTestDb, TEST_TIMEZONE, TEST_USER_ID } from '../helpers/setup'

const tz = TEST_TIMEZONE

/** A UTC instant for a wall-clock time on 2026-01-<day> in the test zone. */
function at(hour: number, minute = 0, day = 15): Date {
  return DateTime.fromObject({ year: 2026, month: 1, day, hour, minute }, { zone: tz }).toJSDate()
}

function slotId(label: string): number {
  const slot = listTimeSlots(TEST_USER_ID).find((s) => s.label === label)
  if (!slot) throw new Error(`no slot ${label}`)
  return slot.id
}

/** A one-off reminder at 09:30 today (Morning) by default; invented title. */
function reminder(priority = 0, hour = 9, minute = 30) {
  return createTask({
    userId: TEST_USER_ID,
    userTimezone: tz,
    input: {
      title: 'Iron the shirts',
      is_reminder: true,
      due_at: at(hour, minute).toISOString(),
      priority,
    },
  })
}

/** Which period each reminder is in on `now`'s day, by label ("Anytime" for none). */
function periodOf(id: number, now: Date): string | null {
  for (const group of getRemindersBySlot(TEST_USER_ID, tz, now)) {
    if (group.reminders.some((t) => t.id === id)) return group.slot?.label ?? 'Anytime'
  }
  return null
}

function move(ids: number[], label: string, promptKeys: string[] = []) {
  return moveForToday({
    userId: TEST_USER_ID,
    userTimezone: tz,
    ids,
    promptKeys,
    slotId: slotId(label),
    now: new Date(),
  })
}

beforeEach(() => {
  vi.setSystemTime(at(8))
  setupTestDb()
  vi.clearAllMocks()
})
afterEach(() => vi.useRealTimers())
afterAll(() => teardownTestDb())

describe('RM-MV-01 the move holds for today only (RM-MOVE-STORE, RM-MOVE-PLACE)', () => {
  test('a Morning reminder moved to Afternoon is in Afternoon today and home tomorrow', () => {
    const r = reminder()
    vi.setSystemTime(at(10))
    expect(periodOf(r.id, at(10))).toBe('Morning')
    const result = move([r.id], 'Afternoon')
    expect(result.moved).toEqual([r.id])
    expect(result.description).toBe('Moved “Iron the shirts” to Afternoon for today')
    expect(periodOf(r.id, at(10))).toBe('Afternoon')
    expect(periodOf(r.id, at(17))).toBe('Afternoon')
    // Tomorrow: home again, nothing cleared.
    expect(periodOf(r.id, at(10, 0, 16))).toBe('Morning')
    // Its time is untouched.
    const row = getDb().prepare('SELECT due_at FROM tasks WHERE id = ?').get(r.id) as {
      due_at: string
    }
    expect(row.due_at).toBe(at(9, 30).toISOString())
  })

  test('considered after the move, it is counted in the period it moved to', () => {
    const r = reminder()
    vi.setSystemTime(at(10))
    move([r.id], 'Afternoon')
    vi.setSystemTime(at(16, 30))
    markDone({ userId: TEST_USER_ID, userTimezone: tz, taskId: r.id })
    const groups = getRemindersBySlot(TEST_USER_ID, tz, at(16, 31))
    const afternoon = groups.find((g) => g.slot?.label === 'Afternoon')!
    expect(afternoon.consideredItems.map((t) => t.id)).toEqual([r.id])
    expect(groups.find((g) => g.slot?.label === 'Morning')!.consideredItems).toEqual([])
  })

  test('a move into a period deleted since falls back home', () => {
    const r = reminder()
    vi.setSystemTime(at(10))
    move([r.id], 'Afternoon')
    getDb().prepare('DELETE FROM time_slots WHERE id = ?').run(slotId('Afternoon'))
    expect(periodOf(r.id, at(10))).toBe('Morning')
  })
})

describe('RM-MV-02 one undo entry; undo puts it home, redo moves it again (RM-MOVE-COMMIT)', () => {
  test('undo and redo', () => {
    const r = reminder()
    vi.setSystemTime(at(10))
    move([r.id], 'Evening')
    expect(periodOf(r.id, at(10))).toBe('Evening')
    executeUndo(TEST_USER_ID)
    expect(periodOf(r.id, at(10))).toBe('Morning')
    executeRedo(TEST_USER_ID)
    expect(periodOf(r.id, at(10))).toBe('Evening')
  })

  test('the moved reminders’ banners are dismissed', () => {
    const a = reminder(2)
    const b = reminder(2, 10)
    vi.setSystemTime(at(10, 30))
    move([a.id, b.id], 'Midday')
    expect(dismissNotificationsForTasks).toHaveBeenCalledWith(TEST_USER_ID, [a.id, b.id])
    expect(dismissPromptNotifications).not.toHaveBeenCalled()
  })
})

describe('RM-MV-03 to any other period of today, earlier or later, open or not (RM-MOVE-TARGET)', () => {
  const refused = (fn: () => unknown) => expect(fn).toThrow(ValidationError)

  test('a period already open is accepted, earlier and later (Trent, 2026-11-27)', () => {
    const r = reminder() // Morning
    vi.setSystemTime(at(13))
    expect(move([r.id], 'Midday').moved).toEqual([r.id]) // later, already open
    expect(periodOf(r.id, at(13))).toBe('Midday')
    expect(move([r.id], 'Early morning').moved).toEqual([r.id]) // earlier than its home
    expect(periodOf(r.id, at(13))).toBe('Early morning')
  })

  test('a period earlier than its own, not yet reached, is accepted', () => {
    const r = reminder(0, 17, 0) // Afternoon
    vi.setSystemTime(at(8))
    expect(move([r.id], 'Morning').moved).toEqual([r.id])
    expect(periodOf(r.id, at(8))).toBe('Morning')
  })

  test('its own period (a moved one: the period it moved to) is refused', () => {
    const r = reminder(0, 12, 30) // Midday
    vi.setSystemTime(at(8))
    refused(() => move([r.id], 'Midday'))
    move([r.id], 'Evening')
    refused(() => move([r.id], 'Evening'))
    expect(move([r.id], 'Midday').moved).toEqual([r.id]) // back to its home is a move
  })

  test('not waiting today: considered, Anytime, another user’s id, an unknown period', () => {
    const considered = reminder()
    vi.setSystemTime(at(9, 45))
    markDone({ userId: TEST_USER_ID, userTimezone: tz, taskId: considered.id })
    refused(() => move([considered.id], 'Afternoon'))
    const anytime = reminder(0, 5, 0) // before every period
    refused(() => move([anytime.id], 'Afternoon'))
    refused(() => move([999_999], 'Afternoon'))
    expect(() =>
      moveForToday({
        userId: TEST_USER_ID,
        userTimezone: tz,
        ids: [reminder().id],
        promptKeys: [],
        slotId: 999_999,
        now: new Date(),
      }),
    ).toThrow(ValidationError)
  })

  test('nothing is written when any item is refused', () => {
    const ok = reminder()
    const already = reminder(0, 17, 0) // Afternoon
    vi.setSystemTime(at(10))
    refused(() => move([ok.id, already.id], 'Afternoon'))
    expect(periodOf(ok.id, at(10))).toBe('Morning')
  })
})

describe('RM-MV-04 the named nag starts fresh at the new period (NAMED-PUSH-TIMING)', () => {
  /** One tick of the named reminder pushes (claims applied): did anything go? */
  const tick = (now: Date) =>
    planTick([REMINDER_NAG_SOURCE], now, { apns: true, webPush: true }).sends.length > 0

  test('pushed at Morning’s open; moved to Afternoon, silent until 16:00, then pushed', () => {
    const r = reminder(2)
    expect(tick(at(9))).toBe(true)
    vi.setSystemTime(at(10))
    move([r.id], 'Afternoon')
    for (const hour of [11, 12, 13, 14, 15]) {
      expect(pendingReminderNags(at(hour)), `${hour}:00`).toEqual([])
    }
    expect(pendingReminderNags(at(15, 59))).toEqual([])
    expect(pendingReminderNags(at(16))).toMatchObject([{ taskId: r.id, slotLabel: 'Afternoon' }])
  })
})

describe('RM-MV-05 a quota prompt moves for today the same way', () => {
  test('its key moves to the later period; undo puts it back', () => {
    const q = createTask({
      userId: TEST_USER_ID,
      userTimezone: tz,
      input: {
        title: 'Practise scales',
        rrule: 'FREQ=WEEKLY',
        progress_target: 3,
        is_tracked: true,
      },
    })
    updateTask({
      userId: TEST_USER_ID,
      userTimezone: tz,
      taskId: q.id,
      input: validateTaskUpdate({ quota_prompt_config: { slot_id: slotId('Morning') } }),
    })
    vi.setSystemTime(at(10))
    const where = () => {
      for (const [id, prompts] of getQuotaPromptsBySlot(TEST_USER_ID, tz, at(10))) {
        const hit = prompts.find((p) => p.task_id === q.id)
        if (hit)
          return {
            slot: listTimeSlots(TEST_USER_ID).find((s) => s.id === id)?.label,
            key: hit.prompt_key,
          }
      }
      return null
    }
    const before = where()!
    expect(before.slot).toBe('Morning')
    const result = move([], 'Evening', [before.key])
    expect(result.movedPrompts).toEqual([before.key])
    expect(where()!.slot).toBe('Evening')
    expect(dismissPromptNotifications).toHaveBeenCalledWith(TEST_USER_ID, [before.key])
    executeUndo(TEST_USER_ID)
    expect(where()!.slot).toBe('Morning')
  })
})

/**
 * RM-MV-06 (RULE RM-MOVE-NAG, Trent 2026-12-14 "Both"): moved into a period
 * that has already opened, a Medium+ reminder is paced as if pushed at the
 * move — its next named push waits one considering interval at its priority
 * (the slot_nag rung: Medium 120, High 30 with the shipped tiers), on the
 * clock mark nearest move + interval. Until 2026-12-14 it was pushed at the
 * next minute's tick.
 */
describe('RM-MV-06 moved into an open period, the named push waits one interval (RM-MOVE-NAG)', () => {
  const tick = (now: Date) =>
    planTick([REMINDER_NAG_SOURCE], now, { apns: true, webPush: true }).sends.length > 0
  /** Every minute from `from` to `to` (inclusive) a named push went out, as "HH:mm". */
  const firing = (from: Date, to: Date) => {
    const fired: string[] = []
    for (let t = from.getTime(); t <= to.getTime(); t += 60_000) {
      if (tick(new Date(t))) fired.push(DateTime.fromMillis(t).setZone(tz).toFormat('HH:mm'))
    }
    return fired
  }

  test('Medium, pushed at Midday, moved back to Morning at 13:10: nothing at the next tick, the next push at 15:00', () => {
    const r = reminder(2, 12, 30) // Medium, Midday
    expect(tick(at(12))).toBe(true)
    vi.setSystemTime(at(13, 10))
    move([r.id], 'Morning')
    expect(pendingReminderNags(at(13, 11))).toEqual([])
    // 120 from the move: 15:10, whose nearest mark (grid 60) is 15:00. Its
    // old cadence (14:00, from the 12:00 push) is not kept.
    expect(firing(at(13, 11), at(17, 30))).toEqual(['15:00', '17:00'])
    expect(periodOf(r.id, at(15))).toBe('Morning')
  })

  test('High, pushed at Midday, moved back to Morning at 13:10: nothing at the next tick, the next push at 13:30', () => {
    const r = reminder(3, 12, 30) // High, Midday
    expect(tick(at(12))).toBe(true)
    expect(firing(at(12, 1), at(13, 9))).toEqual(['12:30', '13:00'])
    vi.setSystemTime(at(13, 10))
    move([r.id], 'Morning')
    expect(pendingReminderNags(at(13, 11))).toEqual([])
    // 30 from the move: 13:40, whose nearest mark (grid 30) is 13:30.
    expect(firing(at(13, 11), at(14, 30))).toEqual(['13:30', '14:00', '14:30'])
  })

  test('never pushed before (its own period still ahead), moved into an open one: it still waits', () => {
    const r = reminder(3, 16, 30) // High, Afternoon
    vi.setSystemTime(at(10))
    expect(pendingReminderNags(at(10))).toEqual([])
    move([r.id], 'Morning')
    // The cheap gate reads the same pacing: it never changes the answer.
    for (const minute of [1, 29, 30]) {
      expect(pendingReminderNags(at(10, minute))).toEqual(
        pendingReminderNags(at(10, minute), { skipGate: true }),
      )
    }
    expect(firing(at(10, 1), at(10, 30))).toEqual(['10:30'])
  })

  test('undo puts the old pacing back: its old cadence, 14:00 from the 12:00 push', () => {
    const r = reminder(2, 12, 30)
    expect(tick(at(12))).toBe(true)
    vi.setSystemTime(at(13, 10))
    move([r.id], 'Morning')
    executeUndo(TEST_USER_ID)
    expect(periodOf(r.id, at(13, 11))).toBe('Midday')
    // The move would have held it to 15:00; undone, its 12:00 cadence stands.
    expect(firing(at(13, 11), at(14, 30))).toEqual(['14:00'])
  })

  test('redo puts the move, and its pacing, back: 15:00, not 14:00', () => {
    const r = reminder(2, 12, 30)
    expect(tick(at(12))).toBe(true)
    vi.setSystemTime(at(13, 10))
    move([r.id], 'Morning')
    executeUndo(TEST_USER_ID)
    executeRedo(TEST_USER_ID)
    expect(periodOf(r.id, at(13, 11))).toBe('Morning')
    expect(firing(at(13, 11), at(15, 30))).toEqual(['15:00'])
  })

  test('moved into a period still ahead, the period’s open is the floor, as before', () => {
    const r = reminder(2) // Morning
    expect(tick(at(9))).toBe(true)
    vi.setSystemTime(at(10))
    move([r.id], 'Afternoon')
    expect(pendingReminderNags(at(10, 1))).toEqual([])
    expect(pendingReminderNags(at(16))).toMatchObject([{ taskId: r.id, slotLabel: 'Afternoon' }])
  })
})

/**
 * RM-MV-07: with the task-queue switch on — production — "today" is the
 * OpenTask day, from the 3:00 AM day start (`dayBoundaryForUser`), not the
 * calendar date. The tests above run with the switch off (midnight). A move
 * made late in the evening holds until 03:00, and one made after midnight
 * belongs to the day that started the evening before.
 */
describe('RM-MV-07 the move on a real OpenTask day (task-queue switch on, day starts 03:00)', () => {
  beforeEach(() => vi.stubEnv('OPENTASK_TASK_QUEUE', '1'))
  afterEach(() => vi.unstubAllEnvs())

  function dayMoveOf(id: number): { date: string; slot_id: number } | null {
    const row = getDb().prepare('SELECT day_move FROM tasks WHERE id = ?').get(id) as {
      day_move: string | null
    }
    return row.day_move ? JSON.parse(row.day_move) : null
  }

  test('moved at 23:00, it is still moved at 02:59 and home at 03:00', () => {
    const r = reminder(0, 20, 45)
    vi.setSystemTime(at(23))
    expect(periodOf(r.id, at(23))).toBe('Evening')
    move([r.id], 'Afternoon')
    expect(dayMoveOf(r.id)!.date).toBe('2026-01-15')
    expect(periodOf(r.id, at(23))).toBe('Afternoon')
    expect(periodOf(r.id, at(2, 59, 16))).toBe('Afternoon')
    expect(periodOf(r.id, at(3, 0, 16))).toBe('Evening')
  })

  test('moved at 01:00 on the 16th, the move is dated the 15th and holds until 03:00', () => {
    const r = reminder(0, 20, 45)
    vi.setSystemTime(at(1, 0, 16))
    expect(periodOf(r.id, at(1, 0, 16))).toBe('Evening')
    move([r.id], 'Midday')
    expect(dayMoveOf(r.id)!.date).toBe('2026-01-15')
    expect(periodOf(r.id, at(1, 0, 16))).toBe('Midday')
    expect(periodOf(r.id, at(2, 59, 16))).toBe('Midday')
    expect(periodOf(r.id, at(3, 0, 16))).toBe('Evening')
  })

  test('a reminder and a prompt in one call: one undo entry, and one Undo puts both home', () => {
    const r = reminder()
    const q = createTask({
      userId: TEST_USER_ID,
      userTimezone: tz,
      input: { title: 'Sketch a page', rrule: 'FREQ=WEEKLY', progress_target: 3, is_tracked: true },
    })
    updateTask({
      userId: TEST_USER_ID,
      userTimezone: tz,
      taskId: q.id,
      input: validateTaskUpdate({ quota_prompt_config: { slot_id: slotId('Morning') } }),
    })
    vi.setSystemTime(at(10))
    const promptAt = () => {
      for (const [id, prompts] of getQuotaPromptsBySlot(TEST_USER_ID, tz, at(10))) {
        const hit = prompts.find((p) => p.task_id === q.id)
        if (hit)
          return {
            slot: listTimeSlots(TEST_USER_ID).find((s) => s.id === id)?.label,
            key: hit.prompt_key,
          }
      }
      return null
    }
    const key = promptAt()!.key
    expect([periodOf(r.id, at(10)), promptAt()!.slot]).toEqual(['Morning', 'Morning'])
    const entries = () =>
      (
        getDb().prepare('SELECT action FROM undo_log ORDER BY id').all() as { action: string }[]
      ).map((e) => e.action)
    const before = entries().length

    move([r.id], 'Evening', [key])
    expect([periodOf(r.id, at(10)), promptAt()!.slot]).toEqual(['Evening', 'Evening'])
    expect(entries().slice(before)).toEqual(['reminder_move'])

    executeUndo(TEST_USER_ID)
    expect([periodOf(r.id, at(10)), promptAt()!.slot]).toEqual(['Morning', 'Morning'])
  })
})
