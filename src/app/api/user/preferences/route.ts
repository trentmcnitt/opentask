/**
 * User preferences API
 *
 * GET  /api/user/preferences - Get user preferences
 * PATCH /api/user/preferences - Update user preferences
 *
 * The route is auth, the null-body and demo checks, and calls. The field checks and their
 * 400 messages are `validatePatchFields` (src/core/validation/preferences.ts); the response
 * is `formatPreferencesResponse` (src/core/users/preferences.ts).
 */

import { NextRequest } from 'next/server'
import { getAuthUser } from '@/core/auth'
import {
  success,
  unauthorized,
  forbidden,
  badRequest,
  nullBody,
  routeError,
} from '@/lib/api-response'
import { withLogging } from '@/lib/with-logging'
import {
  formatPreferencesResponse,
  getPreferences,
  updatePreferences,
} from '@/core/users/preferences'
import { DEMO_PROTECTED_FIELDS, validatePatchFields } from '@/core/validation/preferences'

export const GET = withLogging(async function GET(request: NextRequest) {
  try {
    const user = await getAuthUser(request)
    if (!user) return unauthorized()

    return success(formatPreferencesResponse(getPreferences(user.id), user.id))
  } catch (err) {
    return routeError(err, 'GET /api/user/preferences')
  }
})

export const PATCH = withLogging(async function PATCH(request: NextRequest) {
  try {
    const user = await getAuthUser(request)
    if (!user) return unauthorized()

    const body = await request.json()

    if (body === null) return nullBody()

    if (user.is_demo && DEMO_PROTECTED_FIELDS.some((f) => body[f] !== undefined)) {
      return forbidden('This setting is not available in demo mode')
    }

    const result = validatePatchFields(body, user.id)
    if (typeof result === 'string') return badRequest(result)

    // Also closes weekly quota periods a new `week_start` ends (see updatePreferences).
    return success(formatPreferencesResponse(updatePreferences(user.id, result), user.id))
  } catch (err) {
    return routeError(err, 'PATCH /api/user/preferences')
  }
})
