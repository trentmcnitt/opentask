/**
 * Enrichment that moves a task's target dismisses its banner (cleanup audit, latent bug #2).
 *
 * `applyEnrichment` (src/core/ai/enrichment.ts) writes its fields with one raw UPDATE, so
 * it never went through updateTask's dismiss. Re-enriching an already-targeted task (the
 * user adds `ai-to-process` by hand, or a retry) can move its `due_at`, and a banner
 * delivered for the old target was left on every device. It now dismisses when it moves
 * an existing target, except:
 * - a task enriched to its FIRST target had none, so no banner can exist for it;
 * - a task created inside the Just added window gets the "AI finished" push right after,
 *   and a dismiss for its id would clear that banner too (a title-only reminder is born
 *   with its default period's due_at, so its first enrichment moves a target).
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

vi.mock('@/core/notifications/enrichment-notify', () => ({
  notifyEnrichmentFinished: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/core/notifications/dismiss', () => ({
  dismissNotificationsForTasks: vi.fn(),
  syncBadgeCount: vi.fn(),
}))

import { getDb } from '@/core/db'
import { createTask, getTaskById, updateTask } from '@/core/tasks'
import { enrichSingleTask, _resetCircuitBreaker, _resetProcessingState } from '@/core/ai/enrichment'
import { enrichmentQuery } from '@/core/ai/enrichment-slot'
import { dismissNotificationsForTasks } from '@/core/notifications/dismiss'
import { notifyEnrichmentFinished } from '@/core/notifications/enrichment-notify'

const mockEnrichmentQuery = vi.mocked(enrichmentQuery)
const dismiss = vi.mocked(dismissNotificationsForTasks)
const aiFinished = vi.mocked(notifyEnrichmentFinished)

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

const NOW = new Date('2026-01-15T16:00:00Z') // Thursday 10:00 Chicago

/**
 * Made an hour before NOW, so outside the Just added window: no "AI finished" push follows
 * its enrichment (a task inside the window is the separate case at the end).
 */
function madeAnHourAgo<T>(make: () => T): T {
  vi.setSystemTime(new Date(NOW.getTime() - 60 * 60 * 1000))
  try {
    return make()
  } finally {
    vi.setSystemTime(NOW)
  }
}

/**
 * A task the user targeted an hour ago and has edited since (a second undo entry, so this
 * is a real re-enrichment), queued for enrichment again by hand.
 */
function targetedAndQueued(dueAt: string): number {
  const t = madeAnHourAgo(() =>
    createTask({
      userId: TEST_USER_ID,
      userTimezone: TEST_TIMEZONE,
      input: { title: 'call the plumber friday at 3pm', due_at: dueAt },
    }),
  )
  updateTask({
    userId: TEST_USER_ID,
    userTimezone: TEST_TIMEZONE,
    taskId: t.id,
    input: { notes: 'Ask about the boiler too' },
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
    vi.setSystemTime(NOW)
    _resetCircuitBreaker()
    _resetProcessingState()
    mockEnrichmentQuery.mockReset()
    dismiss.mockClear()
    aiFinished.mockClear()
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
    const t = madeAnHourAgo(() =>
      createTask({
        userId: TEST_USER_ID,
        userTimezone: TEST_TIMEZONE,
        input: { title: 'call the plumber tomorrow at 3pm' },
      }),
    )
    expect(getTaskById(t.id)!.labels).toContain('ai-to-process')
    mockEnrichmentQuery.mockResolvedValueOnce(answer({ due_at: '2026-01-16T15:00:00' }))
    await enrichSingleTask(t.id, TEST_USER_ID)

    expect(getTaskById(t.id)!.due_at).toBe('2026-01-16T21:00:00.000Z')
    expect(dismiss).not.toHaveBeenCalled()
  })

  test("a new reminder's first enrichment moves its default time and dismisses nothing", async () => {
    // A title-only reminder (the Reminders quick add, a Shortcut) is born with its default
    // period's due_at, so its first enrichment can move an existing target. The "AI
    // finished" push for it follows inside the Just added window; a dismiss sent with it
    // would clear that very banner (APNs dismisses every banner of the task id).
    const t = createTask({
      userId: TEST_USER_ID,
      userTimezone: TEST_TIMEZONE,
      input: { title: 'stretch every evening at 8:30', is_reminder: true },
    })
    const born = getTaskById(t.id)!
    expect(born.due_at).not.toBeNull()
    mockEnrichmentQuery.mockResolvedValueOnce(
      answer({ title: 'Stretch', rrule: 'FREQ=DAILY;BYHOUR=20;BYMINUTE=30' }),
    )
    await enrichSingleTask(t.id, TEST_USER_ID)

    expect(getTaskById(t.id)!.due_at).not.toBe(born.due_at)
    expect(dismiss).not.toHaveBeenCalled()
    expect(aiFinished).toHaveBeenCalledWith(t.id, TEST_USER_ID)
  })
})
