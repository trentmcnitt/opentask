/**
 * Webhook detail API routes
 *
 * PATCH  /api/webhooks/:id — Update url/events/active
 * DELETE /api/webhooks/:id — Hard delete
 */

import { NextRequest } from 'next/server'
import { requireAuth } from '@/core/auth'
import { success, badRequest, notFound, parseRouteId, routeError } from '@/lib/api-response'
import { updateWebhook, deleteWebhook } from '@/core/webhooks'
import { validateWebhookUpdate } from '@/core/validation/webhook'
import { withLogging } from '@/lib/with-logging'
import type { RouteContext } from '@/types/api'

export const PATCH = withLogging(async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const user = await requireAuth(request)
    const { id } = await context.params
    const webhookId = parseRouteId(id)
    if (webhookId === null) return badRequest('Invalid webhook ID')
    const body = await request.json()
    const input = validateWebhookUpdate(body)

    const updated = updateWebhook(webhookId, user.id, input)
    if (!updated) return notFound('Webhook not found')

    return success(updated)
  } catch (err) {
    return routeError(err, 'PATCH /api/webhooks/:id', { zod: true })
  }
})

export const DELETE = withLogging(async function DELETE(
  request: NextRequest,
  context: RouteContext,
) {
  try {
    const user = await requireAuth(request)
    const { id } = await context.params
    const webhookId = parseRouteId(id)
    if (webhookId === null) return badRequest('Invalid webhook ID')

    const deleted = deleteWebhook(webhookId, user.id)
    if (!deleted) return notFound('Webhook not found')

    return success({ deleted: true })
  } catch (err) {
    return routeError(err, 'DELETE /api/webhooks/:id')
  }
})
