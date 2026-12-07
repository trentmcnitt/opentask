/**
 * DI-A01–A03: every core mutation's writes and its undo entry commit together,
 * or not at all (AGENTS.md, Critical Requirements: "Every mutation must be
 * atomic and logged for undo").
 *
 * No mocks of the database: a SQLite trigger makes one write fail, and the
 * test checks that the whole call rolled back.
 *
 *   DI-A01  the undo entry's INSERT fails → the call throws and every table
 *           it could have touched is exactly as it was. Catches a mutation
 *           that writes its rows first and logs outside the transaction.
 *   DI-A02  the undo entry goes in, then the NEXT write to tasks,
 *           completions, progress_events, time_slots, users, user_daily_stats
 *           or activity_log fails → if the call throws, again nothing is
 *           left behind. Catches the opposite order, a log written first
 *           and the rows after, outside it.
 *   DI-A03  without a forced failure, each call writes exactly ONE undo entry,
 *           with its action — including the "nothing changed" calls AGENTS.md
 *           requires an entry for (a −1 at zero, putting back a prompt that is
 *           already waiting), so the toast's Undo never reverses the action
 *           before.
 *
 * A row that fails here is a real atomicity bug: report it, never weaken the
 * row. The clock is frozen on Thursday 2026-01-15, 10:00 Chicago; the test
 * user has the five default periods (Morning 09:00, Afternoon 16:00, …).
 * All titles are synthetic.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'

import { getDb } from '@/core/db'
import {
  bulkDelete,
  bulkDone,
  bulkEdit,
  bulkSnooze,
  createTask,
  deleteTask,
  markDone,
  markUndone,
  restoreTask,
  snoozeTask,
  updateTask,
} from '@/core/tasks'
import { skipOccurrence } from '@/core/tasks/skip'
import { skipUntil } from '@/core/tasks/skip-until'
import { incrementProgress } from '@/core/tasks/progress'
import { actOnPrompts, restorePrompts } from '@/core/tasks/quota-prompt-actions'
import { considerTasks, deferTasks } from '@/core/tasks/task-segments'
import { moveForToday } from '@/core/tasks/reminder-move'
import { deckTasks } from '@/core/tasks/deck'
import { runRolloverNow } from '@/core/tasks/rollover-now'
import { deleteTimeSlot, updateTimeSlot } from '@/core/time-slots/edit'
import { listTimeSlots } from '@/core/time-slots'
import { promptKey } from '@/lib/quota-prompts'
import type { Task } from '@/types'
import { setupTestDb, teardownTestDb, TEST_TIMEZONE, TEST_USER_ID } from '../helpers/setup'

const NOW = new Date('2026-01-15T16:00:00Z')
const TODAY = '2026-01-15'
const TOMORROW_9 = '2026-01-16T15:00:00Z'
const base = { userId: TEST_USER_ID, userTimezone: TEST_TIMEZONE }

/** Every table a mutation here may write. */
const TABLES = [
  'tasks',
  'completions',
  'progress_events',
  'time_slots',
  'users',
  'user_daily_stats',
  'activity_log',
  'undo_log',
]

function dump(): Record<string, unknown[]> {
  const db = getDb()
  return Object.fromEntries(
    TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]),
  )
}

function undoEntries(): { action: string }[] {
  return getDb().prepare('SELECT action FROM undo_log ORDER BY id').all() as { action: string }[]
}

/** DI-A01: the undo entry's own INSERT fails. */
function failTheUndoEntry() {
  getDb().exec(
    "CREATE TRIGGER zz_fail_undo BEFORE INSERT ON undo_log BEGIN SELECT RAISE(ABORT, 'forced: undo entry'); END",
  )
}

/** DI-A02: the undo entry goes in, then the next write to any other table fails. */
function failTheWriteAfterTheUndoEntry() {
  const db = getDb()
  db.exec('CREATE TABLE zz_armed (x INTEGER)')
  db.exec(
    'CREATE TRIGGER zz_arm AFTER INSERT ON undo_log BEGIN INSERT INTO zz_armed VALUES (1); END',
  )
  const writes = [
    'INSERT ON tasks',
    'UPDATE ON tasks',
    'INSERT ON completions',
    'INSERT ON progress_events',
    'INSERT ON user_daily_stats',
    'UPDATE ON user_daily_stats',
    'UPDATE ON time_slots',
    'DELETE ON time_slots',
    'UPDATE ON users',
    'INSERT ON activity_log',
  ]
  writes.forEach((w, i) =>
    db.exec(
      `CREATE TRIGGER zz_after_${i} BEFORE ${w} WHEN EXISTS (SELECT 1 FROM zz_armed) BEGIN SELECT RAISE(ABORT, 'forced: write after undo entry'); END`,
    ),
  )
}

function task(title: string, input: Record<string, unknown> = {}): Task {
  return createTask({ ...base, input: { title, ...input } })
}

function repeating(title: string): Task {
  return task(title, { rrule: 'FREQ=DAILY', due_at: TOMORROW_9 })
}

function weeklyQuota(title: string): Task {
  return task(title, { rrule: 'FREQ=WEEKLY', progress_target: 3, is_tracked: true })
}

function slotId(label: string): number {
  const slot = listTimeSlots(TEST_USER_ID).find((s) => s.label === label)
  if (!slot) throw new Error(`no slot ${label}`)
  return slot.id
}

function withTaskQueue() {
  vi.stubEnv('OPENTASK_TASK_QUEUE', '1')
}

interface Row {
  name: string
  /** The undo action the call logs. */
  action: string
  /** Builds the fixtures (before any trigger) and returns the call under test. */
  setup: () => () => unknown
}

const ROWS: Row[] = [
  { name: 'createTask', action: 'create', setup: () => () => task('Sort the mail') },
  {
    name: 'updateTask',
    action: 'edit',
    setup: () => {
      const t = task('Oil the hinge')
      return () => updateTask({ ...base, taskId: t.id, input: { title: 'Oil the gate' } })
    },
  },
  {
    name: 'markDone (one-off)',
    action: 'done',
    setup: () => {
      const t = task('Mend the fence', { due_at: TOMORROW_9 })
      return () => markDone({ ...base, taskId: t.id })
    },
  },
  {
    name: 'markDone (repeating)',
    action: 'done',
    setup: () => {
      const t = repeating('Feed the fish')
      return () => markDone({ ...base, taskId: t.id })
    },
  },
  {
    name: 'markUndone',
    action: 'undone',
    setup: () => {
      const t = task('Patch the tyre')
      markDone({ ...base, taskId: t.id })
      return () => markUndone({ ...base, taskId: t.id })
    },
  },
  {
    // A snooze is a move of the target through updateTask (§6, no snooze
    // state), so it logs an 'edit'.
    name: 'snoozeTask',
    action: 'edit',
    setup: () => {
      const t = task('Wash the car', { due_at: NOW.toISOString() })
      return () => snoozeTask({ ...base, taskId: t.id, until: TOMORROW_9 })
    },
  },
  {
    name: 'deleteTask',
    action: 'delete',
    setup: () => {
      const t = task('Drop off the parcel')
      return () => deleteTask({ userId: TEST_USER_ID, taskId: t.id })
    },
  },
  {
    name: 'restoreTask',
    action: 'restore',
    setup: () => {
      const t = task('Book the hall')
      deleteTask({ userId: TEST_USER_ID, taskId: t.id })
      return () => restoreTask({ userId: TEST_USER_ID, taskId: t.id })
    },
  },
  {
    name: 'skipOccurrence',
    action: 'skip',
    setup: () => {
      const t = repeating('Water the basil')
      return () => skipOccurrence({ ...base, taskId: t.id })
    },
  },
  {
    name: 'skipUntil',
    action: 'bulk_skip',
    setup: () => {
      const t = repeating('Sweep the porch')
      return () => skipUntil({ ...base, taskIds: [t.id], until: '2026-01-19' })
    },
  },
  {
    name: 'bulkDone',
    action: 'bulk_done',
    setup: () => {
      const ids = [task('Fold the towels').id, task('Rinse the jars').id]
      return () => bulkDone({ ...base, taskIds: ids })
    },
  },
  {
    name: 'bulkSnooze',
    action: 'bulk_snooze',
    setup: () => {
      const due = { due_at: NOW.toISOString() }
      const ids = [task('Tune the bike', due).id, task('Label the boxes', due).id]
      return () => bulkSnooze({ ...base, taskIds: ids, until: TOMORROW_9 })
    },
  },
  {
    name: 'bulkEdit',
    action: 'bulk_edit',
    setup: () => {
      const ids = [task('Clean the grill').id, task('Hang the frame').id]
      return () => bulkEdit({ ...base, taskIds: ids, changes: { priority: 3 } })
    },
  },
  {
    name: 'bulkDelete',
    action: 'bulk_delete',
    setup: () => {
      const ids = [task('Shred the receipts').id, task('Empty the shed').id]
      return () => bulkDelete({ userId: TEST_USER_ID, taskIds: ids })
    },
  },
  {
    name: 'incrementProgress (+1)',
    action: 'progress',
    setup: () => {
      const q = weeklyQuota('Swim laps')
      return () => incrementProgress({ userId: TEST_USER_ID, taskId: q.id, delta: 1 })
    },
  },
  {
    name: 'incrementProgress (−1 at zero: nothing changes, still one entry)',
    action: 'progress',
    setup: () => {
      const q = weeklyQuota('Bake bread')
      return () => incrementProgress({ userId: TEST_USER_ID, taskId: q.id, delta: -1 })
    },
  },
  {
    name: 'quota prompt: consider',
    action: 'quota_prompt',
    setup: () => {
      const q = weeklyQuota('Call a friend')
      const key = promptKey(q.id, 0, TODAY)
      return () => actOnPrompts({ ...base, actions: [{ key, did: false }] })
    },
  },
  {
    name: 'quota prompt: did it',
    action: 'quota_prompt',
    setup: () => {
      const q = weeklyQuota('Practise scales')
      const key = promptKey(q.id, 0, TODAY)
      return () => actOnPrompts({ ...base, actions: [{ key, did: true }] })
    },
  },
  {
    name: 'quota prompt: put back',
    action: 'quota_prompt',
    setup: () => {
      const q = weeklyQuota('Read a chapter')
      const key = promptKey(q.id, 0, TODAY)
      actOnPrompts({ ...base, actions: [{ key, did: false }] })
      return () => restorePrompts({ ...base, keys: [key] })
    },
  },
  {
    name: 'quota prompt: put back one already waiting (nothing changes, still one entry)',
    action: 'quota_prompt',
    setup: () => {
      const q = weeklyQuota('Stretch')
      return () => restorePrompts({ ...base, keys: [promptKey(q.id, 0, TODAY)] })
    },
  },
  {
    name: 'considerTasks (a segment circle)',
    action: 'task_segment',
    setup: () => {
      const t = task('Sharpen the knives')
      return () => considerTasks(TEST_USER_ID, [t.id])
    },
  },
  {
    name: 'deferTasks (Not today)',
    action: 'task_segment',
    setup: () => {
      const t = task('Polish the shoes')
      return () => deferTasks(TEST_USER_ID, [t.id])
    },
  },
  {
    name: 'moveForToday (a reminder to another period)',
    action: 'reminder_move',
    setup: () => {
      const r = task('Wind the clock', { is_reminder: true, due_at: '2026-01-15T15:30:00Z' })
      const slot = slotId('Afternoon')
      return () => moveForToday({ ...base, ids: [r.id], promptKeys: [], slotId: slot, now: NOW })
    },
  },
  {
    name: 'deckTasks',
    action: 'deck',
    setup: () => {
      withTaskQueue()
      const t = task('Repot the fern')
      return () =>
        deckTasks({ userId: TEST_USER_ID, timezone: TEST_TIMEZONE, ids: [t.id], day: '2026-01-17' })
    },
  },
  {
    name: 'runRolloverNow',
    action: 'task_rollover',
    setup: () => {
      withTaskQueue()
      // A below-High one-off whose target is before now: stripped to the queue.
      task('Check the mailbox', { due_at: '2026-01-15T14:00:00Z' })
      return () => runRolloverNow({ userId: TEST_USER_ID, now: NOW })
    },
  },
  {
    name: 'updateTimeSlot (a retime)',
    action: 'time_slot_edit',
    setup: () => {
      task('Stretch the calves', { is_reminder: true, due_at: '2026-01-15T15:00:00Z' })
      const slot = slotId('Morning')
      return () => updateTimeSlot({ ...base, slotId: slot, input: { start_time: '09:30' } })
    },
  },
  {
    name: 'deleteTimeSlot',
    action: 'time_slot_delete',
    setup: () => {
      task('Close the blinds', { is_reminder: true, due_at: '2026-01-15T22:00:00Z' })
      const slot = slotId('Afternoon')
      return () => deleteTimeSlot({ ...base, slotId: slot })
    },
  },
]

describe('DI-A: a mutation and its undo entry commit together', () => {
  beforeEach(() => {
    vi.setSystemTime(NOW)
    setupTestDb()
  })

  afterEach(() => {
    teardownTestDb()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  test.each(ROWS)('DI-A01 $name: the undo entry fails → nothing is written', ({ setup }) => {
    const call = setup()
    failTheUndoEntry()
    const before = dump()
    expect(call).toThrow('forced: undo entry')
    expect(dump()).toEqual(before)
  })

  test.each(ROWS)(
    'DI-A02 $name: a write after the undo entry fails → nothing is written',
    ({ setup }) => {
      const call = setup()
      failTheWriteAfterTheUndoEntry()
      const before = dump()
      let threw = false
      try {
        call()
      } catch (err) {
        threw = true
        expect(String(err)).toContain('forced: write after undo entry')
      }
      if (threw) expect(dump()).toEqual(before)
    },
  )

  test.each(ROWS)('DI-A03 $name: writes exactly one undo entry ($action)', ({ setup, action }) => {
    const call = setup()
    const before = undoEntries().length
    call()
    expect(undoEntries().slice(before)).toEqual([{ action }])
  })
})
