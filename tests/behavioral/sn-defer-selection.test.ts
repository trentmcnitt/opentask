/**
 * Moving a selection's targets (Trent, 2026-12-09, RULE SEL-MOVE-ASK): Target
 * and Defer on a selection move each task to the chosen time, earlier or
 * later, and ask first when a target still ahead would change. Pure — no DB,
 * no HTTP. `planSelectionMove` decides; the helpers say what is sent and word
 * the toast. (Replaces 2026-10-26's "defer only ever moves a target later".)
 */

import { describe, test, expect } from 'vitest'
import {
  deferLanding,
  moveTimeLabel,
  nothingToDeferMessage,
  planSelectionMove,
  selectionLandings,
  selectionMoveIds,
  selectionMoveSuffix,
  selectionMoves,
  sureSweepMovers,
} from '@/lib/defer-selection'
import type { Task } from '@/types'

const TZ = 'America/Chicago'
// 8:31 AM in Chicago.
const NOW = new Date('2026-12-09T14:31:00.000Z')
// 9:00 AM, 12:00 PM, 7:00 AM that day in Chicago.
const NINE = '2026-12-09T15:00:00.000Z'
const NOON = '2026-12-09T18:00:00.000Z'
const SEVEN = '2026-12-09T13:00:00.000Z'

function task(id: number, due_at: string | null, extra: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    due_at,
    priority: 1,
    deadline_at: null,
    ...extra,
  } as Task
}

const ids = (tasks: { id: number }[]) => tasks.map((t) => t.id)
const moveIds = (moves: { task: Task }[]) => moves.map((m) => m.task.id)

describe('SEL-MOVE-01 planSelectionMove: Target is a pick, earlier or later', () => {
  test('two targets later this morning, targeted 9:00: one already there, one moves earlier — asks', () => {
    const plan = planSelectionMove([task(1, NINE), task(2, NOON)], 'target', NINE, NOW)
    expect(ids(plan.noops)).toEqual([1])
    expect(moveIds(plan.upcoming)).toEqual([2])
    expect(plan.upcoming[0]).toMatchObject({ from: NOON, to: NINE, direction: 'earlier' })
    expect(plan.past).toEqual([])
    expect(plan.ask).toBe(true)
    // Move N counts the real moves; Target sends the no-op too (the pick's stamps).
    expect(selectionMoves(plan, 'all')).toHaveLength(1)
    expect(selectionMoveIds(plan, 'all')).toEqual([1, 2])
    expect(selectionMoveSuffix(plan, 'all')).toBe(' · 1 moved earlier')
  })

  test('past targets move without asking', () => {
    const plan = planSelectionMove([task(1, SEVEN), task(2, SEVEN)], 'target', NINE, NOW)
    expect(moveIds(plan.past)).toEqual([1, 2])
    expect(plan.past[0].direction).toBe('later')
    expect(plan.ask).toBe(false)
    expect(selectionMoveIds(plan, 'all')).toEqual([1, 2])
    expect(selectionMoveSuffix(plan, 'all')).toBe('')
  })

  test('an upcoming target moved later asks too', () => {
    const plan = planSelectionMove([task(1, NINE)], 'target', NOON, NOW)
    expect(plan.upcoming[0]).toMatchObject({ direction: 'later' })
    expect(plan.ask).toBe(true)
  })

  test('an undated task gets a first target, and alone never asks', () => {
    const plan = planSelectionMove([task(1, null)], 'target', NINE, NOW)
    expect(plan.firsts).toHaveLength(1)
    expect(plan.firsts[0]).toMatchObject({ from: null, to: NINE, direction: 'first' })
    expect(plan.undated).toEqual([])
    expect(plan.ask).toBe(false)
    expect(selectionMoveIds(plan, 'all')).toEqual([1])
  })

  test('a no-op selection never asks', () => {
    const plan = planSelectionMove([task(1, NINE)], 'target', NINE, NOW)
    expect(plan.ask).toBe(false)
    expect(selectionMoveIds(plan, 'all')).toEqual([1])
  })

  test('the deadline still caps it: lands at the deadline, said in the toast', () => {
    const deadline = '2026-12-09T16:00:00.000Z' // 10:00 AM
    const plan = planSelectionMove(
      [task(1, SEVEN, { deadline_at: deadline }), task(2, null, { deadline_at: deadline })],
      'target',
      NOON,
      NOW,
    )
    expect(plan.past[0]).toMatchObject({ to: deadline, capped: true })
    expect(plan.firsts[0]).toMatchObject({ to: deadline, capped: true })
    expect(selectionMoveSuffix(plan, 'all')).toBe(' · 2 stopped at their deadline')
    expect(selectionLandings(plan, 'all').get(1)).toBe(deadline)
  })

  test('a target already at its deadline, capped there, is a no-op', () => {
    const deadline = '2026-12-09T16:00:00.000Z'
    const plan = planSelectionMove(
      [task(1, deadline, { deadline_at: deadline })],
      'target',
      NOON,
      NOW,
    )
    expect(ids(plan.noops)).toEqual([1])
  })

  test('Target never parks at the rollover, even with a rollover given', () => {
    const rollover = '2026-12-10T09:00:00.000Z'
    const tomorrow = '2026-12-10T15:00:00.000Z'
    const plan = planSelectionMove([task(1, SEVEN)], 'target', tomorrow, NOW, {
      queueRollover: rollover,
    })
    expect(plan.past[0]).toMatchObject({ to: tomorrow, queued: false })
  })
})

describe('SEL-MOVE-02 planSelectionMove: Defer with a selection moves either way', () => {
  test('no "already later" hold-back: an upcoming target joins the confirmation', () => {
    const plan = planSelectionMove(
      [task(1, SEVEN), task(2, NOON), task(3, null), task(4, NINE)],
      'defer',
      NINE,
      NOW,
    )
    expect(moveIds(plan.past)).toEqual([1])
    expect(moveIds(plan.upcoming)).toEqual([2])
    expect(plan.upcoming[0].direction).toBe('earlier')
    expect(ids(plan.undated)).toEqual([3])
    expect(ids(plan.noops)).toEqual([4])
    expect(plan.ask).toBe(true)
    // Defer sends neither the undated nor the no-op.
    expect(selectionMoveIds(plan, 'all')).toEqual([1, 2])
    expect(selectionMoveSuffix(plan, 'all')).toBe(
      ' · 1 moved earlier · 1 has no target · 1 already there',
    )
  })

  test('Move past only: the upcoming ones are left as they are', () => {
    const plan = planSelectionMove([task(1, SEVEN), task(2, NOON)], 'defer', NINE, NOW)
    expect(selectionMoveIds(plan, 'past')).toEqual([1])
    expect([...selectionLandings(plan, 'past').keys()]).toEqual([1])
    expect(selectionMoveSuffix(plan, 'past')).toBe(' · 1 upcoming left as is')
  })

  test("Target's past only leaves the no-ops and the undated alone too", () => {
    const plan = planSelectionMove(
      [task(1, SEVEN), task(2, NOON), task(3, null), task(4, NINE)],
      'target',
      NINE,
      NOW,
    )
    expect(selectionMoveIds(plan, 'past')).toEqual([1])
    expect(selectionMoveSuffix(plan, 'past')).toBe(' · 1 upcoming left as is · 1 has no target')
  })

  test('the deadline cap is left to the server summary on a defer', () => {
    const deadline = '2026-12-09T16:00:00.000Z'
    const plan = planSelectionMove([task(1, SEVEN, { deadline_at: deadline })], 'defer', NOON, NOW)
    expect(plan.past[0]).toMatchObject({ to: deadline, capped: true })
    expect(selectionMoveSuffix(plan, 'all')).toBe('')
  })

  test('with the task queue on, a below-High deadline-free task landing after the rollover parks there', () => {
    const rollover = '2026-12-10T09:00:00.000Z' // 3:00 AM tomorrow
    const tomorrowNine = '2026-12-10T15:00:00.000Z'
    const tomorrowTen = '2026-12-10T16:00:00.000Z'
    const plan = planSelectionMove(
      [task(1, tomorrowTen), task(2, tomorrowTen, { priority: 3 }), task(3, SEVEN)],
      'defer',
      tomorrowNine,
      NOW,
      { queueRollover: rollover },
    )
    expect(plan.upcoming[0]).toMatchObject({ to: rollover, queued: true, direction: 'earlier' })
    // High lands on the defer time itself.
    expect(plan.upcoming[1]).toMatchObject({ to: tomorrowNine, queued: false })
    expect(plan.past[0]).toMatchObject({ to: rollover, queued: true })
  })

  test('nothing to move: says why', () => {
    const plan = planSelectionMove([task(1, null), task(2, NINE)], 'defer', NINE, NOW)
    expect(selectionMoves(plan, 'all')).toEqual([])
    expect(nothingToDeferMessage(plan)).toBe('Nothing to defer: 1 has no target, 1 already there')
    const two = planSelectionMove([task(1, null), task(2, null)], 'defer', NINE, NOW)
    expect(nothingToDeferMessage(two)).toBe('Nothing to defer: 2 have no target')
  })
})

describe('moveTimeLabel', () => {
  test('today is the time alone; tomorrow and later days say so', () => {
    expect(moveTimeLabel(NOON, TZ, '00:00', NOW)).toBe('12:00 PM')
    expect(moveTimeLabel('2026-12-10T15:00:00.000Z', TZ, '00:00', NOW)).toBe('tomorrow 9:00 AM')
    expect(moveTimeLabel('2026-12-12T15:00:00.000Z', TZ, '00:00', NOW)).toBe('Sat, Dec 12 9:00 AM')
  })

  test('OpenTask days: 1:00 AM before a 3:00 AM day start is still today', () => {
    expect(moveTimeLabel('2026-12-10T07:00:00.000Z', TZ, '03:00', NOW)).toBe('1:00 AM')
  })
})

/**
 * The Defer button draws its move at once (2026-12-01): which overdue rows a
 * sweep is SURE to move, and where a moved row is drawn until the refetch.
 */
describe('sureSweepMovers', () => {
  const NOW = new Date('2026-10-26T18:00:00.000Z')
  const due = '2026-10-26T15:00:00.000Z'
  const row = (id: number, extra: Partial<Task>) =>
    ({ id, due_at: due, priority: 0, deadline_at: null, ...extra }) as Task

  test('below the High tier only: High, Urgent and a passed deadline wait for moved_ids', () => {
    const rows = [
      row(1, { priority: 0 }),
      row(2, { priority: 2 }),
      row(3, { priority: 3 }),
      row(4, { priority: 4 }),
      row(5, { priority: 1, deadline_at: '2026-10-26T12:00:00.000Z' }),
      row(6, { priority: 1, deadline_at: '2026-10-30T12:00:00.000Z' }),
    ]
    expect(sureSweepMovers(rows, NOW).map((t) => t.id)).toEqual([1, 2, 6])
  })

  test('never a reminder or a quota', () => {
    const rows = [
      row(1, { is_reminder: true }),
      row(2, { is_tracked: true, progress_target: 3 } as Partial<Task>),
      row(3, {}),
    ]
    expect(sureSweepMovers(rows, NOW).map((t) => t.id)).toEqual([3])
  })
})

describe('deferLanding', () => {
  const UNTIL = '2026-10-26T23:00:00.000Z'

  const NOW = new Date('2026-10-26T18:00:00.000Z')

  test('the defer time, or a deadline still ahead that comes first', () => {
    expect(deferLanding({ deadline_at: null }, UNTIL, NOW)).toBe(UNTIL)
    expect(deferLanding({ deadline_at: '2026-10-26T20:00:00.000Z' }, UNTIL, NOW)).toBe(
      '2026-10-26T20:00:00.000Z',
    )
    expect(deferLanding({ deadline_at: '2026-10-28T20:00:00.000Z' }, UNTIL, NOW)).toBe(UNTIL)
  })

  test('a deadline already passed does not hold the row back', () => {
    expect(deferLanding({ deadline_at: '2026-10-26T12:00:00.000Z' }, UNTIL, NOW)).toBe(UNTIL)
  })
})
