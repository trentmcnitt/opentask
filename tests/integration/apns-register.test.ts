/**
 * APNs Device Registration Integration Tests
 *
 * Tests the POST/DELETE /api/push/apns/register endpoints.
 */

import { describe, test, expect, beforeAll } from 'vitest'
import path from 'path'
import Database from 'better-sqlite3'
import { apiFetch, apiAnon, resetTestData } from './helpers'

/** The stored capability flag of one registered token (null: no such row). */
function supportsLastCategory(token: string): number | null {
  const db = new Database(path.join(process.cwd(), 'data', 'test-integration.db'), {
    readonly: true,
  })
  try {
    const row = db
      .prepare('SELECT supports_last_category FROM apns_devices WHERE device_token = ?')
      .get(token) as { supports_last_category: number } | undefined
    return row?.supports_last_category ?? null
  } finally {
    db.close()
  }
}

function register(token: string, extra: Record<string, unknown> = {}) {
  return apiFetch('/api/push/apns/register', {
    method: 'POST',
    body: { device_token: token, bundle_id: 'io.mcnitt.opentask', ...extra },
  })
}

describe('APNs device registration', () => {
  beforeAll(async () => {
    await resetTestData()
  })

  test('POST /api/push/apns/register requires auth', async () => {
    const res = await apiAnon('/api/push/apns/register', {
      method: 'POST',
      body: { device_token: 'test-token', bundle_id: 'io.mcnitt.opentask' },
    })
    expect(res.status).toBe(401)
  })

  test('POST /api/push/apns/register requires device_token', async () => {
    const res = await apiFetch('/api/push/apns/register', {
      method: 'POST',
      body: { bundle_id: 'io.mcnitt.opentask' },
    })
    expect(res.status).toBe(400)
  })

  test('POST /api/push/apns/register requires bundle_id', async () => {
    const res = await apiFetch('/api/push/apns/register', {
      method: 'POST',
      body: { device_token: 'test-token' },
    })
    expect(res.status).toBe(400)
  })

  test('POST /api/push/apns/register succeeds with valid data', async () => {
    const res = await apiFetch('/api/push/apns/register', {
      method: 'POST',
      body: { device_token: 'integration-test-token', bundle_id: 'io.mcnitt.opentask' },
    })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.data.registered).toBe(true)
  })

  test('POST /api/push/apns/register upserts on same device_token', async () => {
    // Register with production
    await apiFetch('/api/push/apns/register', {
      method: 'POST',
      body: {
        device_token: 'upsert-test-token',
        bundle_id: 'io.mcnitt.opentask',
        environment: 'production',
      },
    })

    // Re-register same token with development
    const res = await apiFetch('/api/push/apns/register', {
      method: 'POST',
      body: {
        device_token: 'upsert-test-token',
        bundle_id: 'io.mcnitt.opentask',
        environment: 'development',
      },
    })
    expect(res.status).toBe(200)
  })

  test('DELETE /api/push/apns/register requires auth', async () => {
    const res = await apiAnon('/api/push/apns/register', {
      method: 'DELETE',
      body: { device_token: 'test-token' },
    })
    expect(res.status).toBe(401)
  })

  test('DELETE /api/push/apns/register requires device_token', async () => {
    const res = await apiFetch('/api/push/apns/register', {
      method: 'DELETE',
      body: {},
    })
    expect(res.status).toBe(400)
  })

  test('DELETE /api/push/apns/register succeeds', async () => {
    // Register first
    await apiFetch('/api/push/apns/register', {
      method: 'POST',
      body: { device_token: 'delete-test-token', bundle_id: 'io.mcnitt.opentask' },
    })

    // Delete
    const res = await apiFetch('/api/push/apns/register', {
      method: 'DELETE',
      body: { device_token: 'delete-test-token' },
    })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.data.unregistered).toBe(true)
  })

  /**
   * The capability gate (RULE NAMED-PUSH-LAST, 2026-12-14): a build that
   * registers the last-period twins says so in `capabilities`; the server
   * stores it per device and sends the twins only there.
   */
  describe('capabilities', () => {
    test('a build that sends none (every older build) is stored without the twins', async () => {
      expect((await register('cap-old-build')).status).toBe(200)
      expect(supportsLastCategory('cap-old-build')).toBe(0)
    })

    test('last_category is stored; unknown values are ignored', async () => {
      const res = await register('cap-new-build', { capabilities: ['last_category', 'someday'] })
      expect(res.status).toBe(200)
      expect(supportsLastCategory('cap-new-build')).toBe(1)
      await register('cap-other', { capabilities: ['someday'] })
      expect(supportsLastCategory('cap-other')).toBe(0)
    })

    test('re-registering replaces it: an older build reinstalled goes back to none', async () => {
      await register('cap-reinstall', { capabilities: ['last_category'] })
      expect(supportsLastCategory('cap-reinstall')).toBe(1)
      await register('cap-reinstall')
      expect(supportsLastCategory('cap-reinstall')).toBe(0)
      await register('cap-reinstall', { capabilities: ['last_category'] })
      expect(supportsLastCategory('cap-reinstall')).toBe(1)
    })

    test('anything but an array of strings is a 400, and nothing is stored', async () => {
      for (const capabilities of ['last_category', [1], { last_category: true }]) {
        const res = await register('cap-bad', { capabilities })
        expect(res.status).toBe(400)
      }
      expect(supportsLastCategory('cap-bad')).toBeNull()
    })
  })
})
