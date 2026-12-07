/**
 * Redo: the next undone entry, or a given one (`redoNext`). The replay
 * itself, shared with undo, is `replayEntry` (`replay.ts`).
 */

import { withTransaction } from '@/core/db'
import type { RedoResult } from '@/types'
import { afterUndoRedo, entryState, selectUndoEntries, type ParsedUndoEntry } from './entries'
import { replayEntry } from './replay'

/** Why a by-id redo refused: the entry is not the one a bare redo would take. */
export type RedoConflictReason = 'not_next' | 'not_undone' | 'gone'

/** What `redoNext` did. */
export type RedoOutcome =
  | { status: 'redone'; id: number; result: RedoResult }
  | { status: 'empty' }
  | { status: 'conflict'; reason: RedoConflictReason; next_redoable_id: number | null }

/**
 * Redo the entry a bare redo would take — the oldest undone one, since undo
 * marks entries from the top of the stack down — only if it is `expectedId`,
 * when one is given (2026-10-26, scoped native Undo; `undoLatest`'s twin).
 * `not_undone`: that entry is live (redone already, or never undone);
 * `not_next`: it is undone, but another undone entry comes first. Checked in
 * the redo's own transaction. Without `expectedId` this is the bare redo.
 */
export function redoNext(userId: number, expectedId?: number): RedoOutcome {
  const outcome = withTransaction((tx): RedoOutcome & { entry?: ParsedUndoEntry } => {
    const [parsed] = selectUndoEntries(userId, { undone: true, limit: 1 })
    if (expectedId !== undefined && parsed?.id !== expectedId) {
      const state = entryState(userId, expectedId)
      return {
        status: 'conflict',
        reason: state === 'gone' ? 'gone' : state === 'live' ? 'not_undone' : 'not_next',
        next_redoable_id: parsed?.id ?? null,
      }
    }
    if (!parsed) return { status: 'empty' }

    replayEntry(tx, parsed, 'redo')
    return {
      status: 'redone',
      id: parsed.id,
      entry: parsed,
      result: {
        redone_action: parsed.action as RedoResult['redone_action'],
        description: parsed.description,
        tasks_affected: parsed.snapshots.length,
      },
    }
  })

  if (outcome.status !== 'redone') return outcome
  const { entry, ...done } = outcome
  afterUndoRedo(userId, [entry!], 'redo')
  return done
}

/**
 * Execute redo for the most recently undone action
 *
 * @param userId The user performing the redo
 * @returns The result of the redo operation, or null if nothing to redo
 */
export function executeRedo(userId: number): RedoResult | null {
  const outcome = redoNext(userId)
  return outcome.status === 'redone' ? outcome.result : null
}
