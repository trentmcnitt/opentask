import { describe, test, expect, beforeAll } from 'vitest'
import {
  apiFetch,
  apiFetchB,
  apiAnon,
  resetTestData,
  sessionCookieFromToken,
  TOKEN_A,
} from './helpers'

describe('Auth integration', () => {
  beforeAll(async () => {
    await resetTestData()
  })

  test('GET /api/tasks with no token returns 401', async () => {
    const res = await apiAnon('/api/tasks')
    expect(res.status).toBe(401)
  })

  test('GET /api/tasks with invalid token returns 401', async () => {
    const res = await apiAnon('/api/tasks', {
      headers: { Authorization: 'Bearer invalid-token-value' },
    })
    expect(res.status).toBe(401)
  })

  // "Reject invalid tokens immediately" (AGENTS.md Critical Requirements): an
  // invalid Bearer is a 401 even when the request ALSO carries a credential
  // that works on its own. Each case has a control without the Bearer, so the
  // cookie and the header are shown to be real (a fake one would 401 anyway).
  const INVALID_BEARER = `Bearer ${'z'.repeat(64)}`

  test('A real session cookie signs in on its own (control)', async () => {
    const cookie = await sessionCookieFromToken(TOKEN_A)
    const res = await apiAnon('/api/tasks', { headers: { Cookie: cookie } })
    expect(res.status).toBe(200)
  })

  test('Invalid Bearer token never falls through to a real session cookie', async () => {
    const cookie = await sessionCookieFromToken(TOKEN_A)
    const res = await apiAnon('/api/tasks', {
      headers: { Authorization: INVALID_BEARER, Cookie: cookie },
    })
    expect(res.status).toBe(401)
    expect((await res.json()).code).toBe('UNAUTHORIZED')
  })

  // Proxy header auth is on in the integration server (globalSetup.ts).
  test('A proxy header signs in on its own (control)', async () => {
    const res = await apiAnon('/api/tasks', { headers: { 'X-Test-Proxy-User': 'Test User A' } })
    expect(res.status).toBe(200)
  })

  test('Invalid Bearer token never falls through to a valid proxy header', async () => {
    const res = await apiAnon('/api/tasks', {
      headers: { Authorization: INVALID_BEARER, 'X-Test-Proxy-User': 'Test User A' },
    })
    expect(res.status).toBe(401)
    expect((await res.json()).code).toBe('UNAUTHORIZED')
  })

  test('User A only sees own tasks, not User B tasks', async () => {
    const resA = await apiFetch('/api/tasks')
    expect(resA.status).toBe(200)
    const dataA = await resA.json()
    const titlesA = dataA.data.tasks.map((t: { title: string }) => t.title)
    expect(titlesA).not.toContain('User B task')

    const resB = await apiFetchB('/api/tasks')
    expect(resB.status).toBe(200)
    const dataB = await resB.json()
    const titlesB = dataB.data.tasks.map((t: { title: string }) => t.title)
    expect(titlesB).toContain('User B task')
    expect(titlesB).not.toContain('Buy groceries')
  })
})
