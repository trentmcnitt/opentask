/**
 * Bulk Delete API route
 *
 * POST /api/tasks/bulk/delete - Soft delete multiple tasks
 *
 * Body: { ids: [1, 2, 3, ...] }
 */

import { NextRequest } from 'next/server'
import { getAuthUser } from '@/core/auth'
import { success, unauthorized, routeError } from '@/lib/api-response'
import { bulkDelete } from '@/core/tasks'
import { validateBulkDelete } from '@/core/validation'
import { withLogging } from '@/lib/with-logging'
import { notifyDemoEngagement } from '@/lib/demo-notify'

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser(request)
    if (!user) {
      return unauthorized()
    }

    const body = await request.json()
    const input = validateBulkDelete(body)

    const result = bulkDelete({
      userId: user.id,
      taskIds: input.ids,
    })

    notifyDemoEngagement(user.name, 'delete')

    return success({
      tasks_affected: result.tasksAffected,
    })
  } catch (err) {
    return routeError(err, 'POST /api/tasks/bulk/delete', { zod: true })
  }
})
