/**
 * Task segments (2026-10-10, docs/TASK-MODEL.md § Task segments)
 *
 * POST /api/task-segments/target-today — "Target today": a DELIBERATE target
 * (the age clock starts at it) at the time the Snooze-all button would go to —
 * the next period, or the default snooze option — while that is still today,
 * else the top of the next hour (`targetTodayTime`). Body: { ids: [taskId, ...],
 * at? } — `at` (2026-10-12) is a chosen moment, today or later (an earlier
 * day is a 400): the Today button's long-press picker, and the task queue's
 * select bar's Target (`targetMany`, Trent 2026-12-09: a pick, earlier or
 * later). The caller's own open tasks only (else a 400). Also marks each task
 * considered, so the row finishes on the tap, and stamps `segment_targeted_at`
 * (the dashboard's Just now card) — which is why the dashboard's own selection
 * Target uses `bulk/snooze` instead. One undo entry (bulk edit), each move
 * stopped at a deadline still ahead. Response: { until, affected,
 * skipped_recurring, undo_id }. Repeating tasks are targeted too (since §6,
 * 2026-10-12: only the target moves, its occurrence stays); `skipped_recurring`
 * is always [], kept for clients that read it.
 */

import { NextRequest } from 'next/server'
import { requireAuth } from '@/core/auth'
import { success, routeError } from '@/lib/api-response'
import { targetTasksToday } from '@/core/tasks/task-segments'
import { validateSegmentTarget } from '@/core/validation'
import { withLogging } from '@/lib/with-logging'
import { requestUndoId } from '@/core/request-context'

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    const { ids, at } = validateSegmentTarget(await request.json())
    const result = targetTasksToday(user.id, user.timezone, ids, at)
    return success({ ...result, undo_id: requestUndoId() })
  } catch (err) {
    return routeError(err, 'POST /api/task-segments/target-today', { zod: true })
  }
})
