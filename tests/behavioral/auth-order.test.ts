/**
 * getAuthUser's order (src/core/auth/index.ts; AGENTS.md § Authentication).
 *
 * Bearer first; a Bearer that is present but invalid is a 401 and NEVER falls
 * through to the proxy header or the session cookie (Critical Requirement
 * "Reject invalid tokens immediately"); with no Bearer, the proxy header, then
 * the session. Each source is a different user here, so a fall-through shows
 * up as the wrong user rather than as a pass.
 */

import { describe, test, expect, beforeAll, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { getDb } from '@/core/db'
import { getAuthUser, requireAuth } from '@/core/auth'
import { createApiToken } from '@/core/auth/tokens'
import { setupTestDb, seedTestUser } from '../helpers/setup'

// The session cookie's user: user 1, whatever the request carries (vi.mock is
// hoisted above the imports).
vi.mock('@/app/api/auth/[...nextauth]/auth', () => ({
  auth: async () => ({
    user: { id: '1', email: 'test@example.com', name: 'Test User', timezone: 'America/Chicago' },
  }),
}))

const PROXY_HEADER = 'X-Order-Test-User'
const SESSION_USER = 1
const PROXY_USER = 2
const BEARER_USER = 3
let validToken = ''

function request(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost:3000/api/tasks', { headers })
}

const INVALID_BEARER = { Authorization: `Bearer ${'z'.repeat(64)}` }
const PROXY = { [PROXY_HEADER]: 'Proxy Person' }

beforeAll(() => {
  setupTestDb()
  seedTestUser(PROXY_USER, 'proxy@example.com')
  seedTestUser(BEARER_USER, 'bearer@example.com')
  getDb().prepare('UPDATE users SET name = ? WHERE id = ?').run('Proxy Person', PROXY_USER)
  getDb().prepare('UPDATE users SET name = ? WHERE id = ?').run('Bearer Person', BEARER_USER)
  validToken = createApiToken(BEARER_USER, 'order test').raw
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('getAuthUser order', () => {
  test('controls: the session alone, and the proxy header alone, each sign in', async () => {
    expect((await getAuthUser(request()))?.id).toBe(SESSION_USER)
    vi.stubEnv('OPENTASK_PROXY_AUTH_HEADER', PROXY_HEADER)
    expect((await getAuthUser(request(PROXY)))?.id).toBe(PROXY_USER)
  })

  test('an invalid Bearer is null even with a valid session', async () => {
    expect(await getAuthUser(request(INVALID_BEARER))).toBeNull()
    await expect(requireAuth(request(INVALID_BEARER))).rejects.toThrow('Authentication required')
  })

  test('an invalid Bearer is null even with a valid proxy header', async () => {
    vi.stubEnv('OPENTASK_PROXY_AUTH_HEADER', PROXY_HEADER)
    expect(await getAuthUser(request({ ...INVALID_BEARER, ...PROXY }))).toBeNull()
  })

  test('with no Bearer, the proxy header comes before the session', async () => {
    vi.stubEnv('OPENTASK_PROXY_AUTH_HEADER', PROXY_HEADER)
    expect((await getAuthUser(request(PROXY)))?.id).toBe(PROXY_USER)
  })

  test('a valid Bearer beats the proxy header and the session', async () => {
    vi.stubEnv('OPENTASK_PROXY_AUTH_HEADER', PROXY_HEADER)
    const user = await getAuthUser(request({ Authorization: `Bearer ${validToken}`, ...PROXY }))
    expect(user?.id).toBe(BEARER_USER)
  })
})
