/**
 * AI-UP: the initial-enrichment test must not read purged history.
 *
 * The first enrichment of a new task writes no undo entry of its own: undoing
 * the create soft-deletes the task, the enriched version with it
 * (`isInitialEnrichment`, src/core/ai/enrichment.ts). It used to recognise
 * that case as "exactly one undo entry for this task". The undo log is
 * purged after 30 days (`purgeOldUndoLogs`), so a retry on an old task
 * (`reprocessTask`, whose own label swap is then the task's only entry) also
 * counted one, and the AI's overwrite was logged nowhere: Undo took back the
 * label swap and left the AI's edit in place, breaking "every mutation
 * undo-logged". Now the first enrichment is the one whose task's only entry
 * is its own 'create'.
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
import { createTask, getTaskById } from '@/core/tasks'
import { reprocessTask } from '@/core/tasks/reprocess'
import { executeUndo } from '@/core/undo'
import { purgeOldUndoLogs } from '@/core/undo/purge'
import { enrichSingleTask, _resetCircuitBreaker, _resetProcessingState } from '@/core/ai/enrichment'
import { enrichmentQuery } from '@/core/ai/enrichment-slot'
import { setupTestDb, teardownTestDb, TEST_TIMEZONE, TEST_USER_ID } from '../helpers/setup'

const MADE = new Date('2026-01-15T16:00:00Z')
const RAW = 'call the plumber about the kitchen tap urgent'

const answer = {
  structuredOutput: {
    title: 'Call the plumber about the kitchen tap',
    priority: 4,
    due_at: null,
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

/** This task's undo entries, oldest first. */
function entriesFor(taskId: number): { action: string; description: string }[] {
  return getDb()
    .prepare(
      `SELECT action, description FROM undo_log
        WHERE EXISTS (SELECT 1 FROM json_each(snapshot) WHERE json_extract(value, '$.task_id') = ?)
        ORDER BY id`,
    )
    .all(taskId) as { action: string; description: string }[]
}

function make() {
  return createTask({ userId: TEST_USER_ID, userTimezone: TEST_TIMEZONE, input: { title: RAW } })
}

describe('AI-UP: enrichment undo after the undo-log purge', () => {
  beforeEach(() => {
    vi.setSystemTime(MADE)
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

  test('AI-UP01: the first enrichment of a new task adds no entry; undoing the create takes it', async () => {
    const t = make()
    await enrichSingleTask(t.id, TEST_USER_ID)
    expect(getTaskById(t.id)).toMatchObject({ title: answer.structuredOutput.title, priority: 4 })
    expect(entriesFor(t.id).map((e) => e.action)).toEqual(['create'])
    executeUndo(TEST_USER_ID)
    expect(getTaskById(t.id)!.deleted_at).not.toBeNull()
  })

  test('AI-UP02: a retry on a task whose create entry was purged logs the AI edit, and Undo reverses it', async () => {
    const t = make()
    // Its first enrichment failed; 31 days on, the create entry is purged.
    getDb().prepare(`UPDATE tasks SET labels = '["ai-failed"]' WHERE id = ?`).run(t.id)
    vi.setSystemTime(new Date(MADE.getTime() + 31 * 86_400_000))
    expect(purgeOldUndoLogs()).toBeGreaterThan(0)
    expect(entriesFor(t.id)).toEqual([])

    reprocessTask({ userId: TEST_USER_ID, taskId: t.id })
    expect(entriesFor(t.id).map((e) => e.action)).toEqual(['edit'])
    await enrichSingleTask(t.id, TEST_USER_ID)
    expect(getTaskById(t.id)).toMatchObject({ title: answer.structuredOutput.title, priority: 4 })

    const entries = entriesFor(t.id)
    expect(entries.map((e) => e.action)).toEqual(['edit', 'edit'])
    expect(entries[1].description).toMatch(/^AI: Enriched task/)
    executeUndo(TEST_USER_ID)
    expect(getTaskById(t.id)).toMatchObject({ title: RAW, priority: 0 })
  })
})
