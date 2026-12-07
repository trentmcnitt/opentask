/**
 * UR-RT: undo and redo round trips through the REAL mutations, for the
 * actions no other test reverses end to end (cleanup audit GAP-4): restore,
 * create, delete, a task segment's consider, and a snooze.
 *
 * Each test runs the mutation, then executeUndo (the tasks as read equal the
 * state before the mutation), then executeRedo (they equal the state after
 * it). Tasks are compared as the app reads them, `updated_at` left out (see
 * `state`). Every test also has an untouched BYSTANDER task, so an undo or
 * redo that reaches past its own task shows up. ur-undo.test.ts's UR-001..009 test the undo ENGINE with hand-logged
 * entries; these run the mutation that writes the entry.
 *
 * The clock is frozen on Thursday 2026-01-15, 10:00 Chicago. Titles are
 * synthetic.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { getDb } from '@/core/db'
import { createTask, deleteTask, getTaskById, restoreTask, snoozeTask } from '@/core/tasks'
import { considerTasks } from '@/core/tasks/task-segments'
import { executeRedo, executeUndo } from '@/core/undo'
import { setupTestDb, teardownTestDb, TEST_TIMEZONE, TEST_USER_ID } from '../helpers/setup'

const NOW = new Date('2026-01-15T16:00:00Z')
const TOMORROW_9 = '2026-01-16T15:00:00Z'
const base = { userId: TEST_USER_ID, userTimezone: TEST_TIMEZONE }

/**
 * Every task as the app reads it (`getTaskById`), and every completion row.
 * The Task, not the raw row: a target move checkpoints the values the read
 * derives (attempts, `target_day_first_at`), so undo may store a derived value
 * where the column held NULL, with the task reading the same. `updated_at` is
 * left out (undo and redo stamp it).
 */
function state() {
  const db = getDb()
  const ids = (db.prepare('SELECT id FROM tasks ORDER BY id').all() as { id: number }[]).map(
    (r) => r.id,
  )
  const tasks = ids.map((id) => {
    const { updated_at: _stamp, ...task } = getTaskById(id)!
    return task as Record<string, unknown>
  })
  const completions = db.prepare('SELECT * FROM completions ORDER BY id').all()
  return { tasks, completions }
}

function entryCount(): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM undo_log').get() as { n: number }).n
}

function lastEntry(): { action: string; fields_changed: string } {
  return getDb()
    .prepare('SELECT action, fields_changed FROM undo_log ORDER BY id DESC LIMIT 1')
    .get() as { action: string; fields_changed: string }
}

function deletedAt(id: number): string | null {
  return (
    getDb().prepare('SELECT deleted_at FROM tasks WHERE id = ?').get(id) as {
      deleted_at: string | null
    }
  ).deleted_at
}

/** Run the mutation, then undo and redo it, checking the tasks at each step. */
function roundTrip(mutate: () => unknown, action: string) {
  const before = state()
  const entries = entryCount()
  mutate()
  const after = state()
  expect(after).not.toEqual(before)
  expect(entryCount()).toBe(entries + 1)
  expect(lastEntry().action).toBe(action)
  expect(executeUndo(TEST_USER_ID)).not.toBeNull()
  expect(state()).toEqual(before)
  expect(executeRedo(TEST_USER_ID)).not.toBeNull()
  expect(state()).toEqual(after)
}

describe('UR-RT: undo and redo round trips of real mutations', () => {
  beforeEach(() => {
    vi.setSystemTime(NOW)
    setupTestDb()
    createTask({ ...base, input: { title: 'Wind the hall clock', due_at: TOMORROW_9 } })
  })

  afterEach(() => {
    teardownTestDb()
    vi.useRealTimers()
  })

  test('UR-RT01 delete: undo brings the task back, redo trashes it again', () => {
    const t = createTask({ ...base, input: { title: 'Prune the roses' } })
    roundTrip(() => deleteTask({ userId: TEST_USER_ID, taskId: t.id }), 'delete')
    expect(deletedAt(t.id)).not.toBeNull()
  })

  test('UR-RT02 restore: undo sends the task back to the trash, redo restores it', () => {
    const t = createTask({ ...base, input: { title: 'Defrost the freezer' } })
    deleteTask({ userId: TEST_USER_ID, taskId: t.id })
    roundTrip(() => restoreTask({ userId: TEST_USER_ID, taskId: t.id }), 'restore')
    expect(deletedAt(t.id)).toBeNull()
  })

  test('UR-RT03 create: undo trashes the new task, redo brings it back', () => {
    const before = state()
    const entries = entryCount()
    const id = createTask({ ...base, input: { title: 'Order the seeds' } }).id
    const after = state()
    expect(entryCount()).toBe(entries + 1)
    expect(lastEntry().action).toBe('create')
    expect(executeUndo(TEST_USER_ID)).not.toBeNull()
    // There is no before-state for a new task: undo soft-deletes it, and
    // changes nothing else (the bystander included).
    expect(deletedAt(id)).not.toBeNull()
    const undone = state()
    expect(undone.tasks.filter((r) => r.id !== id)).toEqual(before.tasks)
    expect(undone.tasks.find((r) => r.id === id)).toEqual({
      ...after.tasks.find((r) => r.id === id),
      deleted_at: deletedAt(id),
    })
    expect(executeRedo(TEST_USER_ID)).not.toBeNull()
    expect(state()).toEqual(after)
  })

  test("UR-RT04 a segment's consider: undo takes the stamp and the count back, redo puts them", () => {
    const t = createTask({ ...base, input: { title: 'Clear the gutters' } })
    roundTrip(() => considerTasks(TEST_USER_ID, [t.id]), 'task_segment')
    const row = getDb()
      .prepare('SELECT last_considered_at, consider_count FROM tasks WHERE id = ?')
      .get(t.id)
    expect(row).toEqual({ last_considered_at: NOW.toISOString(), consider_count: 1 })
  })

  test('UR-RT05 snooze: one edit entry naming the target; undo and redo move it back and forth', () => {
    const t = createTask({
      ...base,
      input: { title: 'Call the plumber', due_at: NOW.toISOString() },
    })
    // Later than the create, so the target's set-time differs: an undo that
    // lost `target_set_at` would leave the snooze's stamp.
    vi.setSystemTime(new Date(NOW.getTime() + 90 * 60_000))
    // A snooze is a move of the target through updateTask (§6), so it logs an 'edit'.
    roundTrip(() => snoozeTask({ ...base, taskId: t.id, until: TOMORROW_9 }), 'edit')
    expect(JSON.parse(lastEntry().fields_changed)).toContain('due_at')
    expect(
      (getDb().prepare('SELECT due_at FROM tasks WHERE id = ?').get(t.id) as { due_at: string })
        .due_at,
    ).toBe(TOMORROW_9)
  })
})
