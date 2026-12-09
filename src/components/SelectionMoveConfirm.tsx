'use client'

import { useCallback, useRef, useState } from 'react'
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
import { Checkbox } from '@/components/ui/checkbox'
import { useDayStart } from '@/components/PreferencesProvider'
import { targetWhen } from '@/lib/target-when'
import {
  selectionMoves,
  type SelectionMove,
  type SelectionMovePlan,
  type SelectionMoveScope,
} from '@/lib/defer-selection'

/** A selection move waiting on the user's answer. */
export interface SelectionMoveRequest {
  plan: SelectionMovePlan
  /** `optedIn`: the opt-in's box was ticked (false without one). */
  onMove: (scope: SelectionMoveScope, optedIn: boolean) => void
  /** Cancel (or Escape): the caller puts back what it held for the answer. */
  onCancel?: () => void
  /**
   * A box the user may tick to add tasks the plan leaves out — the
   * multi-select Details editor's undated tasks ("Include 1 task with no due
   * date", unticked). With one, the confirmation opens even when no upcoming
   * target moves. Applies to Move N, never to Move N past only.
   */
  optIn?: { label: string; count: number }
}

/**
 * Holds a selection's Target or Defer until it is answered (RULE SEL-MOVE-ASK,
 * home: src/lib/defer-selection.ts). `ask` runs the move at once when the plan
 * needs no asking (no upcoming target moves), else opens the confirmation;
 * Cancel sends nothing and leaves the selection as it was.
 *
 * ONE ANSWER PER REQUEST: the live request is held in a ref and taken by the
 * first answer, so a double press of Move sends once, and the close that
 * follows a Move is not also a Cancel.
 */
export function useSelectionMoveConfirm() {
  const [request, setRequest] = useState<SelectionMoveRequest | null>(null)
  const live = useRef<SelectionMoveRequest | null>(null)
  const ask = useCallback(
    (
      plan: SelectionMovePlan,
      onMove: (scope: SelectionMoveScope, optedIn: boolean) => void,
      onCancel?: () => void,
      optIn?: SelectionMoveRequest['optIn'],
    ) => {
      if (!plan.ask && !optIn) {
        onMove('all', false)
        return
      }
      const next = { plan, onMove, onCancel, optIn }
      live.current = next
      setRequest(next)
    },
    [],
  )
  const choose = useCallback((scope: SelectionMoveScope, optedIn = false) => {
    const answered = live.current
    live.current = null
    setRequest(null)
    answered?.onMove(scope, optedIn)
  }, [])
  const cancel = useCallback(() => {
    const answered = live.current
    live.current = null
    setRequest(null)
    answered?.onCancel?.()
  }, [])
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
  onChoose: (scope: SelectionMoveScope, optedIn: boolean) => void
  onCancel: () => void
}) {
  const dayStart = useDayStart()
  // The last request stays drawn while the dialog closes, so its words don't
  // blank out mid-animation.
  const [last, setLast] = useState(request)
  // The opt-in's box: unticked on every new request.
  const [optedIn, setOptedIn] = useState(false)
  if (request && request !== last) {
    setLast(request)
    setOptedIn(false)
  }
  const shown = request ?? last
  const plan = shown?.plan
  const optIn = shown?.optIn
  const now = new Date()
  const when = (iso: string) => targetWhen(iso, timezone, dayStart, now)
  const upcoming = plan?.upcoming.length ?? 0
  const moving =
    (plan ? selectionMoves(plan, 'all').length : 0) + (optIn && optedIn ? optIn.count : 0)
  const past = plan?.past.length ?? 0
  const verb = plan?.action === 'defer' ? 'Defer' : 'Target'
  return (
    <AlertDialog open={request !== null} onOpenChange={(open) => !open && onCancel()}>
      {/* `data-blocks-page-keys`: the dashboard's shortcuts stay out while it
          is open (Backspace would trash the selection behind it); the key
          handler keeps the window's own (Cmd+Z, Cmd+A) out too. The default
          width: a full row on a phone, 32rem from `sm` up, room for a title. */}
      <AlertDialogContent
        data-move-confirm
        data-blocks-page-keys
        onKeyDown={(e) => e.stopPropagation()}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmTitle(upcoming)}</AlertDialogTitle>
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
            {optIn && (
              <label className="flex cursor-pointer items-center gap-3" data-move-opt-in>
                <Checkbox
                  checked={optedIn}
                  onCheckedChange={(checked) => setOptedIn(checked === true)}
                />
                <span>{optIn.label}</span>
              </label>
            )}
          </div>
        )}
        <AlertDialogFooter className="flex-col gap-2 sm:flex-col">
          <AlertDialogAction
            className="w-full"
            data-move-all
            onClick={() => onChoose('all', optedIn)}
          >
            Move {moving}
          </AlertDialogAction>
          {past > 0 && (
            <Button
              variant="outline"
              className="w-full"
              data-move-past-only
              onClick={() => onChoose('past', false)}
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

/** The question: the upcoming moves, or — none, only the opt-in — the date change. */
function confirmTitle(upcoming: number): string {
  if (upcoming === 0) return 'Confirm date change'
  if (upcoming === 1) return 'Move a target that hasn’t come yet?'
  return `Move ${upcoming} targets that haven’t come yet?`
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
