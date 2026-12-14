/**
 * APNs Device Registration API route
 *
 * POST /api/push/apns/register - Register an iOS device for push notifications
 * DELETE /api/push/apns/register - Unregister a device
 *
 * Body (POST): { device_token: string, bundle_id: string, environment?: string,
 *   capabilities?: string[] } — `capabilities` says what the build can show:
 *   `last_category` = it registers REMINDER_NAG_LAST / QUOTA_NAG_LAST (RULE
 *   NAMED-PUSH-LAST in src/core/notifications/apns.ts). Unknown values are
 *   ignored.
 * Body (DELETE): { device_token: string }
 */

import { NextRequest } from 'next/server'
import { requireAuth } from '@/core/auth'
import { success, badRequest, nullBody, routeError } from '@/lib/api-response'
import { getDb } from '@/core/db'
import { withLogging } from '@/lib/with-logging'
import { syncBadgeCount } from '@/core/notifications/dismiss'
import { APNS_CAPABILITY_LAST_CATEGORY } from '@/core/notifications/apns'

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    const body = await request.json()
    if (body === null) return nullBody()

    const { device_token, bundle_id, environment } = body
    if (!device_token || typeof device_token !== 'string') {
      return badRequest('Missing required field: device_token')
    }
    if (!bundle_id || typeof bundle_id !== 'string') {
      return badRequest('Missing required field: bundle_id')
    }

    const env = environment === 'development' ? 'development' : 'production'

    // What the build can show (2026-12-14): `capabilities` lists them, and a
    // build that sends none (every build before it) has none. Re-registering
    // replaces them, so a device reinstalled with an older build loses them.
    const { capabilities } = body
    if (
      capabilities !== undefined &&
      (!Array.isArray(capabilities) || !capabilities.every((c) => typeof c === 'string'))
    ) {
      return badRequest('capabilities must be an array of strings')
    }
    const supportsLastCategory =
      Array.isArray(capabilities) && capabilities.includes(APNS_CAPABILITY_LAST_CATEGORY) ? 1 : 0

    const db = getDb()
    db.prepare(
      `INSERT INTO apns_devices (user_id, device_token, bundle_id, environment, supports_last_category)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(device_token) DO UPDATE SET
         user_id = excluded.user_id,
         bundle_id = excluded.bundle_id,
         environment = excluded.environment,
         supports_last_category = excluded.supports_last_category`,
    ).run(user.id, device_token, bundle_id, env, supportsLastCategory)

    // Sync badge count immediately so the app icon reflects this user's overdue count
    // (critical after user switching — otherwise the old user's badge persists)
    syncBadgeCount(user.id)

    return success({ registered: true })
  } catch (err) {
    return routeError(err, 'POST /api/push/apns/register')
  }
})

export const DELETE = withLogging(async function DELETE(request: NextRequest) {
  try {
    await requireAuth(request)
    const body = await request.json()
    if (body === null) return nullBody()

    const { device_token } = body
    if (!device_token || typeof device_token !== 'string') {
      return badRequest('Missing required field: device_token')
    }

    // Delete by device_token only — after session-based registration, the bearer
    // token user (from iOS disconnect) may differ from the registered user.
    // Possessing the device token implies device ownership.
    const db = getDb()
    db.prepare('DELETE FROM apns_devices WHERE device_token = ?').run(device_token)

    return success({ unregistered: true })
  } catch (err) {
    return routeError(err, 'DELETE /api/push/apns/register')
  }
})
