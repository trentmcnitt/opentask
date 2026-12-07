/**
 * Batch Undo API route
 *
 * POST /api/undo/batch - Undo multiple actions atomically
 *
 * Accepts one of:
 * - { session_start_id } — undo all entries after this ID (session scope)
 * - { through_id } — undo entries down to and including this ID
 * - { count } — undo a specific number of entries
 */

import { NextRequest } from 'next/server'
import { getAuthUser } from '@/core/auth'
import { success, unauthorized, badRequest, routeError } from '@/lib/api-response'
import { executeBatchUndo } from '@/core/undo'
import { withLogging } from '@/lib/with-logging'
import { z } from 'zod'

const batchUndoSchema = z
  .object({
    session_start_id: z.number().int().positive().optional(),
    through_id: z.number().int().positive().optional(),
    count: z.number().int().positive().optional(),
  })
  .refine(
    (d) => d.session_start_id !== undefined || d.through_id !== undefined || d.count !== undefined,
    {
      message: 'Must provide session_start_id, through_id, or count',
    },
  )

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser(request)
    if (!user) {
      return unauthorized()
    }

    const body = await request.json()
    const { session_start_id, through_id, count } = batchUndoSchema.parse(body)

    const result = executeBatchUndo(user.id, {
      sessionStartId: session_start_id,
      throughId: through_id,
      count,
    })

    if (result.count === 0) {
      return badRequest('Nothing to undo')
    }

    return success({
      count: result.count,
      undoable_count: result.remaining_undoable,
      redoable_count: result.remaining_redoable,
    })
  } catch (err) {
    return routeError(err, 'POST /api/undo/batch', { zod: true })
  }
})
