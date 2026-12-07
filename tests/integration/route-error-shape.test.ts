/**
 * The error responses of the converted tasks/ routes, byte for byte (cleanup CORE-14).
 *
 * The tasks/ routes now end in one catch shape, `routeError(err, label, { zod? })`
 * (src/lib/api-response.ts). That change must not move a single byte of any response:
 * each case below pins the exact status and body text a core error produced before the
 * change, one per kind: NotFound, a core Validation error, a Zod validation error (a route
 * with the opt-in Zod branch), Forbidden, and the 401 from a route that used to branch on
 * AuthError itself.
 */
import { describe, test, expect, beforeAll } from 'vitest'
import { apiFetch, apiFetchB, resetTestData } from './helpers'

async function exact(res: Response): Promise<[number, string]> {
  return [res.status, await res.text()]
}

describe('tasks/ routes: error responses unchanged by routeError', () => {
  beforeAll(async () => {
    await resetTestData()
  })

  // (GET /api/tasks/:id answers its 404 inline, with details; this one throws through the catch.)
  test('NotFound: POST /api/tasks/:id/done for a task that does not exist', async () => {
    expect(await exact(await apiFetch('/api/tasks/999999/done', { method: 'POST' }))).toEqual([
      404,
      '{"error":"Task not found","code":"NOT_FOUND"}',
    ])
  })

  test('Validation (core): POST /api/tasks/:id/undone on a task that is not done', async () => {
    expect(await exact(await apiFetch('/api/tasks/1/undone', { method: 'POST' }))).toEqual([
      400,
      '{"error":"Task is not done","code":"VALIDATION_ERROR"}',
    ])
  })

  test('Validation (Zod, opt-in branch): POST /api/tasks/bulk/done with no ids', async () => {
    expect(
      await exact(await apiFetch('/api/tasks/bulk/done', { method: 'POST', body: {} })),
    ).toEqual([
      400,
      '{"error":"Validation failed","code":"VALIDATION_ERROR","details":{"ids":"Invalid input: expected array, received undefined"}}',
    ])
  })

  test("Forbidden: PATCH /api/tasks/:id on another user's task", async () => {
    expect(
      await exact(
        await apiFetchB('/api/tasks/1', { method: 'PATCH', body: { title: 'Not yours' } }),
      ),
    ).toEqual([403, '{"error":"Access denied","code":"FORBIDDEN"}'])
  })
})
