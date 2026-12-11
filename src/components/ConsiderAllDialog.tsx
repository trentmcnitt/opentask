'use client'

import { useCallback, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import type { ReminderGroup } from '@/hooks/useReminders'
import type { RemindersSummary } from '@/lib/reminders-summary'
import { considerAllWords, type ConsiderAllScope } from '@/lib/consider-all-words'
import { bulkSweep, type StayCounts } from '@/lib/bulk-consider'

const NO_PICKS: ReadonlySet<number | string> = new Set()

/** What a "Considered all" tap is about to do, held until the user confirms. */
export type ConsiderAllRequest =
  | { kind: 'so-far'; count: number; stays: StayCounts; labels: string[] }
  | { kind: 'slot'; group: ReminderGroup; label: string; picked: ReadonlySet<number | string> }

/** The request as the words see it: what the sweep takes and leaves, and where. */
function scopeOf(request: ConsiderAllRequest): ConsiderAllScope {
  if (request.kind === 'slot') {
    const sweep = bulkSweep([request.group], request.picked)
    return { kind: 'slot', count: sweep.count, stays: sweep.stays, labels: [request.label] }
  }
  return { kind: 'so-far', count: request.count, stays: request.stays, labels: request.labels }
}

/**
 * Confirmation for the two sweep buttons on the Reminders surface — the
 * headline's "Considered all so far" and a slot's "Considered all". Trent
 * asked for it (2026-09-05): a single tap that clears 26 thoughts is easy to
 * hit by accident, and the toast's Undo is a five-second window. Marking one
 * thought, or a hand-picked selection, needs no confirmation — the user
 * already said exactly which ones.
 *
 * One line, two buttons. The confirm button carries the number so the scope
 * is in the sentence you agree to, not just the title. Since 2026-12-10 the
 * number is what the sweep takes: High and Urgent reminders stay, and the
 * dialog says so (RULE REM-BULK-SKIPS-HIGH, `considerAllWords`).
 */
export function ConsiderAllDialog({
  request,
  onConfirm,
  onCancel,
}: {
  request: ConsiderAllRequest | null
  onConfirm: () => void
  onCancel: () => void
}) {
  const words = request ? considerAllWords(scopeOf(request)) : null

  return (
    <AlertDialog open={request !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent className="max-w-sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{words?.title}</AlertDialogTitle>
          {words?.stays && (
            <p className="text-sm font-medium" data-consider-all-stays>
              {words.stays}
            </p>
          )}
          <AlertDialogDescription>
            {words?.description} You can undo afterward.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} data-consider-all-confirm>
            {words?.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/**
 * Holds the pending sweep until the dialog answers it. `askSoFar` / `askSlot`
 * replace what the two buttons used to do directly; `confirm` performs it.
 */
export function useConsiderAll(
  actions: { considerSoFar: () => void; completeGroup: (group: ReminderGroup) => void },
  unslottedLabel: string,
  /** The selection: a High or Urgent row picked by hand goes along (`bulkSweep`). */
  picked: ReadonlySet<number | string> = NO_PICKS,
) {
  const [request, setRequest] = useState<ConsiderAllRequest | null>(null)
  const askSoFar = useCallback(
    (summary: RemindersSummary<ReminderGroup>) => {
      // What the sweep takes, not every waiting row: High and Urgent stay
      // (picked by hand, they go). Named: only the periods it takes from.
      const sweep = bulkSweep(summary.started, picked)
      setRequest({
        kind: 'so-far',
        count: sweep.count,
        stays: sweep.stays,
        labels: summary.started
          .filter((g) => bulkSweep([g], picked).count > 0)
          .map((g) => g.slot?.label ?? unslottedLabel),
      })
    },
    [unslottedLabel, picked],
  )
  const askSlot = useCallback(
    (group: ReminderGroup) =>
      setRequest({ kind: 'slot', group, label: group.slot?.label ?? unslottedLabel, picked }),
    [unslottedLabel, picked],
  )
  const cancel = useCallback(() => setRequest(null), [])
  const confirm = useCallback(() => {
    setRequest(null)
    if (!request) return
    if (request.kind === 'slot') actions.completeGroup(request.group)
    else actions.considerSoFar()
  }, [request, actions])
  return { request, askSoFar, askSlot, confirm, cancel }
}
