/**
 * Aged out (2026-10-29, first pass — src/lib/aged-out.ts)
 *
 * POST /api/task-segments/keep — an Aged out row's consider: Process's keep
 * (`affirm_horizon`: `growth_kept_at` stamped, so the task comes back one
 * threshold period later), `growth_kept_count` + 1 ("kept 2×"), and the row
 * considered today. Body: { ids: [taskId, ...] }.
 * One undo entry. 404 unless the build has the segment (`NEXT_PUBLIC_AGED_OUT`).
 */

import { NextRequest } from 'next/server'
import { requireAuth } from '@/core/auth'
import { success, notFound, routeError } from '@/lib/api-response'
import { keepTasks } from '@/core/tasks/task-segments'
import { validateSegmentIds } from '@/core/validation'
import { AGED_OUT_ENABLED } from '@/lib/aged-out'
import { withLogging } from '@/lib/with-logging'
import { requestUndoId } from '@/core/request-context'

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    if (!AGED_OUT_ENABLED) return notFound('Not found')
    const user = await requireAuth(request)
    const { ids } = validateSegmentIds(await request.json())
    const n = keepTasks(user.id, user.timezone, ids)
    return success({ kept: n, undo_id: requestUndoId() })
  } catch (err) {
    return routeError(err, 'POST /api/task-segments/keep', { zod: true })
  }
})
