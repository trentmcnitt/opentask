/**
 * Notification dismissal and badge sync for `markUndone` (cleanup audit, latent bug #1).
 *
 * markUndone ("put back", `POST /api/tasks/{id}/undone`, the widgets' DONE rows) used to end
 * with only `emitSyncEvent`. It now does what dismiss.ts's header asks of a mutation:
 * - a one-off put back is reopened: its banner went when it was done, so no banner can be
 *   stale, but the overdue count can change → `syncBadgeCount` alone (like restoreTask);
 * - a repeat's put-back moves `due_at` back to the occurrence it completed, so a banner for
 *   the occurrence it had advanced to is stale → `dismissNotificationsForTasks` (which also
 *   syncs the badge).
 *
 * The dismiss module is mocked, so nothing is sent; only the calls are read.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('@/core/notifications/dismiss', () => ({
  dismissNotificationsForTasks: vi.fn(),
  syncBadgeCount: vi.fn(),
}))

import { dismissNotificationsForTasks, syncBadgeCount } from '@/core/notifications/dismiss'
import { createTask, getTaskById, markDone, markUndone } from '@/core/tasks'
import {
  setupTestDb,
  teardownTestDb,
  localTime,
  TEST_USER_ID,
  TEST_TIMEZONE,
} from '../helpers/setup'

const dismiss = vi.mocked(dismissNotificationsForTasks)
const badge = vi.mocked(syncBadgeCount)
const base = { userId: TEST_USER_ID, userTimezone: TEST_TIMEZONE }

describe('markUndone: notification dismissal and badge sync', () => {
  beforeEach(() => {
    // 10am Chicago: localTime(8) is two hours overdue.
    vi.setSystemTime(new Date('2026-01-15T16:00:00Z'))
    setupTestDb()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    teardownTestDb()
  })

  test('a one-off put back resyncs the badge and dismisses nothing', () => {
    const t = createTask({
      ...base,
      input: { title: 'Return the library books', due_at: localTime(8) },
    })
    markDone({ ...base, taskId: t.id })
    dismiss.mockClear()
    badge.mockClear()

    markUndone({ ...base, taskId: t.id })

    expect(getTaskById(t.id)!.done).toBe(false)
    expect(badge).toHaveBeenCalledTimes(1)
    expect(badge).toHaveBeenCalledWith(TEST_USER_ID)
    expect(dismiss).not.toHaveBeenCalled()
  })

  test("a repeat's put-back dismisses the task, whose due_at moved back", () => {
    const t = createTask({
      ...base,
      input: {
        title: 'Water the herbs',
        due_at: localTime(8),
        rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0',
      },
    })
    markDone({ ...base, taskId: t.id })
    const advanced = getTaskById(t.id)!.due_at
    dismiss.mockClear()
    badge.mockClear()

    markUndone({ ...base, taskId: t.id })

    expect(getTaskById(t.id)!.due_at).not.toBe(advanced)
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(dismiss).toHaveBeenCalledWith(TEST_USER_ID, [t.id])
  })

  test('a refused put-back sends nothing', () => {
    const t = createTask({ ...base, input: { title: 'Never done', due_at: localTime(8) } })
    dismiss.mockClear()
    badge.mockClear()

    expect(() => markUndone({ ...base, taskId: t.id })).toThrow('Task is not done')
    expect(dismiss).not.toHaveBeenCalled()
    expect(badge).not.toHaveBeenCalled()
  })
})
