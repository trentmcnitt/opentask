/**
 * DI-A04: enrichment's apply commits with its undo entry, or not at all — the
 * AI half of di-atomic-mutations.test.ts, in its own file because it mocks the
 * AI modules (which changes what createTask does for every row there).
 *
 * The undo entry's INSERT is made to fail (a SQLite trigger, no database
 * mocks). Enrichment catches the error and counts a failed attempt, so the
 * call does not throw; what must hold is that NOTHING the AI answered reached
 * the task (title, priority and target unchanged, no undo entry). The control
 * shows the same answer does apply, with one 'edit' entry, when nothing fails.
 * Only a RE-enrichment logs an entry, so that is the case tested. The clock is frozen on 2026-01-15, 10:00 Chicago.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'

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
import { createTask, getTaskById, updateTask } from '@/core/tasks'
import { enrichSingleTask, _resetCircuitBreaker, _resetProcessingState } from '@/core/ai/enrichment'
import { enrichmentQuery } from '@/core/ai/enrichment-slot'
import { setupTestDb, teardownTestDb, TEST_TIMEZONE, TEST_USER_ID } from '../helpers/setup'

const NOW = new Date('2026-01-15T16:00:00Z')

const answer = {
  structuredOutput: {
    title: 'Renew the parking permit',
    priority: 3,
    due_at: '2026-01-20T09:00:00',
    labels: [],
    rrule: null,
    project_name: null,
    auto_snooze_minutes: null,
    recurrence_mode: null,
    notes: null,
    reasoning: 'Synthetic answer',
  },
  text: null,
  durationMs: 1,
}

const secondAnswer = {
  ...answer,
  structuredOutput: {
    ...answer.structuredOutput,
    title: 'Renew the residents permit',
    priority: 2,
  },
}

function undoCount(): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM undo_log').get() as { n: number }).n
}

describe('DI-A04: enrichment applies with its undo entry, or not at all', () => {
  beforeEach(() => {
    vi.setSystemTime(NOW)
    setupTestDb()
    getDb().prepare("UPDATE users SET ai_enrichment_mode = 'sdk' WHERE id = ?").run(TEST_USER_ID)
    _resetCircuitBreaker()
    _resetProcessingState()
    vi.mocked(enrichmentQuery).mockResolvedValue(answer)
  })

  afterEach(() => {
    teardownTestDb()
    vi.useRealTimers()
  })

  /**
   * A task up for RE-enrichment: the initial enrichment of a new task writes
   * no undo entry of its own (undoing the create takes it, by design —
   * `isInitialEnrichment`), so the row under test is a task already enriched
   * once, edited, and handed back to the AI (`ai-to-process` added by hand).
   */
  async function reEnrichable() {
    const t = createTask({
      userId: TEST_USER_ID,
      userTimezone: TEST_TIMEZONE,
      input: { title: 'renew parking permit high priority by tuesday' },
    })
    await enrichSingleTask(t.id, TEST_USER_ID)
    updateTask({
      userId: TEST_USER_ID,
      userTimezone: TEST_TIMEZONE,
      taskId: t.id,
      input: { title: 'renew the residents parking permit' },
    })
    getDb()
      .prepare(
        "UPDATE tasks SET labels = json_insert(labels, '$[#]', 'ai-to-process') WHERE id = ?",
      )
      .run(t.id)
    vi.mocked(enrichmentQuery).mockResolvedValue(secondAnswer)
    return t
  }

  test('control: with nothing failing, a re-enrichment applies with one edit entry', async () => {
    const t = await reEnrichable()
    const before = undoCount()
    await enrichSingleTask(t.id, TEST_USER_ID)
    expect(getTaskById(t.id)).toMatchObject({ title: 'Renew the residents permit', priority: 2 })
    const added = getDb().prepare('SELECT action FROM undo_log ORDER BY id').all().slice(before)
    expect(added).toEqual([{ action: 'edit' }])
  })

  test('the undo entry fails → the AI answer never reaches the task', async () => {
    const t = await reEnrichable()
    const before = getTaskById(t.id)!
    expect(before.labels).toContain('ai-to-process')
    const entries = undoCount()
    getDb().exec(
      "CREATE TRIGGER zz_fail_undo BEFORE INSERT ON undo_log BEGIN SELECT RAISE(ABORT, 'forced: undo entry'); END",
    )
    await enrichSingleTask(t.id, TEST_USER_ID)
    const after = getTaskById(t.id)!
    expect(after).toMatchObject({
      title: before.title,
      priority: before.priority,
      due_at: before.due_at,
      rrule: before.rrule,
    })
    expect(undoCount()).toBe(entries)
  })
})
