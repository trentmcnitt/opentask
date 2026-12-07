/**
 * A JSON `null` body is a 400, not a 500 (cleanup audit, latent bug #4).
 *
 * `null` is valid JSON, so `request.json()` returns it without throwing, and the
 * hand-validated routes below then read a field from it (`body.x`, `const { x } = body`):
 * a TypeError, which `handleError` answered as 500 "Internal server error" and
 * `withLogging` logged as a server error. Each now answers 400 VALIDATION_ERROR,
 * "Request body must be a JSON object", before reading any field. Zod-validated routes
 * already answered 400 (the schema rejects null), and malformed JSON already answers 400
 * "Invalid JSON in request body" (`handleError`'s SyntaxError branch).
 */
import { describe, test, expect, beforeAll } from 'vitest'
import { apiAnon, apiFetch, resetTestData, sessionCookieFromToken, TOKEN_A } from './helpers'

const NULL_BODY = { error: 'Request body must be a JSON object', code: 'VALIDATION_ERROR' }

/** Every hand-validated handler that read a field from the body before checking its shape. */
const BEARER_ROUTES: [method: string, path: string][] = [
  ['PATCH', '/api/user/preferences'],
  ['PATCH', '/api/projects/reorder'],
  ['POST', '/api/push/apns/register'],
  ['DELETE', '/api/push/apns/register'],
  ['POST', '/api/push/apns/widget-token'],
  ['DELETE', '/api/push/apns/widget-token'],
  ['POST', '/api/push/subscribe'],
  ['DELETE', '/api/push/subscribe'],
  ['POST', '/api/tokens'],
  ['POST', '/api/notifications/actions'],
  ['POST', '/api/notifications/test'],
]

describe('a JSON null body answers 400', () => {
  beforeAll(async () => {
    await resetTestData()
  })

  for (const [method, path] of BEARER_ROUTES) {
    test(`${method} ${path}`, async () => {
      const res = await apiFetch(path, { method, body: null })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual(NULL_BODY)
    })
  }

  // Session only: provisioning refuses a Bearer token.
  test('POST /api/tokens/provision', async () => {
    const cookie = await sessionCookieFromToken(TOKEN_A)
    const res = await apiAnon('/api/tokens/provision', {
      method: 'POST',
      body: null,
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual(NULL_BODY)
  })

  test('an object body still reaches the field checks (unchanged)', async () => {
    const res = await apiFetch('/api/push/apns/register', { method: 'POST', body: {} })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('Missing required field: device_token')
  })
})
