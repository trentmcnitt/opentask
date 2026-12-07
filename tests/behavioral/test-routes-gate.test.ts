/**
 * The test-only routes are 404s outside test mode (src/app/api/test/*).
 *
 * `reset` wipes the database, `rollover` rewrites a user's rollover stamp, and
 * `task-queue` / `ai-unshelve` flip server-wide switches. Each is gated by
 * OPENTASK_TEST_MODE=1; the integration and E2E servers always run with it
 * set, so the gate is tested here, on the handlers themselves (the shape of
 * TC-01 in test-clock.test.ts, which covers `clock`). With test mode unset or
 * '0', each answers 404 and changes nothing; with it on, the same request does
 * its job (the control: the 404 is the gate, not a bad request).
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { getDb } from '@/core/db'
import { POST as reset } from '@/app/api/test/reset/route'
import { POST as rollover } from '@/app/api/test/rollover/route'
import { POST as taskQueue } from '@/app/api/test/task-queue/route'
import { POST as aiUnshelve } from '@/app/api/test/ai-unshelve/route'
import { setupTestDb, teardownTestDb, TEST_USER_ID } from '../helpers/setup'

const SAVED = {
  OPENTASK_TEST_MODE: process.env.OPENTASK_TEST_MODE,
  OPENTASK_TASK_QUEUE: process.env.OPENTASK_TASK_QUEUE,
  OPENTASK_AI_UNSHELVE: process.env.OPENTASK_AI_UNSHELVE,
}

function restoreEnv() {
  for (const [name, value] of Object.entries(SAVED)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

function post(path: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

const STAMP = '2026-01-10'
const PROBE = 'Gate probe'

/** What the four routes could change: the tables reset rebuilds, the stamp, the two switches. */
function state() {
  const db = getDb()
  return {
    users: (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n,
    probes: (
      db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE title = ?').get(PROBE) as {
        n: number
      }
    ).n,
    stamp: (
      db.prepare('SELECT last_rollover_date AS d FROM users WHERE id = ?').get(TEST_USER_ID) as {
        d: string | null
      }
    ).d,
    taskQueue: process.env.OPENTASK_TASK_QUEUE,
    aiUnshelve: process.env.OPENTASK_AI_UNSHELVE,
  }
}

/** Every route, each with a request that would act in test mode. */
const calls = () => [
  { name: 'reset', run: () => reset() },
  {
    name: 'rollover',
    run: () =>
      rollover(
        post('/api/test/rollover', {
          user_id: TEST_USER_ID,
          now: '2026-01-15T16:00:00Z',
          force: true,
        }),
      ),
  },
  { name: 'task-queue', run: () => taskQueue(post('/api/test/task-queue', { enabled: true })) },
  { name: 'ai-unshelve', run: () => aiUnshelve(post('/api/test/ai-unshelve', { enabled: true })) },
]

describe('the test-only routes are gated by OPENTASK_TEST_MODE', () => {
  beforeEach(() => {
    setupTestDb()
    restoreEnv()
    delete process.env.OPENTASK_TASK_QUEUE
    delete process.env.OPENTASK_AI_UNSHELVE
    const db = getDb()
    db.prepare('UPDATE users SET last_rollover_date = ? WHERE id = ?').run(STAMP, TEST_USER_ID)
    db.prepare('INSERT INTO tasks (user_id, project_id, title) VALUES (?, 1, ?)').run(
      TEST_USER_ID,
      PROBE,
    )
  })

  afterEach(() => {
    restoreEnv()
    teardownTestDb()
  })

  for (const mode of [undefined, '0']) {
    test(`with OPENTASK_TEST_MODE ${mode === undefined ? 'unset' : `'${mode}'`}, each is a 404 and changes nothing`, async () => {
      if (mode === undefined) delete process.env.OPENTASK_TEST_MODE
      else process.env.OPENTASK_TEST_MODE = mode
      const before = state()
      expect(before).toMatchObject({ users: 1, probes: 1, stamp: STAMP })
      for (const call of calls()) {
        const res = await call.run()
        expect(res.status, call.name).toBe(404)
        expect((await res.json()).code, call.name).toBe('NOT_FOUND')
        expect(state(), call.name).toEqual(before)
      }
    })
  }

  test('controls: in test mode the same requests act', async () => {
    process.env.OPENTASK_TEST_MODE = '1'
    const [resetCall, rolloverCall, queueCall, unshelveCall] = calls()
    expect((await rolloverCall.run()).status).toBe(200)
    expect(state().stamp).not.toBe(STAMP)
    expect((await queueCall.run()).status).toBe(200)
    expect(process.env.OPENTASK_TASK_QUEUE).toBe('1')
    expect((await unshelveCall.run()).status).toBe(200)
    expect(process.env.OPENTASK_AI_UNSHELVE).toBe('1')
    expect((await resetCall.run()).status).toBe(200)
    expect(state().probes).toBe(0)
  })
})
