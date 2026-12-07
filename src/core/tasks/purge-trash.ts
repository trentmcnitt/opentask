/**
 * Trash purge - permanently deletes tasks trashed more than retention period
 *
 * Default retention is 30 days.
 */

import { withTransaction } from '@/core/db'
import { log } from '@/lib/logger'
import { parseEnvInt } from '@/lib/env'

const DEFAULT_RETENTION_DAYS = 30

export function purgeOldTrash(): number {
  // parseEnvInt: an unparseable value falls back to the default (a bare parseInt gave NaN,
  // an Invalid Date cutoff and a RangeError, so the purge never ran).
  const retentionDays = parseEnvInt(
    process.env.OPENTASK_RETENTION_TRASH_DAYS,
    DEFAULT_RETENTION_DAYS,
  )

  const cutoffDate = new Date()
  cutoffDate.setDate(cutoffDate.getDate() - retentionDays)
  const cutoffIso = cutoffDate.toISOString()

  // Execute all deletes in a transaction
  const changes = withTransaction((tx) => {
    // Delete related records before tasks to avoid FK violations
    tx.prepare(
      `
      DELETE FROM ai_insights_results
      WHERE task_id IN (
        SELECT id FROM tasks
        WHERE deleted_at IS NOT NULL AND datetime(deleted_at) < datetime(?)
      )
    `,
    ).run(cutoffIso)

    tx.prepare(
      `
      DELETE FROM completions
      WHERE task_id IN (
        SELECT id FROM tasks
        WHERE deleted_at IS NOT NULL AND datetime(deleted_at) < datetime(?)
      )
    `,
    ).run(cutoffIso)

    // Finally, delete the tasks themselves
    const result = tx
      .prepare(
        `DELETE FROM tasks WHERE deleted_at IS NOT NULL AND datetime(deleted_at) < datetime(?)`,
      )
      .run(cutoffIso)

    return result.changes
  })

  if (changes > 0) {
    log.info(
      'cron',
      `Permanently deleted ${changes} tasks trashed more than ${retentionDays} days ago`,
    )
  }

  return changes
}
