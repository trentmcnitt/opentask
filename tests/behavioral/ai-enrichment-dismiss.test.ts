/**
 * Enrichment that moves a task's target dismisses its banner (cleanup audit, latent bug #2).
 *
 * `applyEnrichment` (src/core/ai/enrichment.ts) writes its fields with one raw UPDATE, so
 * it never went through updateTask's dismiss. Re-enriching an already-targeted task (the
 * user adds `ai-to-process` by hand, or a retry) can move its `due_at`, and a banner
 * delivered for the old target was left on every device. It now dismisses when it moves
 * an existing target. A task enriched to its FIRST target had no target, so no banner can
 * exist for it: nothing is sent.
 *
 * The SDK, the enrichment slot and the dismiss module are mocked: no model runs, nothing
 * is sent, only the calls are read.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { setupTestDb, teardownTestDb, TEST_USER_ID, TEST_TIMEZONE } from '../helpers/setup'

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

vi.mock('@/core/notifications/dismiss', () => ({
  dismissNotificationsForTasks: vi.fn(),
  syncBadgeCount: vi.fn(),
}))

import { getDb } from '@/core/db'
import { createTask, getTaskById } from '@/core/tasks'
import { enrichSingleTask, _resetCircuitBreaker, _resetProcessingState } from '@/core/ai/enrichment'
import { enrichmentQuery } from '@/core/ai/enrichment-slot'
import { dismissNotificationsForTasks } from '@/core/notifications/dismiss'

const mockEnrichmentQuery = vi.mocked(enrichmentQuery)
const dismiss = vi.mocked(dismissNotificationsForTasks)

function answer(overrides: Record<string, unknown>) {
  return {
    structuredOutput: {
      title: 'Call the plumber',
      priority: 0,
      due_at: null,
      labels: [],
      rrule: null,
      project_name: null,
      auto_snooze_minutes: null,
      recurrence_mode: null,
      notes: null,
      reasoning: 'Test reasoning',
      ...overrides,
    },
    text: null,
    durationMs: 100,
  }
}

/** A task the user already targeted, queued for enrichment again (the label added by hand). */
function targetedAndQueued(dueAt: string): number {
  const t = createTask({
    userId: TEST_USER_ID,
    userTimezone: TEST_TIMEZONE,
    input: { title: 'call the plumber friday at 3pm', due_at: dueAt },
  })
  getDb()
    .prepare("UPDATE tasks SET labels = json_insert(labels, '$[#]', 'ai-to-process') WHERE id = ?")
    .run(t.id)
  return t.id
}

describe('enrichment dismisses the banner of a target it moved (latent bug #2)', () => {
  beforeAll(() => {
    setupTestDb()
    getDb().prepare("UPDATE users SET ai_enrichment_mode = 'sdk' WHERE id = ?").run(TEST_USER_ID)
  })

  afterAll(() => teardownTestDb())

  beforeEach(() => {
    // Thursday 2026-01-15, 10:00 Chicago.
    vi.setSystemTime(new Date('2026-01-15T16:00:00Z'))
    _resetCircuitBreaker()
    _resetProcessingState()
    mockEnrichmentQuery.mockReset()
    dismiss.mockClear()
  })

  test('re-enriching a targeted task to a new target dismisses that task', async () => {
    const id = targetedAndQueued('2026-01-15T14:00:00.000Z') // 08:00 today, overdue
    mockEnrichmentQuery.mockResolvedValueOnce(answer({ due_at: '2026-01-16T15:00:00' }))
    await enrichSingleTask(id, TEST_USER_ID)

    expect(getTaskById(id)!.due_at).toBe('2026-01-16T21:00:00.000Z')
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(dismiss).toHaveBeenCalledWith(TEST_USER_ID, [id])
  })

  test('a re-enrichment that leaves the target alone dismisses nothing', async () => {
    const id = targetedAndQueued('2026-01-16T21:00:00.000Z')
    mockEnrichmentQuery.mockResolvedValueOnce(answer({ due_at: '2026-01-16T15:00:00' }))
    await enrichSingleTask(id, TEST_USER_ID)

    expect(getTaskById(id)!.title).toBe('Call the plumber')
    expect(getTaskById(id)!.due_at).toBe('2026-01-16T21:00:00.000Z')
    expect(dismiss).not.toHaveBeenCalled()
  })

  test("a task's first target (it had none) dismisses nothing: no banner can exist", async () => {
    const t = createTask({
      userId: TEST_USER_ID,
      userTimezone: TEST_TIMEZONE,
      input: { title: 'call the plumber tomorrow at 3pm' },
    })
    expect(getTaskById(t.id)!.labels).toContain('ai-to-process')
    mockEnrichmentQuery.mockResolvedValueOnce(answer({ due_at: '2026-01-16T15:00:00' }))
    await enrichSingleTask(t.id, TEST_USER_ID)

    expect(getTaskById(t.id)!.due_at).toBe('2026-01-16T21:00:00.000Z')
    expect(dismiss).not.toHaveBeenCalled()
  })
})
