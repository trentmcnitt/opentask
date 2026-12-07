/**
 * Cross-user access over HTTP: user B's token on user A's task.
 *
 * The core's access check (`loadTaskForMutation`, src/core/tasks/access.ts)
 * is tested in the behavioral suite; this pins what each single-task route
 * ANSWERS for it — the status and the error code — and that A's task is left
 * exactly as it was. GET answers 404, not 403, so it doesn't confirm that the
 * id exists. The task sits in A's own, unshared Inbox.
 */
import { describe, test, expect, beforeAll } from 'vitest'
import { apiFetch, apiFetchB, resetTestData } from './helpers'

/** A's task as A sees it: a refused request must change no field of it. */
async function readAsA(id: number): Promise<unknown> {
  const res = await apiFetch(`/api/tasks/${id}`)
  expect(res.status).toBe(200)
  return (await res.json()).data
}

async function createAsA(title: string): Promise<number> {
  const res = await apiFetch('/api/tasks', { method: 'POST', body: { title, project_id: 1 } })
  expect(res.status).toBe(201)
  return (await res.json()).data.id as number
}

describe('Cross-user access over HTTP', () => {
  let live = 0
  let trashed = 0

  beforeAll(async () => {
    await resetTestData()
    live = await createAsA('Water the ferns')
    trashed = await createAsA('Return the library book')
    expect((await apiFetch(`/api/tasks/${trashed}`, { method: 'DELETE' })).status).toBe(200)
  })

  const UNTIL = '2030-01-15T15:00:00Z'
  const cases: {
    name: string
    path: (id: number) => string
    method: 'GET' | 'PATCH' | 'DELETE' | 'POST'
    body?: unknown
    task: () => number
    status: number
    code: string
  }[] = [
    {
      name: 'GET',
      path: (id) => `/api/tasks/${id}`,
      method: 'GET',
      task: () => live,
      status: 404,
      code: 'NOT_FOUND',
    },
    {
      name: 'PATCH',
      path: (id) => `/api/tasks/${id}`,
      method: 'PATCH',
      body: { title: 'Taken over' },
      task: () => live,
      status: 403,
      code: 'FORBIDDEN',
    },
    {
      name: 'DELETE',
      path: (id) => `/api/tasks/${id}`,
      method: 'DELETE',
      task: () => live,
      status: 403,
      code: 'FORBIDDEN',
    },
    {
      name: 'done',
      path: (id) => `/api/tasks/${id}/done`,
      method: 'POST',
      task: () => live,
      status: 403,
      code: 'FORBIDDEN',
    },
    {
      name: 'snooze',
      path: (id) => `/api/tasks/${id}/snooze`,
      method: 'POST',
      body: { until: UNTIL },
      task: () => live,
      status: 403,
      code: 'FORBIDDEN',
    },
    {
      name: 'progress',
      path: (id) => `/api/tasks/${id}/progress`,
      method: 'POST',
      body: { delta: 1 },
      task: () => live,
      status: 403,
      code: 'FORBIDDEN',
    },
    {
      name: 'restore (a trashed task)',
      path: (id) => `/api/tasks/${id}/restore`,
      method: 'POST',
      task: () => trashed,
      status: 403,
      code: 'FORBIDDEN',
    },
  ]

  test.each(cases)(
    "B's $name on A's task is a $status $code and changes nothing",
    async ({ path, method, body, task, status, code }) => {
      const id = task()
      const before = await readAsA(id)
      const res = await apiFetchB(path(id), { method, body })
      expect(res.status).toBe(status)
      expect((await res.json()).code).toBe(code)
      expect(await readAsA(id)).toEqual(before)
    },
  )
})
