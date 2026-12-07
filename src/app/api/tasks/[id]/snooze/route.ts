/**
 * Snooze API route
 *
 * POST /api/tasks/:id/snooze - Snooze a task to a future time
 *
 * Body: { until: "ISO8601 datetime" }
 */

import { NextRequest } from 'next/server'
import { getAuthUser } from '@/core/auth'
import { success, unauthorized, badRequest, parseRouteId, routeError } from '@/lib/api-response'
import { formatTaskResponse } from '@/lib/format-task'
import { snoozeTask } from '@/core/tasks'
import { validateSnooze } from '@/core/validation'
import type { RouteContext } from '@/types/api'
import { withLogging } from '@/lib/with-logging'
import { notifyDemoEngagement } from '@/lib/demo-notify'

export const POST = withLogging(async function POST(request: NextRequest, context: RouteContext) {
  try {
    const user = await getAuthUser(request)
    if (!user) {
      return unauthorized()
    }

    const { id } = await context.params
    const taskId = parseRouteId(id)
    if (taskId === null) return badRequest('Invalid task ID')

    const body = await request.json()
    const input = validateSnooze(body)

    const result = snoozeTask({
      userId: user.id,
      userTimezone: user.timezone,
      taskId,
      until: input.until,
      // `allow_past_deadline` / `cap_at_deadline` are accepted and ignored
      // (2026-10-12): every move stops at the deadline (§8.2).
    })

    notifyDemoEngagement(user.name, 'update')

    return success({
      task: formatTaskResponse(result.task, user.timezone),
      previous_due_at: result.previousDueAt,
      original_due_at: result.originalDueAt,
      description: result.description,
      // §8.2: the snooze stopped AT the deadline instead of where it was asked.
      capped_at_deadline: result.cappedAtDeadline,
    })
  } catch (err) {
    return routeError(err, 'POST /api/tasks/:id/snooze', { zod: true })
  }
})
