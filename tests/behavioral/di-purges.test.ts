/**
 * Retention purges (DI-P01 through DI-P08)
 *
 * The cron purges are the only paths besides Empty Trash that destroy task data for good, and
 * they run unattended (`src/instrumentation.ts`). Each test seeds rows one day either side
 * of the retention line and checks only the old ones go.
 *
 * Every timestamp is written explicitly: SQLite's `'now'` defaults ignore
 * `vi.setSystemTime`, so a row left to its default would be stamped with the real time.
 * The purges count days with local-time `setDate`, so the rows sit a whole day either side
 * of the line: a DST change inside a window (the 365-day one crosses two, which cancel)
 * moves the cutoff by an hour at most. The file passes under TZ=UTC (CI) and the local zone.
 *
 * Purges are global (every user's rows). The trash purge takes a purged task's completions
 * and AI insight rows with it; the others touch their own table only.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { getDb } from '@/core/db'
import { createTask } from '@/core/tasks'
import { purgeOldTrash } from '@/core/tasks/purge-trash'
import { purgeOldCompletions } from '@/core/tasks/purge-completions'
import { purgeOldStats } from '@/core/stats/purge'
import { purgeOldAIActivity } from '@/core/ai/purge'
import { setupTestDb, teardownTestDb, TEST_USER_ID, TEST_TIMEZONE } from '../helpers/setup'

const NOW = new Date('2026-07-15T17:00:00.000Z')
const DAY_MS = 86_400_000

/** An ISO instant `days` days before NOW (with milliseconds, as `nowUtc()` writes them). */
function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * DAY_MS).toISOString()
}

/** The same instant in SQLite's default format, without milliseconds. */
function daysAgoNoMs(days: number): string {
  return daysAgo(days).replace(/\.\d{3}Z$/, 'Z')
}

function makeTask(title: string, fields: { deleted_at?: string; created_at?: string } = {}) {
  const task = createTask({
    userId: TEST_USER_ID,
    userTimezone: TEST_TIMEZONE,
    input: { title },
  })
  const db = getDb()
  db.prepare('UPDATE tasks SET created_at = ?, updated_at = ?, deleted_at = ? WHERE id = ?').run(
    fields.created_at ?? daysAgo(0),
    fields.created_at ?? daysAgo(0),
    fields.deleted_at ?? null,
    task.id,
  )
  return task.id
}

function addCompletion(taskId: number, completedAt: string): number {
  return Number(
    getDb()
      .prepare('INSERT INTO completions (task_id, user_id, completed_at) VALUES (?, ?, ?)')
      .run(taskId, TEST_USER_ID, completedAt).lastInsertRowid,
  )
}

function addInsight(taskId: number, generatedAt: string): void {
  getDb()
    .prepare(
      `INSERT INTO ai_insights_results (user_id, task_id, score, commentary, generated_at)
       VALUES (?, ?, 50, 'Invented commentary', ?)`,
    )
    .run(TEST_USER_ID, taskId, generatedAt)
}

const exists = (table: string, where: string, ...params: unknown[]): boolean =>
  getDb()
    .prepare(`SELECT 1 FROM ${table} WHERE ${where}`)
    .get(...params) !== undefined

const taskExists = (id: number) => exists('tasks', 'id = ?', id)
const completionExists = (id: number) => exists('completions', 'id = ?', id)
const insightExists = (taskId: number) => exists('ai_insights_results', 'task_id = ?', taskId)

/** Every block: a fresh database at the frozen NOW, env stubs undone after each test. */
function freshDb() {
  beforeEach(() => {
    vi.setSystemTime(NOW)
    setupTestDb()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    teardownTestDb()
  })
}

describe('Retention purges (DI-P): purgeOldTrash', () => {
  freshDb()

  test('DI-P01: deletes only tasks trashed past the 30-day default, with their completions and insights', () => {
    const oldTrash = makeTask('Trashed long ago', {
      created_at: daysAgo(400),
      deleted_at: daysAgo(31),
    })
    const oldTrashNoMs = makeTask('Trashed long ago, short stamp', {
      deleted_at: daysAgoNoMs(31),
    })
    const youngTrash = makeTask('Trashed recently', {
      created_at: daysAgo(400),
      deleted_at: daysAgo(29),
    })
    // Half a day inside the window: the cutoff is the instant 30 days back, not a date.
    const edgeTrash = makeTask('Trashed 29.5 days ago', { deleted_at: daysAgo(29.5) })
    const oldCompletion = addCompletion(oldTrash, daysAgo(1))
    const youngCompletion = addCompletion(youngTrash, daysAgo(60))
    addInsight(oldTrash, daysAgo(1))
    addInsight(youngTrash, daysAgo(60))

    expect(purgeOldTrash()).toBe(2)

    expect(taskExists(oldTrash)).toBe(false)
    expect(taskExists(oldTrashNoMs)).toBe(false)
    expect(completionExists(oldCompletion)).toBe(false)
    expect(insightExists(oldTrash)).toBe(false)

    expect(taskExists(youngTrash)).toBe(true)
    expect(taskExists(edgeTrash)).toBe(true)
    expect(completionExists(youngCompletion)).toBe(true)
    expect(insightExists(youngTrash)).toBe(true)
  })

  test('DI-P02: never touches a task that is not in the trash, however old', () => {
    const ancient = makeTask('Open for years', { created_at: daysAgo(3000) })
    const ancientDone = makeTask('Done for years', { created_at: daysAgo(3000) })
    getDb()
      .prepare('UPDATE tasks SET done = 1, done_at = ?, archived_at = ? WHERE id = ?')
      .run(daysAgo(2900), daysAgo(2900), ancientDone)
    const completion = addCompletion(ancient, daysAgo(2000))
    addInsight(ancient, daysAgo(2000))
    makeTask('Trashed long ago', { deleted_at: daysAgo(90) })

    expect(purgeOldTrash()).toBe(1)

    expect(taskExists(ancient)).toBe(true)
    expect(taskExists(ancientDone)).toBe(true)
    expect(completionExists(completion)).toBe(true)
    expect(insightExists(ancient)).toBe(true)
  })

  test('DI-P03: OPENTASK_RETENTION_TRASH_DAYS sets the window', () => {
    vi.stubEnv('OPENTASK_RETENTION_TRASH_DAYS', '7')
    const eightDays = makeTask('Trashed eight days ago', { deleted_at: daysAgo(8) })
    const sixDays = makeTask('Trashed six days ago', { deleted_at: daysAgo(6) })

    expect(purgeOldTrash()).toBe(1)
    expect(taskExists(eightDays)).toBe(false)
    expect(taskExists(sixDays)).toBe(true)
  })

  test('DI-P07: an unparseable OPENTASK_RETENTION_TRASH_DAYS falls back to 30 days', () => {
    // It used to give a NaN cutoff, an Invalid Date and a RangeError: the purge never ran.
    vi.stubEnv('OPENTASK_RETENTION_TRASH_DAYS', 'thirty')
    const old = makeTask('Trashed long ago', { deleted_at: daysAgo(31) })
    const young = makeTask('Trashed recently', { deleted_at: daysAgo(29) })

    expect(purgeOldTrash()).toBe(1)
    expect(taskExists(old)).toBe(false)
    expect(taskExists(young)).toBe(true)
  })
})

describe('Retention purges (DI-P): purgeOldCompletions', () => {
  freshDb()

  test('DI-P04: deletes completion records past 30 days (or the env window); tasks stay', () => {
    const task = makeTask('Repeats daily', { created_at: daysAgo(400) })
    const old = addCompletion(task, daysAgo(31))
    const oldNoMs = addCompletion(task, daysAgoNoMs(31))
    const young = addCompletion(task, daysAgo(29))

    expect(purgeOldCompletions()).toBe(2)
    expect(completionExists(old)).toBe(false)
    expect(completionExists(oldNoMs)).toBe(false)
    expect(completionExists(young)).toBe(true)
    expect(taskExists(task)).toBe(true)

    vi.stubEnv('OPENTASK_RETENTION_COMPLETIONS_DAYS', '10')
    const eleven = addCompletion(task, daysAgo(11))
    const nine = addCompletion(task, daysAgo(9))
    // The 29-day row from above is past a 10-day window too.
    expect(purgeOldCompletions()).toBe(2)
    expect(completionExists(young)).toBe(false)
    expect(completionExists(eleven)).toBe(false)
    expect(completionExists(nine)).toBe(true)
  })
})

describe('Retention purges (DI-P): purgeOldStats', () => {
  freshDb()

  const insertStat = (date: string) =>
    getDb()
      .prepare('INSERT INTO user_daily_stats (user_id, date, completions) VALUES (?, ?, 1)')
      .run(TEST_USER_ID, date)
  const statDates = () =>
    (
      getDb().prepare('SELECT date FROM user_daily_stats ORDER BY date').all() as {
        date: string
      }[]
    ).map((r) => r.date)

  test('DI-P05: deletes daily stats older than 365 days (or the env window)', () => {
    getDb().prepare('DELETE FROM user_daily_stats').run()
    insertStat('2025-07-14') // 366 days before 2026-07-15
    insertStat('2025-07-16') // 364 days before
    insertStat('2026-07-15')

    expect(purgeOldStats()).toBe(1)
    expect(statDates()).toEqual(['2025-07-16', '2026-07-15'])

    vi.stubEnv('OPENTASK_RETENTION_STATS_DAYS', '30')
    insertStat('2026-06-14') // 31 days before
    insertStat('2026-06-16') // 29 days before
    expect(purgeOldStats()).toBe(2)
    expect(statDates()).toEqual(['2026-06-16', '2026-07-15'])
  })

  test('DI-P08: an unparseable OPENTASK_RETENTION_STATS_DAYS falls back to 365 days', () => {
    getDb().prepare('DELETE FROM user_daily_stats').run()
    vi.stubEnv('OPENTASK_RETENTION_STATS_DAYS', 'a year')
    insertStat('2025-07-14') // 366 days before 2026-07-15
    insertStat('2025-07-16') // 364 days before

    expect(purgeOldStats()).toBe(1)
    expect(statDates()).toEqual(['2025-07-16'])
  })
})

describe('Retention purges (DI-P): purgeOldAIActivity', () => {
  freshDb()

  const insertActivity = (createdAt: string) =>
    Number(
      getDb()
        .prepare(
          `INSERT INTO ai_activity_log (user_id, action, status, created_at)
           VALUES (?, 'enrich', 'success', ?)`,
        )
        .run(TEST_USER_ID, createdAt).lastInsertRowid,
    )
  const activityExists = (id: number) => exists('ai_activity_log', 'id = ?', id)

  test('DI-P06: deletes AI activity older than 90 days (or the env window)', () => {
    getDb().prepare('DELETE FROM ai_activity_log').run()
    const old = insertActivity(daysAgo(91))
    const oldNoMs = insertActivity(daysAgoNoMs(91))
    const young = insertActivity(daysAgo(89))

    expect(purgeOldAIActivity()).toBe(2)
    expect(activityExists(old)).toBe(false)
    expect(activityExists(oldNoMs)).toBe(false)
    expect(activityExists(young)).toBe(true)

    vi.stubEnv('OPENTASK_RETENTION_AI_ACTIVITY_DAYS', '5')
    const six = insertActivity(daysAgo(6))
    const four = insertActivity(daysAgo(4))
    expect(purgeOldAIActivity()).toBe(2)
    expect(activityExists(young)).toBe(false)
    expect(activityExists(six)).toBe(false)
    expect(activityExists(four)).toBe(true)
  })
})
