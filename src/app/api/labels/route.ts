/**
 * Labels API routes (REDESIGN-V03 §7.2)
 *
 * GET  /api/labels - List the user's registered labels
 * POST /api/labels - Register a label
 *
 * Registration is a discrete act by design: task writes reject unknown labels
 * unless they carry `create_label`, so a typo fails loudly instead of silently
 * forking the taxonomy.
 */

import { NextRequest } from 'next/server'
import { requireAuth } from '@/core/auth'
import { success, routeError } from '@/lib/api-response'
import { listLabels, createLabel } from '@/core/labels'
import { validateLabelCreate } from '@/core/validation'
import { withLogging } from '@/lib/with-logging'

export const GET = withLogging(async function GET(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    const labels = listLabels(user.id)
    return success({ labels, count: labels.length })
  } catch (err) {
    return routeError(err, 'GET /api/labels')
  }
})

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    const input = validateLabelCreate(await request.json())
    const label = createLabel(user.id, input.name, {
      facet: input.facet,
      icon: input.icon ?? null,
      color: input.color ?? null,
    })
    return success(label)
  } catch (err) {
    return routeError(err, 'POST /api/labels', { zod: true })
  }
})
