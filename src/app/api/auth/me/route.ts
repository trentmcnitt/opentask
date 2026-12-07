/**
 * GET /api/auth/me
 *
 * Returns the authenticated user's info.
 */

import { NextRequest } from 'next/server'
import { getAuthUser } from '@/core/auth'
import { success, unauthorized, routeError } from '@/lib/api-response'
import { withLogging } from '@/lib/with-logging'

export const GET = withLogging(async function GET(request: NextRequest) {
  try {
    const user = await getAuthUser(request)

    if (!user) {
      return unauthorized()
    }

    return success({
      id: user.id,
      email: user.email,
      name: user.name,
      timezone: user.timezone,
      default_grouping: user.default_grouping,
      is_demo: user.is_demo,
    })
  } catch (err) {
    return routeError(err, 'GET /api/auth/me')
  }
})
