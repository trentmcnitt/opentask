/**
 * Bulk delete behavioral tests (BO-D01 through BO-D03)
 *
 * Bulk delete is the select bar's Trash. AGENTS.md's Critical Requirements say every
 * deletion is a soft delete (`deleted_at`) and every mutation is undoable; these pin both
 * for `bulkDelete`, which nothing else checked: with its UPDATE turned into a hard DELETE,
 * or with undo skipping `bulk_delete` entries, the rest of the suite stayed green.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { getDb } from '@/core/db'
import { createTask, getTaskById, getTasks } from '@/core/tasks'
import { bulkDelete } from '@/core/tasks/bulk'
import { markDone } from '@/core/tasks/mark-done'
import { executeUndo, executeRedo, getUndoHistory } from '@/core/undo'
import { ValidationError } from '@/core/errors'
import {
  setupTestDb,
  teardownTestDb,
  seedTestUser,
  seedTestProject,
  seedTestLabels,
  localTime,
  TEST_USER_ID,
  TEST_TIMEZONE,
} from '../helpers/setup'

type Row = Record<string, unknown>

function taskRow(id: number): Row | undefined {
  return getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined
}

function completionRows(ids: number[]): Row[] {
  return getDb()
    .prepare(
      `SELECT * FROM completions WHERE task_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
    )
    .all(...ids) as Row[]
}

/** Every column but the ones named, so a test can say exactly what a step may change. */
function without(row: Row | undefined, ...keys: string[]): Row {
  const copy = { ...row }
  for (const key of keys) delete copy[key]
  return copy
}

function trashedIds(): number[] {
  return getTasks({ userId: TEST_USER_ID, trashed: true }).map((t) => t.id)
}

function openIds(): number[] {
  return getTasks({ userId: TEST_USER_ID }).map((t) => t.id)
}

const CREATED_AT = '2026-01-15T16:00:00.000Z'
const DELETED_AT = '2026-01-15T17:00:00.000Z'
const UNDONE_AT = '2026-01-15T18:00:00.000Z'
const REDONE_AT = '2026-01-15T19:00:00.000Z'

/** Three tasks with fields set, one of them repeating with a completion behind it. */
function seedTasks(): number[] {
  seedTestLabels(['errand', 'paperwork'])
  const oneOff = createTask({
    userId: TEST_USER_ID,
    userTimezone: TEST_TIMEZONE,
    input: {
      title: 'Return the borrowed ladder',
      notes: 'Garage, top shelf',
      priority: 3,
      labels: ['errand'],
      due_at: localTime(14, 0, 1),
      deadline_at: localTime(18, 0, 3),
    },
  })
  const repeating = createTask({
    userId: TEST_USER_ID,
    userTimezone: TEST_TIMEZONE,
    input: {
      title: 'Water the fern',
      due_at: localTime(8, 0),
      rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0',
    },
  })
  markDone({ userId: TEST_USER_ID, userTimezone: TEST_TIMEZONE, taskId: repeating.id })
  const undated = createTask({
    userId: TEST_USER_ID,
    userTimezone: TEST_TIMEZONE,
    input: { title: 'Sort the receipts drawer', labels: ['paperwork'], priority: 1 },
  })
  return [oneOff.id, repeating.id, undated.id]
}

describe('Bulk delete (BO-D)', () => {
  beforeEach(() => {
    vi.setSystemTime(new Date(CREATED_AT))
    setupTestDb()
  })

  afterEach(() => {
    vi.useRealTimers()
    teardownTestDb()
  })

  test('BO-D01: bulkDelete soft-deletes: every row and field stays, completions kept', () => {
    const ids = seedTasks()
    const before = ids.map(taskRow)
    const completionsBefore = completionRows(ids)
    expect(completionsBefore).toHaveLength(1)

    vi.setSystemTime(new Date(DELETED_AT))
    const result = bulkDelete({ userId: TEST_USER_ID, taskIds: ids })
    expect(result.tasksAffected).toBe(3)

    ids.forEach((id, i) => {
      const after = taskRow(id)
      // The row is still there, with deleted_at stamped and nothing else changed.
      expect(after).toBeDefined()
      expect(after!.deleted_at).toBe(DELETED_AT)
      expect(without(after, 'deleted_at', 'updated_at')).toEqual(
        without(before[i], 'deleted_at', 'updated_at'),
      )
      expect(getTaskById(id)?.deleted_at).toBe(DELETED_AT)
    })

    // In the trash, out of the open list.
    expect(trashedIds().sort()).toEqual([...ids].sort())
    expect(openIds().filter((id) => ids.includes(id))).toEqual([])

    // History stays: the repeating task's completion is untouched.
    expect(completionRows(ids)).toEqual(completionsBefore)
  })

  test('BO-D02: one undo restores every task exactly; redo trashes them again', () => {
    const ids = seedTasks()
    const before = ids.map(taskRow)

    vi.setSystemTime(new Date(DELETED_AT))
    bulkDelete({ userId: TEST_USER_ID, taskIds: ids })

    // One undo entry for the whole batch, one snapshot per task.
    const [entry] = getUndoHistory(TEST_USER_ID, 1)
    expect(entry.action).toBe('bulk_delete')
    expect(entry.snapshot.map((s) => s.task_id).sort()).toEqual([...ids].sort())

    vi.setSystemTime(new Date(UNDONE_AT))
    const undo = executeUndo(TEST_USER_ID)
    expect(undo?.undone_action).toBe('bulk_delete')
    expect(undo?.tasks_affected).toBe(3)
    ids.forEach((id, i) => {
      const restored = taskRow(id)
      expect(restored!.deleted_at).toBeNull()
      expect(without(restored, 'updated_at')).toEqual(without(before[i], 'updated_at'))
    })
    expect(trashedIds()).toEqual([])
    expect(
      openIds()
        .filter((id) => ids.includes(id))
        .sort(),
    ).toEqual([...ids].sort())

    vi.setSystemTime(new Date(REDONE_AT))
    const redo = executeRedo(TEST_USER_ID)
    expect(redo?.redone_action).toBe('bulk_delete')
    ids.forEach((id, i) => {
      const trashedAgain = taskRow(id)
      // Redo replays the entry's after state: the original deletion time.
      expect(trashedAgain!.deleted_at).toBe(DELETED_AT)
      expect(without(trashedAgain, 'deleted_at', 'updated_at')).toEqual(
        without(before[i], 'deleted_at', 'updated_at'),
      )
    })
    expect(trashedIds().sort()).toEqual([...ids].sort())
  })

  test("BO-D03: another user's task in the batch refuses the whole batch", () => {
    seedTestUser(2, 'second@example.com')
    seedTestProject(2, 'Inbox', 2)
    const mine = createTask({
      userId: TEST_USER_ID,
      userTimezone: TEST_TIMEZONE,
      input: { title: 'Mine to trash' },
    })
    const theirs = createTask({
      userId: 2,
      userTimezone: TEST_TIMEZONE,
      input: { title: 'Not mine', project_id: 2 },
    })
    const undoCount = getUndoHistory(TEST_USER_ID).length

    expect(() => bulkDelete({ userId: TEST_USER_ID, taskIds: [mine.id, theirs.id] })).toThrow(
      ValidationError,
    )

    expect(taskRow(mine.id)!.deleted_at).toBeNull()
    expect(taskRow(theirs.id)!.deleted_at).toBeNull()
    expect(getUndoHistory(TEST_USER_ID)).toHaveLength(undoCount)

    // Their task alone is refused too.
    expect(() => bulkDelete({ userId: TEST_USER_ID, taskIds: [theirs.id] })).toThrow(
      ValidationError,
    )
    expect(taskRow(theirs.id)!.deleted_at).toBeNull()
  })
})
