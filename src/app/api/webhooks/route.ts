/**
 * Webhooks API routes
 *
 * GET  /api/webhooks — List webhooks (secrets excluded)
 * POST /api/webhooks — Create webhook (secret shown once)
 */

import { NextRequest } from 'next/server'
import { requireAuth } from '@/core/auth'
import { success, routeError } from '@/lib/api-response'
import { getWebhooks, createWebhook } from '@/core/webhooks'
import { validateWebhookCreate } from '@/core/validation/webhook'
import { withLogging } from '@/lib/with-logging'

export const GET = withLogging(async function GET(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    const webhooks = getWebhooks(user.id)
    return success({ webhooks })
  } catch (err) {
    return routeError(err, 'GET /api/webhooks')
  }
})

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    const body = await request.json()
    const input = validateWebhookCreate(body)
    const webhook = createWebhook(user.id, input.url, input.events)
    return success(webhook, 201)
  } catch (err) {
    return routeError(err, 'POST /api/webhooks', { zod: true })
  }
})
