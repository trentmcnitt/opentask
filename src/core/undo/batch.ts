/**
 * Batch undo/redo operations
 *
 * Undoes or redoes multiple entries atomically within a single transaction.
 * Supports three modes:
 * - sessionStartId: undo all entries after this ID (session boundary)
 * - throughId: undo/redo entries down to (and including) this specific entry
 * - count: undo/redo a specific number of entries
 */

import { withTransaction } from '@/core/db'
import { afterUndoRedo, selectUndoEntries, type ParsedUndoEntry } from './entries'
import { replayEntry, type ReplayDirection } from './replay'
import { countUndoable, countRedoable } from './index'

export interface BatchUndoOptions {
  sessionStartId?: number
  throughId?: number
  count?: number
}

export interface BatchRedoOptions {
  throughId?: number
  count?: number
}

export interface BatchResult {
  count: number
  remaining_undoable: number
  remaining_redoable: number
}

/**
 * Undo multiple entries atomically.
 *
 * Entries are undone from the top of the stack (most recent first) down to the
 * specified boundary. All entries are undone within a single transaction so
 * either all succeed or none do.
 */
export function executeBatchUndo(userId: number, options: BatchUndoOptions): BatchResult {
  // From the top of the stack down to the boundary
  const entries = selectUndoEntries(userId, {
    undone: false,
    afterId: options.sessionStartId,
    fromId: options.throughId,
    limit: options.count,
  })

  return replayBatch(userId, entries, 'undo')
}

/**
 * Redo multiple entries atomically.
 *
 * Entries are redone from the bottom of the undo stack (oldest undone first)
 * up to the specified boundary. All entries are redone within a single
 * transaction.
 */
export function executeBatchRedo(userId: number, options: BatchRedoOptions): BatchResult {
  // Oldest undone first, up to the boundary, so entries are redone in the
  // order they were originally made
  const entries = selectUndoEntries(userId, {
    undone: true,
    throughId: options.throughId,
    limit: options.count,
  })

  return replayBatch(userId, entries, 'redo')
}

/**
 * Both halves' work once the entries are chosen: all replayed in ONE
 * transaction (all or none), then the after-commit events, then what is left
 * on each stack. Nothing chosen: nothing written, the counts as they are.
 */
function replayBatch(
  userId: number,
  entries: ParsedUndoEntry[],
  direction: ReplayDirection,
): BatchResult {
  if (entries.length > 0) {
    withTransaction((tx) => {
      for (const entry of entries) replayEntry(tx, entry, direction)
    })
    afterUndoRedo(userId, entries, direction)
  }
  return {
    count: entries.length,
    remaining_undoable: countUndoable(userId),
    remaining_redoable: countRedoable(userId),
  }
}
