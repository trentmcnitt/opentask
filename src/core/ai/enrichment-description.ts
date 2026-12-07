/**
 * The enrichment toast's words: what the AI changed, as the user reads it
 * ("Tomorrow 9:00 AM · Medium · Shopping"; a quota's "3× a week · Reminds at
 * Midday"). `describeEnrichment` is the one entry: the sync event's payload
 * (`emitEnrichmentComplete` in ./enrichment.ts) and `POST /api/tasks` with
 * `wait` both read it. Moved out of ./enrichment.ts verbatim (CORE-13,
 * 2026-12-07); ./enrichment.ts re-exports `describeEnrichment`.
 */

import { getDb } from '@/core/db'
import type { Task } from '@/types'
import { getTaskById } from '@/core/tasks'
import { deckDayWords, relativeOf } from '@/lib/task-segments'
import { dayBoundaryForUser } from '@/core/tasks/rollover-time'
import { listTimeSlots } from '@/core/time-slots'
import type { TimeSlot } from '@/lib/time-slot-assign'
import { isTracked } from '@/lib/track'
import { quotaCadenceWords, quotaPromptWords } from './quota-enrichment'
import { formatDueTimeParts } from '@/lib/format-date'
import { formatRRule } from '@/lib/format-rrule'
import { relativeTargetWords } from '@/lib/editor-target-labels'
import { getPriorityOption } from '@/lib/priority'

/** How a horizon reads in the enrichment toast ("Within weeks"). */
const HORIZON_TOAST_LABELS: Record<NonNullable<Task['horizon']>, string> = {
  days: 'Within days',
  weeks: 'Within weeks',
  months: 'Within months',
  eventually: 'Eventually',
}

/**
 * A relative target the AI set (2026-10-24): "the day before at 8:30 PM" — the
 * target then moves with the deadline.
 */
function relativeToastPart(task: Task, fieldsChanged: string[]): string | null {
  const relative = relativeOf(task)
  if (task.rrule || !relative || !fieldsChanged.includes('target_days_before')) return null
  return relativeTargetWords(relative.days_before, relative.time)
}

/**
 * Build a concise toast description from enrichment results.
 * Shows actual values (not field names): "Tomorrow 9:00 AM · Medium · Shopping"
 */
function buildEnrichmentDescription(
  task: Task,
  fieldsChanged: string[],
  userTimezone: string,
  /** The user's day boundary: "Tomorrow 9:00 AM" / "On deck tomorrow" by OpenTask day. */
  dayStart: string,
  projectName?: string,
): string | undefined {
  const parts: string[] = []

  // A reminder's due_at is bookkeeping for "which occurrence is next", never a
  // deadline, so saying "in 5 days" about one would be describing debt it does
  // not carry. Its schedule alone is the news.
  if (!task.is_reminder && fieldsChanged.includes('due_at') && task.due_at) {
    parts.push(formatDueTimeParts(task.due_at, userTimezone, dayStart).relative)
  }

  const relative = relativeToastPart(task, fieldsChanged)
  if (relative) parts.push(relative)

  // On deck (D3): a day with no time — "On deck tomorrow", "On deck Sat Oct 24".
  if (fieldsChanged.includes('on_deck_day') && task.on_deck_day) {
    parts.push(`On deck ${deckDayWords(task.on_deck_day, userTimezone, new Date(), dayStart)}`)
  }

  if (fieldsChanged.includes('deadline_at') && task.deadline_at) {
    parts.push(`Deadline ${formatDueTimeParts(task.deadline_at, userTimezone, dayStart).relative}`)
  }

  if (fieldsChanged.includes('horizon') && task.horizon) {
    parts.push(HORIZON_TOAST_LABELS[task.horizon])
  }

  if (fieldsChanged.includes('rrule') && task.rrule) {
    parts.push(formatRRule(task.rrule, task.anchor_time))
  }

  if (fieldsChanged.includes('priority') && task.priority > 0) {
    parts.push(getPriorityOption(task.priority).label)
  }

  if (fieldsChanged.includes('project_id') && projectName) {
    parts.push(projectName)
  }

  if (fieldsChanged.includes('labels')) {
    const displayLabels = task.labels.filter((l) => !l.startsWith('ai-'))
    if (displayLabels.length > 0) {
      parts.push(displayLabels.join(', '))
    }
  }

  return parts.length > 0 ? parts.join(' · ') : undefined
}

/**
 * The task as enriched, and the toast's words for what the AI changed
 * (`buildEnrichmentDescription`; a quota's in `quotaEnrichmentDescription`).
 * The sync event's payload, and `POST /api/tasks` with `wait` (2026-10-24),
 * whose `ai.description` is the same string. Null when the task is gone.
 */
export function describeEnrichment(
  taskId: number,
  userId: number,
  enrichedFields: string[],
): { task: Task; description: string | undefined } | null {
  const db = getDb()
  const enrichedTask = getTaskById(taskId)
  if (!enrichedTask) return null
  if (isTracked(enrichedTask)) {
    return {
      task: enrichedTask,
      description: quotaEnrichmentDescription(enrichedTask, enrichedFields, listTimeSlots(userId)),
    }
  }

  const userRow = db.prepare('SELECT timezone FROM users WHERE id = ?').get(userId) as
    | { timezone: string }
    | undefined
  const projectName = enrichedTask.project_id
    ? (
        db.prepare('SELECT name FROM projects WHERE id = ?').get(enrichedTask.project_id) as
          | { name: string }
          | undefined
      )?.name
    : undefined

  return {
    task: enrichedTask,
    description: buildEnrichmentDescription(
      enrichedTask,
      enrichedFields,
      userRow?.timezone ?? 'America/Chicago',
      dayBoundaryForUser(userId),
      projectName,
    ),
  }
}

/**
 * A quota's toast (2026-10-24): "3× a week · Reminds at Midday · fitness" —
 * the count and period when either changed, the reminder setting when it did,
 * then priority and labels as for a task.
 */
function quotaEnrichmentDescription(
  task: Task,
  fieldsChanged: string[],
  slots: TimeSlot[],
): string | undefined {
  const parts: string[] = []
  if (fieldsChanged.includes('rrule') || fieldsChanged.includes('progress_target')) {
    const cadence = quotaCadenceWords(task)
    if (cadence) parts.push(cadence)
  }
  if (fieldsChanged.includes('quota_prompt_config')) {
    const prompt = quotaPromptWords(task, slots)
    if (prompt) parts.push(prompt)
  }
  if (fieldsChanged.includes('priority') && task.priority > 0) {
    parts.push(getPriorityOption(task.priority).label)
  }
  if (fieldsChanged.includes('labels')) {
    const displayLabels = task.labels.filter((l) => !l.startsWith('ai-'))
    if (displayLabels.length > 0) parts.push(displayLabels.join(', '))
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
}
