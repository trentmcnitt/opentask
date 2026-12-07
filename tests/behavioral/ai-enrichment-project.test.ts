/**
 * Enrichment's project routing: which project a name picks (cleanup audit GAP-8b).
 *
 * The model answers a project NAME; `resolveProjectChange` (src/core/ai/enrichment.ts)
 * looks it up among the user's own projects and every shared one. Names are not unique
 * across users, so the lookup orders its matches: the user's OWN project first, then the
 * lowest id. Before 2026-12-07 it had no ORDER BY, and SQLite returned the lowest id, so
 * another user's shared project of the same name, made earlier, took the user's task.
 *
 * The SDK and the enrichment slot are mocked; no model runs.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import {
  setupTestDb,
  teardownTestDb,
  seedTestUser,
  TEST_USER_ID,
  TEST_TIMEZONE,
} from '../helpers/setup'

process.env.OPENTASK_AI_PROVIDER = 'anthropic'
process.env.ANTHROPIC_API_KEY = 'test-key'
process.env.OPENTASK_AI_ENRICHMENT_MODEL = 'test-model'

vi.mock('@/core/ai/sdk', () => ({
  isAIEnabled: () => true,
  initAI: async () => {},
  aiQuery: vi.fn(),
}))

vi.mock('@/core/ai/enrichment-slot', () => ({
  enrichmentQuery: vi.fn(),
  initEnrichmentSlot: vi.fn(),
  getEnrichmentSlotStats: vi.fn(() => ({
    state: 'available',
    model: 'haiku',
    totalRequests: 0,
    totalRecycles: 0,
    activatedAt: null,
    lastRequestAt: null,
  })),
  shutdownEnrichmentSlot: vi.fn(),
}))

import { getDb } from '@/core/db'
import { createTask, getTaskById } from '@/core/tasks'
import { enrichSingleTask, _resetCircuitBreaker, _resetProcessingState } from '@/core/ai/enrichment'
import { enrichmentQuery } from '@/core/ai/enrichment-slot'

const mockEnrichmentQuery = vi.mocked(enrichmentQuery)
const OTHER_USER = 2
const THIRD_USER = 3

/** A project with a fixed id, so each case controls which one SQLite would meet first. */
function project(id: number, name: string, ownerId: number, shared: boolean): void {
  getDb()
    .prepare('INSERT INTO projects (id, name, owner_id, shared, sort_order) VALUES (?, ?, ?, ?, 0)')
    .run(id, name, ownerId, shared ? 1 : 0)
}

/** Create a task from words naming the project, enrich it, and return where it landed. */
async function routed(projectName: string): Promise<number> {
  const t = createTask({
    userId: TEST_USER_ID,
    userTimezone: TEST_TIMEZONE,
    input: { title: `weed the beds, put it in ${projectName.toLowerCase()}` },
  })
  expect(getTaskById(t.id)!.labels).toContain('ai-to-process')
  mockEnrichmentQuery.mockResolvedValueOnce({
    structuredOutput: {
      title: 'Weed the beds',
      priority: 0,
      due_at: null,
      labels: [],
      rrule: null,
      project_name: projectName,
      auto_snooze_minutes: null,
      recurrence_mode: null,
      notes: null,
      reasoning: 'Test reasoning',
    },
    text: null,
    durationMs: 100,
  })
  await enrichSingleTask(t.id, TEST_USER_ID)
  return getTaskById(t.id)!.project_id
}

describe('enrichment project routing: own project first (GAP-8b)', () => {
  beforeAll(() => {
    setupTestDb() // the user's Inbox is project 1
    seedTestUser(OTHER_USER, 'other@example.com')
    seedTestUser(THIRD_USER, 'third@example.com')
    // The mocked enrichment slot is the 'sdk' mode's path.
    getDb().prepare("UPDATE users SET ai_enrichment_mode = 'sdk' WHERE id = ?").run(TEST_USER_ID)
  })

  afterAll(() => teardownTestDb())

  beforeEach(() => {
    _resetCircuitBreaker()
    _resetProcessingState()
    mockEnrichmentQuery.mockReset()
    getDb().prepare('DELETE FROM tasks').run()
    getDb().prepare('DELETE FROM projects WHERE id > 1').run()
  })

  test("the user's own project wins over another user's shared one of the same name", async () => {
    project(2, 'Allotment', OTHER_USER, true) // shared, and the lower id
    project(3, 'Allotment', TEST_USER_ID, false)
    expect(await routed('Allotment')).toBe(3)
  })

  test('the own project wins whatever the case of the name', async () => {
    project(2, 'ALLOTMENT', OTHER_USER, true)
    project(3, 'allotment', TEST_USER_ID, false)
    expect(await routed('Allotment')).toBe(3)
  })

  test('with no clash, the one match is used: only own, only shared', async () => {
    project(2, 'Allotment', TEST_USER_ID, false)
    expect(await routed('Allotment')).toBe(2)

    getDb().prepare('DELETE FROM tasks').run()
    getDb().prepare('DELETE FROM projects WHERE id > 1').run()
    project(4, 'Allotment', OTHER_USER, true)
    expect(await routed('Allotment')).toBe(4)
  })

  test("another user's private project is never picked", async () => {
    project(2, 'Allotment', OTHER_USER, false)
    expect(await routed('Allotment')).toBe(1) // stays in the Inbox
  })

  test('two shared projects of the same name, none own: the lowest id, every time', async () => {
    project(6, 'Allotment', THIRD_USER, true)
    project(5, 'Allotment', OTHER_USER, true)
    expect(await routed('Allotment')).toBe(5)
  })
})
