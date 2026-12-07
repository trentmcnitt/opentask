/**
 * Surgical undo and redo: ONE replay of an undo-log entry, in either direction.
 *
 * Undo restores the fields the original action changed to their `before_state`;
 * redo re-applies their `after_state`. Only those fields are written, so an
 * edit made between the action and the undo is not clobbered.
 *
 * One function for both directions (CORE-3, 2026-12-07): every fence a replay
 * goes through — the quota period (`periodMoved`), the rollover
 * (`rolledOverSince`), the automatic target (`withoutAutoTarget`) — and the
 * relative-link heal apply to undo and redo alike. Before, `undoEntry` and
 * `redoEntry` were two copies, and a fence added to one would have let the
 * other replay straight through it.
 */

import Database from 'better-sqlite3'
import { reinsertCompletion } from './completion-row'
import { nowUtc } from '@/core/recurrence'
import { applyFieldsToTask } from './apply-fields'
import { periodMoved } from './log-action'
import { rolledOverSince } from './rollover-fence'
import { ensureLead, withoutAutoTarget } from './auto-target-fence'
import { compensate, countBefore } from './progress-compensation'
import { healRelativeLinks, rowsLinkedTo } from '@/core/tasks/relative-link-heal'
import { applyPromptDefault, applySlotRow, applyTargetRows, applyUserSettings } from './slot-row'
import type { ParsedUndoEntry } from './entries'

export type ReplayDirection = 'undo' | 'redo'

/**
 * Undo or redo a single parsed entry within an existing transaction. Used by
 * the single undo / redo (`undoLatest`, `redoNext`) and the batch
 * (`executeBatchUndo`, `executeBatchRedo`).
 */
export function replayEntry(
  tx: Database.Database,
  entry: ParsedUndoEntry,
  direction: ReplayDirection,
): void {
  // The side of each snapshot this direction writes back.
  const side = direction === 'undo' ? 'before' : 'after'

  // A slot edit/delete: the slot row as it was (undo) or as the change left
  // it (redo), alongside the reminders and quota prompt periods it moved (the
  // ordinary snapshot loop below), the default prompt period if the delete
  // repointed it, and the settings linked to it that the delete made custom
  // (anchor times).
  if (entry.slotState) {
    if (direction === 'undo') applySlotRow(tx, entry.slotState.after, entry.slotState.before)
    else applySlotRow(tx, entry.slotState.before, entry.slotState.after)
    applyPromptDefault(tx, entry.slotState, side)
    applyUserSettings(tx, entry.slotState, side, entry.id)
    applyTargetRows(tx, entry.slotState, side, entry.id)
  }

  if (entry.action === 'create') {
    // Undoing a 'create' soft-deletes the task; redoing it restores it from trash.
    const now = nowUtc()
    for (const snapshot of entry.snapshots) {
      tx.prepare('UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
        direction === 'undo' ? now : null,
        now,
        snapshot.task_id,
      )
    }
  } else {
    // Each task's changed fields only, to this direction's side.
    for (const snapshot of entry.snapshots) {
      // A quota count from a period that has since closed: nothing to restore
      // or re-apply — either would plant last period's number in this one
      // (see `createQuotaSnapshot`). The entry is still marked below.
      if (periodMoved(tx, snapshot)) continue
      // The task queue's rollover changed this task after the entry was
      // written (B5): leave it as the rollover left it (`rollover-fence.ts`).
      if (rolledOverSince(tx, snapshot, entry.createdAt)) continue
      const count = countBefore(tx, snapshot, entry.fieldsChanged)
      // The task-queue switch is on and this would put an automatic target
      // back: applied without it, and given a lead day if it has none
      // (`auto-target-fence.ts`).
      const state = direction === 'undo' ? snapshot.before_state : snapshot.after_state
      const apply = withoutAutoTarget(state, entry.fieldsChanged)
      applyFieldsToTask(snapshot.task_id, apply.state, apply.fields)
      if (apply.dropped) ensureLead(tx, snapshot.task_id)
      // A count moved is logged as the opposite event on undo, and again as
      // a redo (`compensate`).
      compensate(tx, entry.id, snapshot, count, direction)

      // A completion's row goes with an undo of the completion and comes back
      // with its redo; a put-back ('undone') is the other way round.
      if (snapshot.completion_id) {
        const rowBack = (direction === 'undo') === (entry.action === 'undone')
        if (rowBack) reinsertCompletion(tx, snapshot.completion_id, snapshot.task_id, state)
        else tx.prepare('DELETE FROM completions WHERE id = ?').run(snapshot.completion_id)
      }
    }
  }

  // A restored link is always re-validated against the current period
  // (relative targets, 2026-10-24): every task this entry touched — a
  // snapshot applied or skipped by a fence — and a period entry's linked rows.
  healRelativeLinks(tx, [
    ...entry.snapshots.map((s) => s.task_id),
    ...(entry.slotState
      ? rowsLinkedTo(
          tx,
          [entry.slotState.before?.id, entry.slotState.after?.id].filter(
            (id): id is number => id !== undefined,
          ),
        )
      : []),
  ])

  // Undone, or live again (redo = undo the undo).
  tx.prepare('UPDATE undo_log SET undone = ? WHERE id = ?').run(
    direction === 'undo' ? 1 : 0,
    entry.id,
  )
}
