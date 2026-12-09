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
import { Button } from '@/components/ui/button'
import { useDayStart } from '@/components/PreferencesProvider'
import {
  moveTimeLabel,
  selectionMoves,
  type SelectionMove,
  type SelectionMovePlan,
  type SelectionMoveScope,
} from '@/lib/defer-selection'

/** A selection move waiting on the user's answer. */
export interface SelectionMoveRequest {
  plan: SelectionMovePlan
  onMove: (scope: SelectionMoveScope) => void
}

/**
 * Holds a selection's Target or Defer until it is answered (RULE SEL-MOVE-ASK,
 * home: src/lib/defer-selection.ts). `ask` runs the move at once when the plan
 * needs no asking (no upcoming target moves), else opens the confirmation;
 * Cancel sends nothing and leaves the selection as it was.
 */
export function useSelectionMoveConfirm() {
  const [request, setRequest] = useState<SelectionMoveRequest | null>(null)
  const ask = useCallback(
    (plan: SelectionMovePlan, onMove: (scope: SelectionMoveScope) => void) => {
      if (plan.ask) setRequest({ plan, onMove })
      else onMove('all')
    },
    [],
  )
  const choose = useCallback(
    (scope: SelectionMoveScope) => {
      setRequest(null)
      request?.onMove(scope)
    },
    [request],
  )
  const cancel = useCallback(() => setRequest(null), [])
  return { ask, request, choose, cancel }
}

/**
 * THE CONFIRMATION FOR MOVING UPCOMING TARGETS (Trent, 2026-12-09: "if we're
 * going to be moving targets that haven't happened yet, it should ask for
 * confirmation… The toast can't stop you"). The app's rule elsewhere is Undo
 * over confirm; this one is his.
 *
 * Lists each upcoming move whole ("Call the plumber" 12:00 PM → 9:00 AM,
 * earlier) — titles wrap, never truncate; a long selection scrolls — then the
 * notes: the past targets that also move, the undated tasks a Target gives a
 * first target, the ones already there. Buttons stacked (they carry counts and
 * must fit 375px): Move N; Move N past only, with past targets in the mix;
 * Cancel.
 */
export function SelectionMoveConfirm({
  request,
  timezone,
  onChoose,
  onCancel,
}: {
  request: SelectionMoveRequest | null
  timezone: string
  onChoose: (scope: SelectionMoveScope) => void
  onCancel: () => void
}) {
  const dayStart = useDayStart()
  // The last request stays drawn while the dialog closes, so its words don't
  // blank out mid-animation.
  const [last, setLast] = useState(request)
  if (request && request !== last) setLast(request)
  const plan = (request ?? last)?.plan
  const now = new Date()
  const when = (iso: string) => moveTimeLabel(iso, timezone, dayStart, now)
  const upcoming = plan?.upcoming.length ?? 0
  const moving = plan ? selectionMoves(plan, 'all').length : 0
  const past = plan?.past.length ?? 0
  const verb = plan?.action === 'defer' ? 'Defer' : 'Target'
  return (
    <AlertDialog open={request !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent className="max-w-sm" data-move-confirm>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {upcoming === 1
              ? 'Move a target that hasn’t come yet?'
              : `Move ${upcoming} targets that haven’t come yet?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {verb} · {plan ? when(plan.at) : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {plan && (
          <div className="max-h-[45vh] space-y-3 overflow-y-auto text-sm">
            <ul className="space-y-1.5" data-move-upcoming>
              {plan.upcoming.map((m) => (
                <MoveLine key={m.task.id} move={m} when={when} />
              ))}
            </ul>
            <MoveNotes plan={plan} when={when} />
          </div>
        )}
        <AlertDialogFooter className="flex-col gap-2 sm:flex-col sm:space-x-0">
          <AlertDialogAction className="w-full" data-move-all onClick={() => onChoose('all')}>
            Move {moving}
          </AlertDialogAction>
          {past > 0 && (
            <Button
              variant="outline"
              className="w-full"
              data-move-past-only
              onClick={() => onChoose('past')}
            >
              Move {past} past only
            </Button>
          )}
          <AlertDialogCancel className="mt-0 w-full" onClick={onCancel}>
            Cancel
          </AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** "Call the plumber" 12:00 PM → 9:00 AM (earlier). */
function MoveLine({ move, when }: { move: SelectionMove; when: (iso: string) => string }) {
  const to = move.queued ? `the Tasks queue, ${when(move.to)}` : when(move.to)
  const why = [move.direction, move.capped ? 'stops at its deadline' : null]
    .filter(Boolean)
    .join(', ')
  return (
    <li data-move-line={move.task.id} className="break-words">
      <span className="font-medium">{move.task.title}</span>{' '}
      <span className="text-muted-foreground">
        {move.from ? when(move.from) : ''} → {to} ({why})
      </span>
    </li>
  )
}

/** What else the press does: past targets, first targets, ones already there, ones left alone. */
function MoveNotes({ plan, when }: { plan: SelectionMovePlan; when: (iso: string) => string }) {
  const notes: { key: string; text: React.ReactNode }[] = []
  const past = plan.past.length
  if (past > 0) {
    notes.push({
      key: 'past',
      text: `${past} past ${past === 1 ? 'target moves' : 'targets move'} too.`,
    })
  }
  for (const m of plan.firsts) {
    notes.push({
      key: `first-${m.task.id}`,
      text: (
        <>
          <span className="font-medium">{m.task.title}</span> gets a target
        </>
      ),
    })
  }
  for (const t of plan.noops) {
    notes.push({
      key: `noop-${t.id}`,
      text: (
        <>
          <span className="font-medium">{t.title}</span> is already at {when(t.due_at!)}
        </>
      ),
    })
  }
  const undated = plan.undated.length
  if (undated > 0) {
    notes.push({
      key: 'undated',
      text: `${undated} with no target ${undated === 1 ? 'is' : 'are'} left alone.`,
    })
  }
  if (notes.length === 0) return null
  return (
    <ul className="text-muted-foreground space-y-1.5" data-move-notes>
      {notes.map((n) => (
        <li key={n.key} className="break-words">
          {n.text}
        </li>
      ))}
    </ul>
  )
}
