/**
 * Undo: the user's newest entry, or a given one (`undoLatest`). The replay
 * itself, shared with redo, is `replayEntry` (`replay.ts`).
 */

import { withTransaction } from '@/core/db'
import type { UndoResult } from '@/types'
import { afterUndoRedo, entryState, selectUndoEntries, type ParsedUndoEntry } from './entries'
import { replayEntry } from './replay'

/** Why a by-id undo refused: the entry is not the one a bare undo would take. */
export type UndoConflictReason = 'not_latest' | 'already_undone' | 'gone'

/** What `undoLatest` did. */
export type UndoOutcome =
  | { status: 'undone'; id: number; result: UndoResult }
  | { status: 'empty' }
  | { status: 'conflict'; reason: UndoConflictReason; newest_undoable_id: number | null }

/**
 * Undo the user's newest not-undone entry — only if it is `expectedId`, when
 * one is given (2026-10-26, scoped native Undo).
 *
 * A widget or the watch keeps the `undo_id` of its own last action and sends
 * it back: "undo THIS". If anything newer has been logged since (another
 * device, the web), or that entry was already undone or purged, nothing is
 * undone and the caller hears why (`conflict`, with what IS newest), instead
 * of an Undo quietly reversing someone else's action. The check reads the
 * stack inside the same transaction as the undo, so no write can land
 * between them. Without `expectedId` this is the bare undo, unchanged.
 */
export function undoLatest(userId: number, expectedId?: number): UndoOutcome {
  const outcome = withTransaction((tx): UndoOutcome & { entry?: ParsedUndoEntry } => {
    const [parsed] = selectUndoEntries(userId, { undone: false, limit: 1 })
    if (expectedId !== undefined && parsed?.id !== expectedId) {
      const state = entryState(userId, expectedId)
      return {
        status: 'conflict',
        reason: state === 'gone' ? 'gone' : state === 'undone' ? 'already_undone' : 'not_latest',
        newest_undoable_id: parsed?.id ?? null,
      }
    }
    if (!parsed) return { status: 'empty' }

    replayEntry(tx, parsed, 'undo')
    return {
      status: 'undone',
      id: parsed.id,
      entry: parsed,
      result: {
        undone_action: parsed.action as UndoResult['undone_action'],
        description: parsed.description,
        tasks_affected: parsed.snapshots.length,
      },
    }
  })

  if (outcome.status !== 'undone') return outcome
  const { entry, ...done } = outcome
  afterUndoRedo(userId, [entry!], 'undo')
  return done
}

/**
 * Execute undo for the most recent non-undone action
 *
 * @param userId The user performing the undo
 * @returns The result of the undo operation, or null if nothing to undo
 */
export function executeUndo(userId: number): UndoResult | null {
  const outcome = undoLatest(userId)
  return outcome.status === 'undone' ? outcome.result : null
}
