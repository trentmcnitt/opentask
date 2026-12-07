/**
 * DI-C01–C04: the task column lists agree with schema.sql.
 *
 * Adding a task column means editing several lists by hand: `schema.sql`,
 * `runMigrations`, `TASK_COLUMNS` (what `rowToTask` reads, src/core/tasks/read.ts),
 * `VALID_TASK_COLUMNS` (what undo and redo may write, src/core/undo/apply-fields.ts)
 * and sometimes its `FLAG_COLUMNS` / `JSON_OBJECT_COLUMNS`. Missing the undo
 * allowlist is not "undo does nothing": `applyFieldsToTask` THROWS on an unknown
 * field inside `undoEntry`'s transaction, which rolls back the `undone = 1`
 * write too, so every later Undo finds the same entry and the whole stack is
 * wedged (the `is_tracked` note in apply-fields.ts). Missing a flag or JSON
 * branch throws the same way: better-sqlite3 cannot bind a boolean or an object.
 *
 * These tests read the live schema (`PRAGMA table_info`), so a new column in
 * schema.sql fails here until every list says what it does with it, or an
 * exemption below says why it is left out. Each exemption is checked too, so a
 * stale one fails.
 *
 * `VALID_TASK_COLUMNS` is private; it is probed through `applyFieldsToTask`
 * itself: with an empty state an allowlisted column is a no-op and any other
 * throws, which is exactly the behaviour that wedges the stack.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { getDb } from '@/core/db'
import { getTaskById } from '@/core/tasks'
import { taskColumns } from '@/core/tasks/read'
import { applyFieldsToTask } from '@/core/undo/apply-fields'
import { ValidationError } from '@/core/errors'
import { setupTestDb, teardownTestDb, TEST_USER_ID } from '../helpers/setup'
import type { Task } from '@/types'

/** Schema columns `rowToTask` does not read, and why. */
const NOT_READ: Record<string, string> = {
  deadline_nag_off: 'retired 2026-10-12; kept only so old undo entries naming it still apply',
  snooze_count: 'retired 2026-10-12 (no snooze state); kept only so old undo entries apply',
  round_announced_day: 'push bookkeeping for the open-window round push, never in the API',
}

/** Schema columns undo and redo never write, and why. */
const NOT_UNDOABLE: Record<string, string> = {
  id: 'the row key; applyFieldsToTask skips it',
  user_id: 'a task never changes owner',
  created_at: 'set once at insert; applyFieldsToTask skips it',
  updated_at: 'stamped by applyFieldsToTask itself on every write',
  rolled_over_at:
    'the undo fence witness: written by the rollover; "Roll over now" logs an undo entry but leaves it out',
  round_announced_day: 'push bookkeeping, never in an undo snapshot',
}

/** Columns applyFieldsToTask silently skips rather than throwing on. */
const SKIPPED = new Set(['id', 'created_at'])

/** The bits of `taskColumns()` that are subqueries, not columns. */
const OWNER_FIELDS = [
  ' AS owner_timezone',
  ' AS owner_week_start',
  ' AS owner_rollover_time',
  ' AS owner_check_in_day',
]

function schemaColumns(): string[] {
  return (getDb().prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).map(
    (c) => c.name,
  )
}

function readColumns(): string[] {
  return taskColumns()
    .split(', ')
    .filter((c) => !OWNER_FIELDS.some((f) => c.endsWith(f)))
}

/** True when undo may write `col`: an empty state makes an allowlisted column a no-op. */
function undoAllows(taskId: number, col: string): boolean {
  try {
    applyFieldsToTask(taskId, {}, [col])
    return true
  } catch (err) {
    if (err instanceof ValidationError) return false
    throw err
  }
}

/**
 * One task row with every column set by hand to a non-default value — the
 * flags flipped, the three JSON columns holding objects — so each column's
 * write branch is exercised. Dates are chosen so the values `rowToTask`
 * derives on read (attempts, target_day_first_at) equal the stored ones: the
 * target is ahead of the frozen clock, and its first time is on the same day.
 */
function seedFixtureTask(): number {
  const db = getDb()
  const { lastInsertRowid } = db
    .prepare('INSERT INTO tasks (user_id, project_id, title) VALUES (?, 1, ?)')
    .run(TEST_USER_ID, 'Column fixture')
  const id = Number(lastInsertRowid)
  const values: Record<string, unknown> = {
    original_title: 'column fixture, as typed',
    short_title: 'Fixture',
    done: 0,
    done_at: '2026-01-10T15:00:00Z',
    priority: 2,
    due_at: '2026-01-20T15:00:00Z',
    rrule: 'FREQ=WEEKLY;BYDAY=TU',
    recurrence_mode: 'from_completion',
    anchor_time: '09:00',
    anchor_dow: 2,
    anchor_dom: 20,
    repeat_anchor: 'deadline',
    target_days_before: 1,
    target_time: '09:00',
    target_slot_id: 7,
    repeat_count: 5,
    repeat_count_used: 2,
    repeat_until: '2026-06-30',
    original_due_at: '2026-01-19T15:00:00Z',
    target_day_first_at: '2026-01-20T14:00:00Z',
    deadline_at: '2026-01-21T15:00:00Z',
    horizon: 'weeks',
    horizon_set_at: '2026-01-02T15:00:00Z',
    last_considered_at: '2026-01-14T15:00:00Z',
    segment_deferred_at: '2026-01-13T15:00:00Z',
    segment_targeted_at: '2026-01-12T15:00:00Z',
    target_set_at: '2026-01-11T15:00:00Z',
    deadline_nag_off: 1,
    target_auto: 1,
    occurrence_at: '2026-01-21T15:00:00Z',
    attempts: 3,
    attempts_counted_through: '2026-01-14',
    growth_kept_at: '2026-01-05T15:00:00Z',
    growth_kept_count: 2,
    consider_count: 4,
    new_ended_at: '2026-01-06T15:00:00Z',
    queue_mark: 1,
    try_tomorrow: 1,
    queued_at: '2026-01-08T09:00:00Z',
    queued_from_due_at: '2026-01-07T15:00:00Z',
    rolled_over_at: '2026-01-08T09:00:00Z',
    on_deck_day: '2026-01-22',
    queued_from_deck_day: '2026-01-07',
    lead_days: 3,
    lead_from: '2026-01-18',
    start_date: '2026-01-16',
    round_announced_day: '2026-01-14',
    heads_up: 0,
    last_notified_at: '2026-01-09T15:00:00Z',
    last_critical_alert_at: '2026-01-09T16:00:00Z',
    auto_snooze_minutes: 45,
    deleted_at: '2026-01-14T18:00:00Z',
    archived_at: '2026-01-14T19:00:00Z',
    labels: JSON.stringify(['errand', 'garden']),
    progress_target: 3,
    progress_current: 1,
    skip_count: 2,
    is_reminder: 1,
    is_tracked: 1,
    progress_period_start: '2026-01-12T06:00:00Z',
    quota_prompt_config: JSON.stringify({ enabled: true, slot_id: 3, numbers: { '2': 4 } }),
    // The full shape: the read fills in a missing key, so an older shape
    // would be stored with its defaults after the round trip.
    quota_day_state: JSON.stringify({
      date: '2026-01-15',
      logged: 1,
      did: ['a'],
      considered: ['b'],
      did_applied: { a: 1 },
      moved: { c: 5 },
      moved_at: { c: '2026-01-15T14:00:00Z' },
    }),
    day_move: JSON.stringify({ date: '2026-01-15', slot_id: 5 }),
    completion_count: 6,
    first_completed_at: '2025-12-01T15:00:00Z',
    last_completed_at: '2026-01-13T15:00:00Z',
    notes: 'Fixture notes',
  }
  const cols = Object.keys(values)
  db.prepare(`UPDATE tasks SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(
    ...cols.map((c) => values[c]),
    id,
  )
  return id
}

describe('the task column lists match schema.sql', () => {
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-01-15T16:00:00Z'))
    setupTestDb()
  })

  afterEach(() => {
    teardownTestDb()
    vi.useRealTimers()
  })

  test('DI-C01: rowToTask reads every schema column except the named exemptions', () => {
    const schema = schemaColumns()
    for (const col of Object.keys(NOT_READ)) expect(schema, `NOT_READ.${col}`).toContain(col)
    const expected = schema.filter((c) => !(c in NOT_READ)).sort()
    expect(
      [...readColumns()].sort(),
      'TASK_COLUMNS in src/core/tasks/read.ts is out of step with schema.sql',
    ).toEqual(expected)
  })

  test('DI-C02: undo may write every schema column except the named exemptions', () => {
    const id = seedFixtureTask()
    const schema = schemaColumns()
    const refused = schema.filter((c) => !(c in NOT_UNDOABLE) && !undoAllows(id, c))
    expect(refused, 'missing from VALID_TASK_COLUMNS in src/core/undo/apply-fields.ts').toEqual([])
  })

  test('DI-C03: every undo exemption is a real column the allowlist really refuses', () => {
    const id = seedFixtureTask()
    const schema = schemaColumns()
    for (const col of Object.keys(NOT_UNDOABLE)) {
      expect(schema, `NOT_UNDOABLE.${col}`).toContain(col)
      if (SKIPPED.has(col)) continue
      expect(undoAllows(id, col), `${col} is allowlisted now: drop its exemption`).toBe(false)
    }
    // id and created_at are skipped, never written, whatever the state says.
    const before = getTaskById(id)!
    applyFieldsToTask(id, { id: 9999, created_at: '2000-01-01T00:00:00Z' }, ['id', 'created_at'])
    const after = getTaskById(id)!
    expect(after.created_at).toBe(before.created_at)
  })

  test('DI-C04: every read and undoable column survives an undo of its own value', () => {
    const id = seedFixtureTask()
    const columns = readColumns().filter((c) => !(c in NOT_UNDOABLE))
    const raw = (col: string) =>
      (getDb().prepare(`SELECT ${col} AS v FROM tasks WHERE id = ?`).get(id) as { v: unknown }).v
    for (const col of columns) {
      const before = getTaskById(id)!
      // Without the key in the Task, applyFieldsToTask writes nothing and the
      // round trip would pass vacuously.
      expect(before, `rowToTask does not return ${col}`).toHaveProperty(col)
      const rawBefore = raw(col)
      // A column the fixture leaves null round-trips through the plain branch
      // whatever its kind, so every column must hold a value here.
      expect(rawBefore, `${col} is null in the fixture`).not.toBeNull()
      expect(() => applyFieldsToTask(id, before, [col]), col).not.toThrow()
      const after = getTaskById(id)!
      expect(after[col as keyof Task], col).toEqual(before[col as keyof Task])
      expect(raw(col), `${col} stored differently after the round trip`).toEqual(rawBefore)
    }
    // The JSON columns were really exercised as objects, not as nulls.
    const task = getTaskById(id)!
    expect(task.quota_prompt_config).not.toBeNull()
    expect(task.quota_day_state).not.toBeNull()
    expect(task.day_move).not.toBeNull()
  })
})
