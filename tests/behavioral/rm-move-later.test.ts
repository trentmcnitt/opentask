/**
 * The one-day move's client rule (2026-11-21; earlier periods too since
 * 11-27): which periods the web offers (`movePeriodsToday`,
 * `movePeriodsForAll` in src/lib/reminder-move.ts),
 * how a move is drawn before the server confirms it (`applyDayMoves`), and
 * the parity that matters most — every period the web offers is one the
 * server accepts, and every other one it refuses (RULE RM-MOVE-TARGET).
 * Invented titles only.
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

import { createTask } from '@/core/tasks'
import { moveForToday, describeMove } from '@/core/tasks/reminder-move'
import { getRemindersBySlot } from '@/core/tasks/reminders'
import { dayBoundaryForUser } from '@/core/tasks/rollover-time'
import { listTimeSlots } from '@/core/time-slots'
import { ValidationError } from '@/core/errors'
import {
  applyDayMoves,
  movePeriodsForAll,
  movePeriodsToday,
  moveMessage,
  lastPeriodReached,
  nextPeriodMove,
  nextPeriodWord,
  periodSweep,
  unfinishedPeriods,
} from '@/lib/reminder-move'
import type { TimeSlot } from '@/lib/time-slot-assign'
import type { QuotaPrompt } from '@/lib/quota-prompts'
import { setupTestDb, teardownTestDb, TEST_TIMEZONE, TEST_USER_ID } from '../helpers/setup'

const tz = TEST_TIMEZONE

/** A UTC instant for a wall-clock time on 2026-01-<day> in the test zone. */
function at(hour: number, minute = 0, day = 15): Date {
  return DateTime.fromObject({ year: 2026, month: 1, day, hour, minute }, { zone: tz }).toJSDate()
}

const slot = (id: number, label: string, start_time: string): TimeSlot =>
  ({ id, label, start_time }) as TimeSlot

const EARLY = slot(1, 'Early morning', '07:00')
const MORNING = slot(2, 'Morning', '09:00')
const MIDDAY = slot(3, 'Midday', '12:00')
const AFTERNOON = slot(4, 'Afternoon', '16:00')
const EVENING = slot(5, 'Evening', '20:30')
// Listed out of order on purpose: the result is in opening order.
const SLOTS = [EVENING, EARLY, AFTERNOON, MORNING, MIDDAY]
const labels = (slots: TimeSlot[]) => slots.map((s) => s.label)

describe('RM-ML-01 movePeriodsToday: every period of today but its own, in day order', () => {
  test('from Morning at 10:00: the rest, earlier and later, in opening order', () => {
    expect(labels(movePeriodsToday(MORNING, SLOTS, at(10), tz, '00:00'))).toEqual([
      'Early morning',
      'Midday',
      'Afternoon',
      'Evening',
    ])
  })

  test('periods already open are offered too (Morning at 16:30)', () => {
    expect(labels(movePeriodsToday(MORNING, SLOTS, at(16, 30), tz, '00:00'))).toEqual([
      'Early morning',
      'Midday',
      'Afternoon',
      'Evening',
    ])
  })

  test('the last period moves earlier; Anytime has none', () => {
    expect(labels(movePeriodsToday(EVENING, SLOTS, at(21), tz, '00:00'))).toEqual([
      'Early morning',
      'Morning',
      'Midday',
      'Afternoon',
    ])
    expect(movePeriodsToday(null, SLOTS, at(10), tz, '00:00')).toEqual([])
  })

  test('an unparseable start is neither a current period nor a target', () => {
    const bad = slot(9, 'Broken', '9am')
    expect(movePeriodsToday(bad, SLOTS, at(10), tz, '00:00')).toEqual([])
    expect(labels(movePeriodsToday(MIDDAY, [...SLOTS, bad], at(10), tz, '00:00'))).toEqual([
      'Early morning',
      'Morning',
      'Afternoon',
      'Evening',
    ])
  })

  test('a period before the day start is the LAST of the day (01:00 with a 03:00 start)', () => {
    const late = slot(6, 'Late night', '01:00')
    const slots = [...SLOTS, late]
    expect(labels(movePeriodsToday(EVENING, slots, at(22), tz, '03:00')).at(-1)).toBe('Late night')
    // With a midnight day start 01:00 is the day's first period.
    expect(labels(movePeriodsToday(EVENING, slots, at(22), tz, '00:00'))[0]).toBe('Late night')
  })
})

describe('RM-ML-02 movePeriodsForAll: the periods every selected item can go to', () => {
  test('Morning and Afternoon: every period but those two', () => {
    expect(labels(movePeriodsForAll([MORNING, AFTERNOON], SLOTS, at(10), tz, '00:00'))).toEqual([
      'Early morning',
      'Midday',
      'Evening',
    ])
  })

  test('one in Anytime: none', () => {
    expect(movePeriodsForAll([MORNING, null], SLOTS, at(10), tz, '00:00')).toEqual([])
  })

  test('nothing selected: none; one item: its own', () => {
    expect(movePeriodsForAll([], SLOTS, at(10), tz, '00:00')).toEqual([])
    expect(labels(movePeriodsForAll([MIDDAY], SLOTS, at(10), tz, '00:00'))).toEqual([
      'Early morning',
      'Morning',
      'Afternoon',
      'Evening',
    ])
  })
})

/** The day's unfinished periods: these, each with one reminder waiting. */
const waitingIn = (...slots: TimeSlot[]) =>
  unfinishedPeriods(slots.map((s) => ({ slot: s, reminders: [{ priority: 0 }] })))
/** Every period finished: no opened period to stop at. */
const NONE = waitingIn()

/** Where a Next period tap goes (`nextPeriodMove`'s period), or null. */
const nextTo = (...args: Parameters<typeof nextPeriodMove>) => nextPeriodMove(...args)?.to ?? null

describe('RM-ML-06 nextPeriodMove: the select bar’s tap (RULE RM-MOVE-NEXT)', () => {
  test('after now and after every item’s own period', () => {
    expect(nextTo([MORNING], SLOTS, NONE, at(10), tz, '00:00')?.label).toBe('Midday')
    // Before Morning opens, an item already in Morning still goes forward from it.
    expect(nextTo([MORNING], SLOTS, NONE, at(8), tz, '00:00')?.label).toBe('Midday')
    // A selection spanning periods: after the latest one, never into either.
    expect(nextTo([MORNING, MIDDAY], SLOTS, NONE, at(10), tz, '00:00')?.label).toBe('Afternoon')
    // Now past Midday's start, and Midday finished: Afternoon, for a Morning item.
    expect(nextTo([MORNING], SLOTS, NONE, at(13), tz, '00:00')?.label).toBe('Afternoon')
  })

  test('earlier in the day it is the next period to open, unnamed', () => {
    // At 19:00 the next to open is Evening, the day's last: a plain next period.
    const move = nextPeriodMove([AFTERNOON], SLOTS, NONE, at(19), tz, '00:00')
    expect(move).toEqual({ to: EVENING, opened: false })
    expect(nextPeriodWord(move)).toBe('Next period')
    expect(nextPeriodWord(nextPeriodMove([MORNING], SLOTS, NONE, at(10), tz, '00:00'))).toBe(
      'Next period',
    )
  })

  test('none before the last period opens: null, the tap opens the menu', () => {
    // Moved into Evening at 10:00: nothing opens after it, and Evening hasn't opened.
    expect(nextTo([EVENING], SLOTS, NONE, at(10), tz, '00:00')).toBeNull()
    // A Morning item with one moved into Evening: no skipping Midday and
    // Afternoon into Evening before Evening opens.
    expect(nextTo([MORNING, EVENING], SLOTS, NONE, at(10), tz, '00:00')).toBeNull()
    expect(lastPeriodReached([MORNING, EVENING], SLOTS, at(10), tz, '00:00')).toBeNull()
    expect(lastPeriodReached([EVENING], SLOTS, at(10), tz, '00:00')).toBeNull()
  })

  test('all in the opened last period, or one in Anytime: null', () => {
    expect(nextTo([EVENING], SLOTS, NONE, at(21), tz, '00:00')).toBeNull()
    expect(nextTo([EVENING, EVENING], SLOTS, NONE, at(21), tz, '00:00')).toBeNull()
    expect(nextTo([MORNING, null], SLOTS, NONE, at(10), tz, '00:00')).toBeNull()
    expect(nextTo([AFTERNOON, null], SLOTS, NONE, at(21), tz, '00:00')).toBeNull()
    expect(nextTo([], SLOTS, NONE, at(10), tz, '00:00')).toBeNull()
  })
})

/**
 * Trent 2026-12-10: "You can't move things past the last period. Only up to
 * the last period." After the day's last period (Evening, 20:30) has opened,
 * Next period and the sweep move into it, named; never into tomorrow.
 */
describe('RM-ML-08 after the last period opens: into the last period, named (RULE RM-MOVE-NEXT, RULE RM-MOVE-SWEEP)', () => {
  test('the select bar’s tap: into Evening, "Next period · Evening"', () => {
    const move = nextPeriodMove([AFTERNOON], SLOTS, NONE, at(21), tz, '00:00')
    expect(move).toEqual({ to: EVENING, opened: true })
    expect(nextPeriodWord(move)).toBe('Next period \u00b7 Evening')
    expect(nextTo([MORNING, AFTERNOON], SLOTS, NONE, at(23, 59), tz, '00:00')).toBe(EVENING)
  })

  test('some already in Evening: still Evening (the others go; those stay)', () => {
    expect(nextPeriodMove([AFTERNOON, EVENING], SLOTS, NONE, at(21), tz, '00:00')).toEqual({
      to: EVENING,
      opened: true,
    })
  })

  test('every one already in the opened last period: the tap does nothing (lastPeriodReached)', () => {
    expect(lastPeriodReached([EVENING, EVENING], SLOTS, at(21), tz, '00:00')).toBe(EVENING)
    expect(lastPeriodReached([EVENING], SLOTS, at(20, 30), tz, '00:00')).toBe(EVENING)
    expect(lastPeriodReached([AFTERNOON, EVENING], SLOTS, at(21), tz, '00:00')).toBeNull()
    expect(lastPeriodReached([EVENING, null], SLOTS, at(21), tz, '00:00')).toBeNull()
    expect(lastPeriodReached([], SLOTS, at(21), tz, '00:00')).toBeNull()
  })

  test('the last period is the latest to OPEN: a 01:00 period after a 03:00 day start', () => {
    const late = slot(6, 'Late night', '01:00')
    const slots = [...SLOTS, late]
    // 22:00: Late night opens at 01:00 tomorrow, still today's OpenTask day.
    expect(nextPeriodMove([EVENING], slots, NONE, at(22), tz, '03:00')).toEqual({
      to: late,
      opened: false,
    })
    // 01:30 (still the 15th's OpenTask day): Late night is open and the last.
    expect(nextPeriodMove([EVENING], slots, NONE, at(1, 30, 16), tz, '03:00')).toEqual({
      to: late,
      opened: true,
    })
    expect(nextPeriodMove([late], slots, NONE, at(1, 30, 16), tz, '03:00')).toBeNull()
  })

  test('the sweep: an earlier period’s leftovers into Evening; Evening’s own has none', () => {
    const waiting = { considered: false, done: false }
    const sweep = periodSweep(
      { slot: MIDDAY, reminders: [{ id: 1 }], prompts: [waiting] },
      SLOTS,
      NONE,
      at(21),
      tz,
      '00:00',
    )
    expect(sweep?.to).toBe(EVENING)
    expect(sweep?.opened).toBe(true)
    expect(nextPeriodWord(sweep)).toBe('Next period \u00b7 Evening')
    expect(
      periodSweep({ slot: EVENING, reminders: [{ id: 1 }] }, SLOTS, NONE, at(21), tz, '00:00'),
    ).toBeNull()
  })
})

describe('RM-ML-07 periodSweep: a period’s waiting items, to the next period (RULE RM-MOVE-SWEEP)', () => {
  const waiting = { considered: false, done: false }
  const handled = { considered: true, done: false }
  test('every waiting reminder and prompt, to the next period', () => {
    const sweep = periodSweep(
      { slot: MORNING, reminders: [{ id: 1 }, { id: 2 }], prompts: [waiting, handled] },
      SLOTS,
      NONE,
      at(10),
      tz,
      '00:00',
    )
    expect(sweep?.to.label).toBe('Midday')
    expect(sweep?.opened).toBe(false)
    expect(sweep?.reminders).toHaveLength(2)
    expect(sweep?.prompts).toEqual([waiting])
  })

  test('none: nothing waiting, already in the last period, or Anytime', () => {
    expect(
      periodSweep(
        { slot: MORNING, reminders: [], prompts: [handled] },
        SLOTS,
        NONE,
        at(10),
        tz,
        '00:00',
      ),
    ).toBeNull()
    expect(
      periodSweep({ slot: EVENING, reminders: [{ id: 1 }] }, SLOTS, NONE, at(21), tz, '00:00'),
    ).toBeNull()
    expect(
      periodSweep({ slot: null, reminders: [{ id: 1 }] }, SLOTS, NONE, at(10), tz, '00:00'),
    ).toBeNull()
  })
})

/**
 * Trent 2026-12-27: "it goes to the next unfinished period, not to the next
 * period that has not happened yet". First period's items, in the third
 * period (Midday 12:00 to 16:00, after Early morning and Morning).
 */
describe('RM-ML-09 the first unfinished period after the items (RULE RM-MOVE-NEXT, RULE RM-MOVE-SWEEP)', () => {
  const waiting = { considered: false, done: false }
  const go = (
    currents: (TimeSlot | null)[],
    unfinished: ReturnType<typeof unfinishedPeriods>,
    now = at(13),
  ) => nextPeriodMove(currents, SLOTS, unfinished, now, tz, '03:00')

  test('(a) in the third period, the second unfinished: the second, named', () => {
    const move = go([EARLY], waitingIn(EARLY, MORNING, MIDDAY))
    expect(move).toEqual({ to: MORNING, opened: true })
    expect(nextPeriodWord(move)).toBe('Next period \u00b7 Morning')
  })

  test('(b) the second finished: the third, the active one', () => {
    expect(go([EARLY], waitingIn(EARLY, MIDDAY))).toEqual({ to: MIDDAY, opened: true })
  })

  test('(c) every opened period after it finished: the next to open, unnamed', () => {
    const move = go([EARLY], waitingIn(EARLY, AFTERNOON))
    expect(move).toEqual({ to: AFTERNOON, opened: false })
    expect(nextPeriodWord(move)).toBe('Next period')
    // One still to open is no "unfinished" one, whatever waits in it.
    expect(go([EARLY], waitingIn(EARLY, EVENING))?.to).toBe(AFTERNOON)
  })

  test('after the last period opened: an unfinished one first, else the last', () => {
    expect(go([EARLY], waitingIn(EARLY, AFTERNOON, EVENING), at(21))?.to).toBe(AFTERNOON)
    expect(go([EARLY], waitingIn(EARLY, EVENING), at(21))?.to).toBe(EVENING)
    expect(go([EARLY], waitingIn(EARLY), at(21))).toEqual({ to: EVENING, opened: true })
    expect(go([EVENING], waitingIn(EARLY, EVENING), at(21))).toBeNull()
  })

  test('never an earlier period, however unfinished', () => {
    expect(go([MIDDAY], waitingIn(EARLY, MORNING, MIDDAY))?.to).toBe(AFTERNOON)
  })

  test('a selection of several periods goes on from the latest of them', () => {
    expect(go([EARLY, MORNING], waitingIn(EARLY, MORNING, MIDDAY))?.to).toBe(MIDDAY)
    expect(go([EARLY, MIDDAY], waitingIn(EARLY, MORNING, MIDDAY))?.to).toBe(AFTERNOON)
  })

  test('the moved items don’t count: a period with only them waiting is no destination', () => {
    expect(go([EARLY, MORNING], waitingIn(EARLY, MORNING))?.to).toBe(AFTERNOON)
  })

  test('a period opens at its minute', () => {
    expect(go([MORNING], waitingIn(MIDDAY), at(11, 59))).toEqual({ to: MIDDAY, opened: false })
    expect(go([MORNING], waitingIn(MIDDAY), at(12))).toEqual({ to: MIDDAY, opened: true })
  })

  test('unfinishedPeriods: any reminder, High and Urgent too, or a waiting prompt; never Anytime', () => {
    const ids = unfinishedPeriods([
      { slot: EARLY, reminders: [{ id: 1, priority: 4 }] },
      { slot: MORNING, reminders: [], prompts: [waiting] },
      { slot: MIDDAY, reminders: [], prompts: [{ considered: true, done: false }] },
      { slot: AFTERNOON, reminders: [], prompts: [{ considered: false, done: true }] },
      { slot: EVENING, reminders: [], considered: 3 },
      { slot: null, reminders: [{ id: 2 }] },
    ])
    expect([...ids]).toEqual([EARLY.id, MORNING.id])
    // High only, then prompt only: each stops the move.
    expect(
      go([EARLY], unfinishedPeriods([{ slot: MORNING, reminders: [{ priority: 3 }] }]))?.to,
    ).toBe(MORNING)
    expect(
      go([EARLY], unfinishedPeriods([{ slot: MORNING, reminders: [], prompts: [waiting] }]))?.to,
    ).toBe(MORNING)
  })

  test('a 01:00 period after a 03:00 day start is the latest: opened and unfinished only past midnight', () => {
    const late = slot(6, 'Late night', '01:00')
    const slots = [...SLOTS, late]
    const all = waitingIn(EVENING, late)
    const to = (now: Date, unfinished = all) =>
      nextPeriodMove([AFTERNOON], slots, unfinished, now, tz, '03:00')
    expect(to(at(21))).toEqual({ to: EVENING, opened: true })
    expect(to(at(21), waitingIn(late))).toEqual({ to: late, opened: false })
    expect(to(at(1, 30, 16))).toEqual({ to: EVENING, opened: true })
    expect(to(at(1, 30, 16), waitingIn(late))).toEqual({ to: late, opened: true })
  })

  test('the sweep goes there too: the first period’s waiting rows into the second', () => {
    const sweep = periodSweep(
      { slot: EARLY, reminders: [{ id: 1 }], prompts: [waiting] },
      SLOTS,
      waitingIn(EARLY, MORNING, MIDDAY),
      at(13),
      tz,
      '03:00',
    )
    expect(sweep).toEqual({ to: MORNING, opened: true, reminders: [{ id: 1 }], prompts: [waiting] })
  })
})

type Row = { id: number; priority: number | null }
type Group = {
  slot: TimeSlot | null
  reminders: Row[]
  count: number
  prompts: QuotaPrompt[]
}
const group = (s: TimeSlot | null, reminders: Row[], prompts: QuotaPrompt[] = []): Group => ({
  slot: s,
  reminders,
  count: reminders.length,
  prompts,
})
const prompt = (key: string, slotId: number): QuotaPrompt =>
  ({
    prompt_key: key,
    slot_id: slotId,
    task_id: 50,
    title: 'Stretch',
    priority: 0,
    number: null,
  }) as unknown as QuotaPrompt

describe('RM-ML-03 applyDayMoves draws a move before the server confirms it', () => {
  const base = () => [
    group(MORNING, [
      { id: 1, priority: 0 },
      { id: 2, priority: 0 },
    ]),
    group(AFTERNOON, [
      { id: 3, priority: 0 },
      { id: 4, priority: 0 },
    ]),
    group(EVENING, [], [prompt('q:50:-:2026-01-15', EVENING.id)]),
    group(null, []),
  ]

  test('a reminder moves into its period in the server order (priority, then id)', () => {
    const out = applyDayMoves(base(), new Map([[2, AFTERNOON.id]]))
    expect(out[0].reminders.map((r) => r.id)).toEqual([1])
    expect(out[0].count).toBe(1)
    expect(out[1].reminders.map((r) => r.id)).toEqual([2, 3, 4])
    expect(out[1].count).toBe(3)
  })

  test('a higher priority goes first', () => {
    const high = applyDayMoves(
      [group(MORNING, [{ id: 9, priority: 3 }]), group(AFTERNOON, [{ id: 3, priority: 0 }])],
      new Map([[9, AFTERNOON.id]]),
    )
    expect(high[1].reminders.map((r) => r.id)).toEqual([9, 3])
    const low = applyDayMoves(
      [group(MORNING, [{ id: 9, priority: 1 }]), group(AFTERNOON, [{ id: 3, priority: 0 }])],
      new Map([[9, AFTERNOON.id]]),
    )
    // Low (1) ranks below unset (0).
    expect(low[1].reminders.map((r) => r.id)).toEqual([3, 9])
  })

  test('idempotent: a payload that already has it is unchanged', () => {
    const once = applyDayMoves(base(), new Map([[2, AFTERNOON.id]]))
    expect(applyDayMoves(once, new Map([[2, AFTERNOON.id]]))).toEqual(once)
  })

  test('a prompt moves by its key; an unknown id or a missing period is skipped', () => {
    const out = applyDayMoves(
      base(),
      new Map<number | string, number>([
        ['q:50:-:2026-01-15', AFTERNOON.id],
        [77, EVENING.id],
        [1, 999],
      ]),
    )
    expect(out[1].prompts.map((p) => [p.prompt_key, p.slot_id])).toEqual([
      ['q:50:-:2026-01-15', AFTERNOON.id],
    ])
    expect(out[2].prompts).toEqual([])
    expect(out[0].reminders.map((r) => r.id)).toEqual([1, 2])
  })
})

describe('RM-ML-04 the toast is the server’s own words', () => {
  test('one, and several', () => {
    expect(moveMessage(['Water the ferns'], 'Evening')).toBe(
      describeMove(['Water the ferns'], 'Evening'),
    )
    expect(moveMessage(['a', 'b', 'c'], 'Midday')).toBe(describeMove(['a', 'b', 'c'], 'Midday'))
  })
})

describe('RM-ML-05 parity: the web offers exactly the periods the server accepts', () => {
  beforeEach(() => {
    vi.setSystemTime(at(8))
    setupTestDb()
  })
  afterEach(() => vi.useRealTimers())
  afterAll(() => teardownTestDb())

  /** A one-off reminder at `hour`:30 today; invented title. */
  const reminder = (hour: number) =>
    createTask({
      userId: TEST_USER_ID,
      userTimezone: tz,
      input: { title: 'Wind the clock', is_reminder: true, due_at: at(hour, 30).toISOString() },
    })

  const periodOf = (id: number, now: Date): TimeSlot | null | undefined =>
    getRemindersBySlot(TEST_USER_ID, tz, now).find((g) => g.reminders.some((t) => t.id === id))
      ?.slot

  // A reminder in each of Morning, Midday and Afternoon, at several moments of the day.
  for (const [hour, nowHour] of [
    [9, 10],
    [12, 10],
    [9, 13],
    [16, 17],
    [7, 21],
    // After the last period opened: the server takes a move into it (RM-ML-08).
    [12, 21],
  ] as const) {
    test(`a ${hour}:30 reminder at ${nowHour}:00`, () => {
      const now = at(nowHour)
      vi.setSystemTime(now)
      const slots = listTimeSlots(TEST_USER_ID)
      const dayStart = dayBoundaryForUser(TEST_USER_ID)
      for (const target of slots) {
        const r = reminder(hour)
        const current = periodOf(r.id, now) ?? null
        const offered = movePeriodsToday(current, slots, now, tz, dayStart).some(
          (s) => s.id === target.id,
        )
        const call = () =>
          moveForToday({
            userId: TEST_USER_ID,
            userTimezone: tz,
            ids: [r.id],
            promptKeys: [],
            slotId: target.id,
            now,
          })
        if (offered) expect(call().slot.id, target.label).toBe(target.id)
        else expect(call, target.label).toThrow(ValidationError)
      }
    })
  }
})
