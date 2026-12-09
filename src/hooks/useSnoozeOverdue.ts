/**
 * Shared hooks for the dashboard's selection and sweep moves:
 * `useSnoozeOverdue` — the Defer button ("snooze all overdue", or the
 * selection) — and `useTargetSelected` — the selection bar's Target.
 *
 * Without a selection Defer sends every overdue task to the bulk snooze
 * endpoint: P0-P2 are always eligible. P3 (High) joins in once nothing lower
 * is left in the batch, so a list of nothing but overdue High tasks takes two
 * presses rather than refusing to move — with the server's task queue on, one
 * High per press. P4 (Urgent) is never bulk-snoozed. The rule lives in
 * `filterForBulkSnooze`; the server decides, this hook only reports (the
 * server's `summary` line, when it sends one).
 *
 * With a selection, Defer and Target move every selected task to the chosen
 * time, earlier or later, and ask first when an upcoming target would move
 * (RULE SEL-MOVE-ASK, `src/lib/defer-selection.ts`; Trent, 2026-12-09).
 */

import { OVERDUE_LOWER } from '@/lib/task-model-words'
import { useCallback, useMemo } from 'react'
import { isOverdue } from '@/lib/task-counts'
import type { Task } from '@/types'
import { showSaveError, showToast } from '@/lib/toast'
import { bulkSnoozeMessage, computeSnoozeTime, snoozeOptionNeedsDay } from '@/lib/snooze'
import {
  deferLanding,
  nothingToMoveMessage,
  planSelectionMove,
  selectionLandings,
  selectionMoveIds,
  selectionMoves,
  selectionMoveSuffix,
  sureSweepMovers,
  type SelectionMovePlan,
  type SelectionMoveScope,
} from '@/lib/defer-selection'
import type { RowPending } from '@/lib/pending-overlay'
import { nextPeriodStart, type TimeSlot } from '@/lib/time-slot-assign'
import { nextRollover } from '@/lib/opentask-day'
import { taskWord } from '@/lib/utils'
import type { BulkSnoozeDefault } from '@/components/PreferencesProvider'
import { useDayStart, useDayStartKnown, useTaskQueue } from '@/components/PreferencesProvider'

/**
 * Asks before a selection moves an upcoming target (`useSelectionMoveConfirm`'s
 * `ask`): runs `onMove` at once when nothing upcoming moves, else after the
 * user's answer — never, on Cancel.
 */
export type AskToMove = (
  plan: SelectionMovePlan,
  onMove: (scope: SelectionMoveScope) => void,
) => void

interface UseSnoozeOverdueOptions {
  displayTasks: Task[]
  /** The selected task rows (reminders and quotas already left out). */
  selectedTasks: Task[]
  /**
   * A selection's defer: the dashboard clears the selection. Called as the
   * request leaves (2026-12-01); `onSelectedRestore` puts it back if the
   * request fails.
   */
  onSelectedDone?: () => void
  onSelectedRestore?: (ids: number[]) => void
  fetchTasks: () => void
  /**
   * The dashboard's rows and their pending overlay (`src/lib/pending-overlay.ts`):
   * the rows a press moves are drawn moved at once and held over any refresh
   * older than the write. Without them the press waits for the server, as before.
   */
  setTasks?: React.Dispatch<React.SetStateAction<Task[]>>
  pending?: RowPending<Task>
  handleUndo: () => void
  onUndoCountBump?: () => void
  timezone: string
  defaultSnoozeOption: string
  /** What a plain press does: the next time slot, or `defaultSnoozeOption`. */
  bulkSnoozeDefault: BulkSnoozeDefault
  timeSlots: TimeSlot[]
  morningTime: string
  /** The selection's confirmation (RULE SEL-MOVE-ASK). */
  askToMove: AskToMove
}

/**
 * Draws rows moved at once through the dashboard's pending overlay
 * (2026-12-01): `draw` moves each row to its landing and holds it over any
 * refresh older than the write, recording each row's token in `held`;
 * `settle` keeps the ones the server moved (all, with `moved` null) and drops
 * the rest; `drop` puts them all back. A no-op without the overlay.
 */
function usePendingDraw(
  setTasks: React.Dispatch<React.SetStateAction<Task[]>> | undefined,
  pending: RowPending<Task> | undefined,
) {
  return useMemo(
    () => ({
      draw(landings: Map<number, string>, held: Map<number, number>) {
        if (!setTasks || !pending || landings.size === 0) return
        for (const [id, at] of landings) {
          held.set(
            id,
            pending.add(id, (t) => ({ ...t, due_at: at })),
          )
        }
        setTasks((prev) =>
          prev.map((t) => {
            const at = landings.get(t.id)
            return at === undefined ? t : { ...t, due_at: at }
          }),
        )
      },
      settle(held: Map<number, number>, moved: Set<number> | null) {
        for (const [id, token] of held) {
          if (moved === null || moved.has(id)) pending?.settle(id, token)
          else pending?.drop(id, token)
        }
      },
      drop(held: Map<number, number>) {
        for (const [id, token] of held) pending?.drop(id, token)
      },
    }),
    [setTasks, pending],
  )
}

/**
 * The press's one absolute defer time (`useSnoozeOverdue`), or null (with a
 * toast) while the day is unknown.
 */
function useResolveDeferTime({
  timezone,
  defaultSnoozeOption,
  bulkSnoozeDefault,
  timeSlots,
  morningTime,
}: Pick<
  UseSnoozeOverdueOptions,
  'timezone' | 'defaultSnoozeOption' | 'bulkSnoozeDefault' | 'timeSlots' | 'morningTime'
>) {
  const dayStart = useDayStart()
  const dayKnown = useDayStartKnown()
  return useCallback(
    (until: string | undefined): string | null => {
      // A plain press goes to the NEXT PERIOD by default (Trent, 2026-09-22:
      // "I want the default bulk snooze... to default to next period"), with a
      // setting to flip back to the default snooze option. With no slots there
      // is no next period, so the option is the fallback either way.
      const nextPeriod =
        bulkSnoozeDefault === 'next_period'
          ? nextPeriodStart(timeSlots, timezone, new Date())
          : null
      // The default option can be "next_period" too (2026-10-10), so it gets
      // the slots as well; with none it reads as +1h.
      // "Tomorrow" / "next period" need the user's day: before it is known
      // (the preferences still loading, nothing remembered) the press waits.
      if (
        !dayKnown &&
        until === undefined &&
        !nextPeriod &&
        snoozeOptionNeedsDay(defaultSnoozeOption)
      ) {
        showToast({ message: 'One moment — loading your settings' })
        return null
      }
      return (
        until ??
        nextPeriod ??
        computeSnoozeTime(defaultSnoozeOption, timezone, morningTime, dayStart, timeSlots)
      )
    },
    [timezone, defaultSnoozeOption, bulkSnoozeDefault, timeSlots, morningTime, dayStart, dayKnown],
  )
}

/**
 * Returns the two presses of the Defer button (`SnoozeOverdueTrigger`):
 *
 * - `snoozeOverdue(until?)` — no selection: every overdue task in
 *   `displayTasks`. The server handles priority filtering (see the block
 *   comment above). Never asks: every target it moves has already passed.
 * - `snoozeSelected(until?)` — a selection (Trent, 2026-10-26: "the bulk
 *   snooze fab would have just applied to the selected items"). Every
 *   selected task with a target moves to the defer time, EARLIER OR LATER
 *   (Trent, 2026-12-09, replacing 10-26's "defer only ever moves a target
 *   later" and its silent "already later" hold-back); one with no target is
 *   left alone, and one already there is not sent. When an upcoming target
 *   (after now) would move, the confirmation asks first (`askToMove`, RULE
 *   SEL-MOVE-ASK, `planSelectionMove` in `src/lib/defer-selection.ts`). The
 *   toast adds what the press did beyond the server's line ("Deferred 2 tasks
 *   · 1 moved earlier · 1 has no target"). With nothing to move, no request
 *   is sent and the toast says why. A selection is deliberate, so the ids
 *   sent ride in `include_task_ids` too and High and Urgent move like the
 *   rest; the deadline cap still applies. It is still a DEFER (`source:
 *   'sweep'`): the same button and the same "not now" gesture, so with the
 *   task queue on a selected task lands and is marked exactly as Defer all
 *   would have done — see docs/TASK-MODEL.md § Picks and defers.
 *   `onSelectedDone` (the dashboard clears the selection) runs as the request
 *   leaves (2026-12-01) and `onSelectedRestore` puts it back if it fails; a
 *   press with nothing to move, or a Cancel, leaves the selection in place.
 *
 * BOTH DRAW THEIR MOVE AT ONCE (2026-12-01, Trent: "After pressing Defer, it
 * took a strangely long time before anything happened"): the rows sure to
 * move are drawn moved as the request leaves, through the dashboard's
 * pending overlay; the answer's `moved_ids` settles them and draws the rest;
 * a failure puts them back. Measured before, with a 1.5 s POST and 0.6 s
 * GETs: nothing on screen for 2 s, the row at 3.2 s. See `sendDefer`.
 *
 * Both resolve the destination the same way (`resolveDeferTime`) — the
 * optional `until` from the long-press menu, else the next period or the
 * default option per the bulk-snooze setting — into ONE absolute time, so a
 * press is one request and one undo entry, and the selection's plan reads the
 * very time the request carries.
 */
export function useSnoozeOverdue(options: UseSnoozeOverdueOptions) {
  const {
    displayTasks,
    selectedTasks,
    onSelectedDone,
    onSelectedRestore,
    fetchTasks,
    setTasks,
    pending,
    handleUndo,
    onUndoCountBump,
    timezone,
    defaultSnoozeOption,
    bulkSnoozeDefault,
    timeSlots,
    morningTime,
    askToMove,
  } = options
  const dayStart = useDayStart()
  const queueOn = useTaskQueue().enabled
  const rows = usePendingDraw(setTasks, pending)

  const resolveDeferTime = useResolveDeferTime({
    timezone,
    defaultSnoozeOption,
    bulkSnoozeDefault,
    timeSlots,
    morningTime,
  })

  /**
   * One defer request for `ids`; resolves true when it went through.
   * `selected`: the ids ride in `include_task_ids` too. `suffix`: appended to
   * the toast's line (what the selection's press did beyond it). `sure`: the
   * rows known to move and where they land, drawn moved as the request
   * leaves; the server's `moved_ids` then settles them and draws the rest,
   * and a failure puts them all back. The toast still waits for the answer:
   * it says what was held back.
   */
  const sendDefer = useCallback(
    async (
      ids: number[],
      snoozeUntil: string,
      {
        selected,
        suffix = '',
        sure,
      }: { selected: boolean; suffix?: string; sure: Map<number, string> },
    ): Promise<boolean> => {
      const now = new Date()
      const held = new Map<number, number>()
      rows.draw(sure, held)
      try {
        const res = await fetch('/api/tasks/bulk/snooze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ids,
            until: snoozeUntil,
            // A selection is deliberate: every selected task sent moves, High
            // and Urgent included — the multi-select edit's rule (`planQuickPanelSave`).
            ...(selected ? { include_task_ids: ids } : {}),
            // Defer is a DEFER (task queue, docs/TASK-MODEL.md § Picks and
            // defers): with the server switch on, one landing at or after the
            // next rollover is marked for the Tasks queue. This button is the
            // only web caller that sends it — every other bulk/snooze is a pick.
            source: 'sweep',
          }),
        })
        if (!res.ok) throw new Error('Defer failed')
        const responseData = await res.json()
        const moved = new Set<number>(responseData.data?.moved_ids ?? [])
        // What the server moved that wasn't drawn yet (the High tier) is drawn
        // now; a drawn row it held back goes back with the refetch.
        rows.draw(
          new Map(
            displayTasks
              .filter((t) => moved.has(t.id) && !held.has(t.id))
              .map((t) => [t.id, deferLanding(t, snoozeUntil, now)]),
          ),
          held,
        )
        rows.settle(held, moved)
        const tasksAffected = responseData.data?.tasks_affected ?? 0
        if (tasksAffected > 0) onUndoCountBump?.()
        fetchTasks()

        showToast({
          message: sweepToastMessage(responseData.data ?? {}) + suffix,
          type: 'success',
          action: tasksAffected > 0 ? { label: 'Undo', onClick: handleUndo } : undefined,
        })
        return true
      } catch {
        rows.drop(held)
        if (held.size > 0) fetchTasks()
        showToast({ message: 'Defer failed', type: 'error' })
        return false
      }
    },
    [displayTasks, rows, fetchTasks, handleUndo, onUndoCountBump],
  )

  const snoozeOverdue = useCallback(
    async (until?: string) => {
      // THE overdue predicate (`isOverdue`), the one the trigger's badge
      // counts `displayTasks` with — so a press sweeps exactly the number on
      // the button. A quota is never late, so it is never swept.
      const overdueTasks = displayTasks.filter((t) => isOverdue(t, new Date()))
      if (overdueTasks.length === 0) {
        showToast({ message: `Nothing ${OVERDUE_LOWER}` })
        return
      }
      const snoozeUntil = resolveDeferTime(until)
      if (snoozeUntil === null) return
      const now = new Date()
      await sendDefer(
        overdueTasks.map((t) => t.id),
        snoozeUntil,
        {
          selected: false,
          sure: new Map(
            sureSweepMovers(overdueTasks, now).map((t) => [
              t.id,
              deferLanding(t, snoozeUntil, now),
            ]),
          ),
        },
      )
    },
    [displayTasks, resolveDeferTime, sendDefer],
  )

  const snoozeSelected = useCallback(
    async (until?: string) => {
      // Task rows only: the dashboard resolves the selection against
      // `visibleTasks`, so a reminder or a quota never reaches this.
      const open = selectedTasks.filter((t) => !t.done)
      if (open.length === 0) return
      const snoozeUntil = resolveDeferTime(until)
      if (snoozeUntil === null) return
      const now = new Date()
      const plan = planSelectionMove(open, 'defer', snoozeUntil, now, {
        queueRollover: queueOn ? nextRollover(now, timezone, dayStart).toISOString() : null,
      })
      if (selectionMoves(plan, 'all').length === 0) {
        showToast({ message: nothingToMoveMessage(plan) })
        return
      }
      askToMove(plan, (scope) => {
        // The selection clears as the request leaves, with its rows drawn
        // moved; a failure puts it back (2026-12-01).
        const selectedIds = selectedTasks.map((t) => t.id)
        onSelectedDone?.()
        void sendDefer(selectionMoveIds(plan, scope), snoozeUntil, {
          selected: true,
          suffix: selectionMoveSuffix(plan, scope),
          sure: selectionLandings(plan, scope),
        }).then((sent) => {
          if (!sent) onSelectedRestore?.(selectedIds)
        })
      })
    },
    [
      selectedTasks,
      resolveDeferTime,
      sendDefer,
      onSelectedDone,
      onSelectedRestore,
      askToMove,
      queueOn,
      timezone,
      dayStart,
    ],
  )

  return { snoozeOverdue, snoozeSelected }
}

type UseTargetSelectedOptions = Pick<
  UseSnoozeOverdueOptions,
  | 'selectedTasks'
  | 'onSelectedDone'
  | 'onSelectedRestore'
  | 'fetchTasks'
  | 'setTasks'
  | 'pending'
  | 'handleUndo'
  | 'onUndoCountBump'
  | 'askToMove'
>

/** The `bulk/snooze` answer fields a Target pick's toast reads. */
interface PickResponse {
  tasks_affected?: number
  tasks_skipped?: number
  capped_deadline?: number
  moved_ids?: number[]
}

/**
 * THE SELECTION BAR'S TARGET IS A PICK (Trent, 2026-12-09): every selected
 * task gets exactly the chosen time, earlier or later — the documented
 * multi-select pick, `bulk/snooze` with `ids` and `include_task_ids` and NO
 * `source` (RULE TQ-PICK-DEFER, `deferContext` in `src/core/tasks/bulk.ts`):
 * one undo entry, any priority, any day, a task in a shared project too,
 * stopped at a deadline still ahead (`capped_deadline`), an undated task
 * given its first target. It used to ride the Defer button's path, whose
 * "only later" hold-back answered a pick to an earlier time with "Nothing to
 * defer: 2 already later".
 *
 * Not `target-today` (the task queue's `targetMany`): that one also stamps
 * the queue's considered (`last_considered_at`, `consider_count`,
 * `segment_targeted_at`) — the queue's own semantics, which on the dashboard
 * ended New early and filled the Just now card.
 *
 * When an upcoming target would move on a selection of several, the
 * confirmation asks first (RULE SEL-MOVE-ASK). Only the moves are sent (a
 * no-op is not), the rows are drawn moved and the selection clears as the
 * request leaves; a failure puts both back. The toast: "Targeted 2 tasks · 1
 * moved earlier", with the server's cap count, and Undo.
 */
export function useTargetSelected(options: UseTargetSelectedOptions) {
  const {
    selectedTasks,
    onSelectedDone,
    onSelectedRestore,
    fetchTasks,
    setTasks,
    pending,
    handleUndo,
    onUndoCountBump,
    askToMove,
  } = options
  const rows = usePendingDraw(setTasks, pending)

  const send = useCallback(
    async (plan: SelectionMovePlan, scope: SelectionMoveScope) => {
      const ids = selectionMoveIds(plan, scope)
      if (ids.length === 0) return
      const selectedIds = selectedTasks.map((t) => t.id)
      onSelectedDone?.()
      const held = new Map<number, number>()
      rows.draw(selectionLandings(plan, scope), held)
      try {
        const res = await fetch('/api/tasks/bulk/snooze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // No `source`: a pick, never a defer (never marked for the queue).
          body: JSON.stringify({ ids, until: plan.at, include_task_ids: ids }),
        })
        const json = (await res.json().catch(() => null)) as {
          data?: PickResponse
          error?: string
        } | null
        if (!res.ok) throw new Error(json?.error || 'Could not set the targets')
        const data = json?.data ?? {}
        rows.settle(held, new Set(data.moved_ids ?? ids))
        const affected = data.tasks_affected ?? ids.length
        if (affected > 0) onUndoCountBump?.()
        fetchTasks()
        const skipped = data.tasks_skipped ?? 0
        showToast({
          message:
            `Targeted ${affected} ${taskWord(affected)}` +
            selectionMoveSuffix(plan, scope, data.capped_deadline ?? 0) +
            (skipped > 0 ? ` · ${skipped} skipped` : ''),
          type: 'success',
          action: affected > 0 ? { label: 'Undo', onClick: handleUndo } : undefined,
        })
      } catch (err) {
        rows.drop(held)
        fetchTasks()
        showSaveError(err)
        onSelectedRestore?.(selectedIds)
      }
    },
    [
      selectedTasks,
      onSelectedDone,
      onSelectedRestore,
      rows,
      fetchTasks,
      handleUndo,
      onUndoCountBump,
    ],
  )

  return useCallback(
    (at: string) => {
      // `bulk/snooze` refuses a done task (the whole request), so a done row
      // in the selection is left out here.
      const open = selectedTasks.filter((t) => !t.done)
      if (open.length === 0) return
      const plan = planSelectionMove(open, 'target', at, new Date())
      if (selectionMoves(plan, 'all').length === 0) {
        showToast({ message: nothingToMoveMessage(plan) })
        return
      }
      askToMove(plan, (scope) => void send(plan, scope))
    },
    [selectedTasks, askToMove, send],
  )
}

/** The bulk snooze response fields the toast reads. */
interface SweepResponse {
  summary?: string
  tasks_affected?: number
  skipped_urgent?: number
  skipped_high?: number
  snoozed_high?: number
  skipped_deadline?: number
  capped_deadline?: number
}

/**
 * The sweep toast's line: the server's standard `summary` (the task queue's
 * wording and names) when it sends one, else built here from the counts — an
 * older server's response.
 *
 * `skipped_urgent` is the TOTAL skipped on priority — its name is frozen by
 * the iOS client that reads it — and `skipped_high` is the High subset, so
 * Urgent alone is the difference. Falling back to the total when
 * `skipped_high` is absent keeps an older server's response readable: it
 * reports everything as Urgent, which is what that server meant by it.
 */
function sweepToastMessage(data: SweepResponse): string {
  if (data.summary) return data.summary
  const skippedByPriority = data.skipped_urgent ?? 0
  const skippedHigh = data.skipped_high ?? 0
  return bulkSnoozeMessage({
    affected: data.tasks_affected ?? 0,
    highAffected: data.snoozed_high ?? 0,
    high: skippedHigh,
    urgent: skippedByPriority - skippedHigh,
    deadline: data.skipped_deadline ?? 0,
    capped: data.capped_deadline ?? 0,
  })
}
