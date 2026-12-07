/**
 * Time slots API (REDESIGN-V03 §6.0)
 *
 * GET  /api/time-slots - List the user's slots, earliest first
 * POST /api/time-slots - Create a slot (start_time must be unique per user)
 *
 * PATCH/DELETE live in ./[id]/route.ts.
 *
 * The dashboard (§7.3) and the Reminders surface (§6) both group by these, so
 * there is one definition of "morning" rather than two that drift.
 */

import { NextRequest } from 'next/server'
import { requireAuth } from '@/core/auth'
import { success, routeError } from '@/lib/api-response'
import { listTimeSlots, createTimeSlot } from '@/core/time-slots'
import { validateTimeSlotCreate } from '@/core/validation'
import { withLogging } from '@/lib/with-logging'
import { emitSyncEvent } from '@/lib/sync-events'

export const GET = withLogging(async function GET(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    const slots = listTimeSlots(user.id)
    return success({ time_slots: slots, count: slots.length })
  } catch (err) {
    return routeError(err, 'GET /api/time-slots')
  }
})

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    const input = validateTimeSlotCreate(await request.json())
    const slot = createTimeSlot(user.id, input.label, input.start_time, input.sort_order)
    // Open tabs and widgets regroup by the new slot (SSE + widget push).
    emitSyncEvent(user.id)
    return success(slot)
  } catch (err) {
    return routeError(err, 'POST /api/time-slots', { zod: true })
  }
})
