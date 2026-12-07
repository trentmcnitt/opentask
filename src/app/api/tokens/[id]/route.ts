/**
 * API Token Revocation
 *
 * DELETE /api/tokens/:id — Revoke (hard delete) a token
 */

import { NextRequest } from 'next/server'
import { requireAuth } from '@/core/auth'
import {
  success,
  forbidden,
  badRequest,
  notFound,
  parseRouteId,
  routeError,
} from '@/lib/api-response'
import { getDb } from '@/core/db'
import { withLogging } from '@/lib/with-logging'
import type { RouteContext } from '@/types/api'

export const DELETE = withLogging(async function DELETE(
  request: NextRequest,
  context: RouteContext,
) {
  try {
    const user = await requireAuth(request)
    if (user.is_demo) {
      return forbidden('API tokens cannot be deleted in demo mode')
    }
    const { id } = await context.params
    const tokenId = parseRouteId(id)
    if (tokenId === null) return badRequest('Invalid token ID')

    const db = getDb()
    const result = db
      .prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?')
      .run(tokenId, user.id)

    if (result.changes === 0) {
      return notFound('Token not found')
    }

    return success({ deleted: true })
  } catch (err) {
    return routeError(err, 'DELETE /api/tokens/:id')
  }
})
