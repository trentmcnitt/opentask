/**
 * The enrichment toast's words for a task (`describeEnrichment`, the task
 * branch: `buildEnrichmentDescription`). What the sync event shows after the
 * AI changes a task, and `POST /api/tasks` with `wait` returns as
 * `ai.description`. Only the fields named in `fieldsChanged` speak, in a fixed
 * order, joined by " · ". The quota branch is pinned in qe-apply (QE-A01).
 *
 * AI is off here (the module is mocked), so `createTask` stores the task as
 * given and no enrichment runs: the test reads the words for a task built
 * directly.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import {
  setupTestDb,
  teardownTestDb,
  seedTestLabels,
  seedTestProject,
  TEST_USER_ID,
  TEST_TIMEZONE,
} from '../helpers/setup'

vi.mock('@/core/ai/sdk', () => ({
  isAIEnabled: () => false,
  initAI: async () => {},
  aiQuery: vi.fn(),
}))

import { createTask } from '@/core/tasks'
import { describeEnrichment } from '@/core/ai/enrichment'

// 10:00 AM Chicago on Thursday 2026-01-15.
const NOW = new Date('2026-01-15T16:00:00Z')

beforeAll(() => {
  setupTestDb()
  seedTestProject(2, 'Garden Club')
  seedTestLabels(['errands', 'ai-to-process'])
})

afterAll(() => {
  teardownTestDb()
})

beforeEach(() => {
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

function make(input: Record<string, unknown>) {
  return createTask({
    userId: TEST_USER_ID,
    userTimezone: TEST_TIMEZONE,
    input: { title: 'Repot the fern', ...input },
  })
}

describe('describeEnrichment — a task', () => {
  test('every field it speaks for, in order, joined by " · "', () => {
    const task = make({
      due_at: '2026-01-16T15:00:00Z', // Fri 9:00 AM Chicago
      deadline_at: '2026-01-20T23:00:00Z',
      priority: 2,
      labels: ['errands'],
      project_id: 2,
    })
    const words = describeEnrichment(task.id, TEST_USER_ID, [
      'due_at',
      'deadline_at',
      'priority',
      'project_id',
      'labels',
    ])?.description
    expect(words).toBe('Tomorrow 9:00 AM · Deadline Tue 5:00 PM · Medium · Garden Club · errands')
  })

  test('a horizon and a repeat', () => {
    const task = make({ horizon: 'weeks', rrule: 'FREQ=WEEKLY;BYDAY=SA' })
    expect(describeEnrichment(task.id, TEST_USER_ID, ['horizon', 'rrule'])?.description).toBe(
      'Within weeks · Weekly on Saturday at 9:00 AM',
    )
  })

  test('only the fields named speak; ai- labels and priority 0 never do', () => {
    const task = make({ due_at: '2026-01-16T15:00:00Z', labels: ['ai-to-process'] })
    expect(describeEnrichment(task.id, TEST_USER_ID, ['labels', 'priority'])?.description).toBe(
      undefined,
    )
    expect(describeEnrichment(task.id, TEST_USER_ID, ['title'])?.description).toBe(undefined)
  })

  test('a task that is gone has no words', () => {
    expect(describeEnrichment(999999, TEST_USER_ID, ['priority'])).toBeNull()
  })
})
