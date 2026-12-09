/**
 * MOVING A SELECTION'S TARGETS (Trent, 2026-12-09) — Target and Defer with
 * tasks selected, on every surface: the dashboard's selection bar (Target)
 * and its Defer button with a selection (`useSnoozeOverdue`,
 * `useTargetSelected`), and the task queue's selection bar (Target,
 * `QueueSelect`).
 *
 * This replaces DEFER ONLY EVER MOVES A TARGET LATER (2026-10-26). Under it, a
 * selected task already due later than the defer time was held back and
 * counted ("1 already later"), and the dashboard bar's Target went through
 * the same Defer — so two tasks due later the same morning, targeted to an
 * earlier time, came back "Nothing to defer: 2 already later". Trent,
 * 2026-12-09: "if we're going to be moving targets that haven't happened yet,
 * it should ask for confirmation… The toast can't stop you. The toast is good
 * for undoing… but I think we need a confirmation of some kind."
 *
 * Now:
 * - TARGET ON A SELECTION IS A PICK: every selected task gets exactly the
 *   chosen time, earlier or later — on the dashboard `bulk/snooze` with
 *   `include_task_ids` and no `source` (RULE TQ-PICK-DEFER's multi-select
 *   pick), on the task queue its `targetMany` (`target-today`, which also
 *   stamps the queue's considered). An undated task gets its first target.
 *   The same confirmation guards the multi-select Details editor's date.
 * - DEFER WITH A SELECTION moves each dated task to the defer time, in
 *   either direction; one with no target is left alone.
 * - Either one ASKS FIRST when it would move a target that hasn't come yet
 *   (after now): `planSelectionMove` below decides, `SelectionMoveConfirm`
 *   shows it. Targets already past move without asking, so a plain Defer-all
 *   sweep (no selection) never asks.
 * - A single task's move (the Quick panel, a row's own target, a one-task
 *   selection) never asks.
 *
 * The comparison is against where each task LANDS: the chosen time, stopped
 * at a deadline still ahead (§8.2, `deferLanding`), and — a defer with the
 * task queue on — parked at the next rollover for a below-High, deadline-free
 * task landing at or after it (`planLanding` in `src/core/tasks/bulk.ts`). A
 * below-High repeat that a defer stops at its next occurrence (B2) is not
 * mirrored: the confirmation shows the defer time, the server's toast says
 * where it stopped.
 */

import type { Task } from '@/types'
import { isTracked } from '@/lib/track'
import { isPastDeadline } from '@/lib/task-segments'
import { HIGH_PRIORITY_THRESHOLD } from '@/lib/priority'

export type SelectionMoveAction = 'target' | 'defer'

/**
 * What the confirmation's buttons send: `all` (Move N) or `past` (Move N past
 * only — the upcoming targets left as they are).
 */
export type SelectionMoveScope = 'all' | 'past'

export interface SelectionMove {
  task: Task
  /** Its target now; null for an undated task getting its first. */
  from: string | null
  /** Where it lands. */
  to: string
  /** Against its target now; `first` for an undated task. */
  direction: 'earlier' | 'later' | 'first'
  /** Stopped at its deadline, still ahead (§8.2). */
  capped: boolean
  /** A defer with the task queue on parks it at the rollover, in the Tasks queue. */
  queued: boolean
}

export interface SelectionMovePlan {
  action: SelectionMoveAction
  /** The one absolute time the press resolved. */
  at: string
  /** The selected tasks, in order. */
  tasks: Task[]
  /** Targets after now that would change: what the confirmation lists. */
  upcoming: SelectionMove[]
  /** Targets at or before now that would change: these never ask. */
  past: SelectionMove[]
  /** Target only: undated tasks, each getting a first target. */
  firsts: SelectionMove[]
  /** Already where it would land. Target still sends them (the pick's stamps); Defer does not. */
  noops: Task[]
  /** Defer only: no target, left alone. */
  undated: Task[]
  /** Whether to ask first: some upcoming target would move. */
  ask: boolean
}

export interface SelectionMoveOptions {
  /**
   * A defer with the task queue on: the next rollover (ISO), where a
   * below-High, deadline-free task landing at or after it is parked. Null or
   * omitted otherwise — a Target pick is never parked.
   */
  queueRollover?: string | null
}

/** Where one task lands, and why there. */
function landingOf(
  task: Task,
  plan: Pick<SelectionMovePlan, 'action' | 'at'>,
  now: Date,
  queueRollover: string | null,
): { to: string; capped: boolean; queued: boolean } {
  if (
    plan.action === 'defer' &&
    queueRollover !== null &&
    !task.deadline_at &&
    (task.priority ?? 0) < HIGH_PRIORITY_THRESHOLD &&
    Date.parse(plan.at) >= Date.parse(queueRollover)
  ) {
    return { to: queueRollover, capped: false, queued: true }
  }
  const to = deferLanding(task, plan.at, now)
  return { to, capped: to !== plan.at, queued: false }
}

/**
 * RULE SEL-MOVE-ASK: Target and Defer on a selection move each task to the chosen time, earlier or
 *   later (Target also gives an undated task its first target; Defer leaves it alone). When any
 *   selected target still ahead of now would change, the user confirms first: Move N, Move N past
 *   only (with past targets in the mix), or Cancel. Targets already past move without asking, so
 *   a sweep never asks; a single task's move, a one-task selection included, never asks. A no-op
 *   (already there) is never a move; only the task queue's pick sends it, to mark it considered.
 * Why: The toast can undo but cannot stop a move; an upcoming target moved by a bulk gesture is the
 *   move worth stopping. The old silent hold-back ("already later") refused a pick he meant.
 * Ruling: Trent, 2026-12-09 ("if we're going to be moving targets that haven't happened yet, it
 *   should ask for confirmation"), superseding DEFER ONLY EVER MOVES A TARGET LATER (2026-10-26).
 */
export function planSelectionMove(
  tasks: Task[],
  action: SelectionMoveAction,
  at: string,
  now: Date,
  options: SelectionMoveOptions = {},
): SelectionMovePlan {
  const plan: SelectionMovePlan = {
    action,
    at,
    tasks,
    upcoming: [],
    past: [],
    firsts: [],
    noops: [],
    undated: [],
    ask: false,
  }
  const queueRollover = options.queueRollover ?? null
  for (const task of tasks) {
    const { to, capped, queued } = landingOf(task, plan, now, queueRollover)
    if (!task.due_at) {
      if (action === 'defer') plan.undated.push(task)
      else plan.firsts.push({ task, from: null, to, direction: 'first', capped, queued })
      continue
    }
    const from = Date.parse(task.due_at)
    const landing = Date.parse(to)
    if (landing === from) {
      plan.noops.push(task)
      continue
    }
    const move: SelectionMove = {
      task,
      from: task.due_at,
      to,
      direction: landing < from ? 'earlier' : 'later',
      capped,
      queued,
    }
    if (from > now.getTime()) plan.upcoming.push(move)
    else plan.past.push(move)
  }
  // A one-task selection never asks: it is a single task's move, said
  // exactly (the multi-select editor's rule too, `SelectionActionSheet`).
  plan.ask = tasks.length > 1 && plan.upcoming.length > 0
  return plan
}

/** The tasks a scope moves (what "Move N" counts, and what is sent). */
export function selectionMoves(plan: SelectionMovePlan, scope: SelectionMoveScope) {
  return scope === 'past' ? plan.past : [...plan.upcoming, ...plan.past, ...plan.firsts]
}

/**
 * The ids a scope sends, in selection order: its moves, never counted with a
 * no-op (already where it would land), so "Move N" and the toast's "Targeted
 * N" agree. `past`: the past moves only.
 *
 * `withNoops` — the TASK QUEUE's Target only (`targetMany`, `target-today`):
 * its pick also marks each task considered, so a row already at the time
 * still finishes on the press. With `all` the no-ops ride along (sent, not
 * counted as moves); Move N past only leaves them as they are. The dashboard
 * (`bulk/snooze`) marks nothing, so it never sends one.
 */
export function selectionMoveIds(
  plan: SelectionMovePlan,
  scope: SelectionMoveScope,
  { withNoops = false }: { withNoops?: boolean } = {},
): number[] {
  const sent = new Set(selectionMoves(plan, scope).map((m) => m.task.id))
  if (withNoops && scope === 'all') for (const t of plan.noops) sent.add(t.id)
  return plan.tasks.filter((t) => sent.has(t.id)).map((t) => t.id)
}

/**
 * Whether a request waiting on the confirmation has gone stale: some task it
 * would send is no longer a row the user can see picked (`onCard`, the picked
 * ids drawn on the card now; null with select mode off). A sync refresh can
 * take a picked row off the card while the dialog is open; the request is then
 * dropped, so a Move can never send a task the user no longer sees.
 */
export function staleMoveRequest(
  plan: Pick<SelectionMovePlan, 'tasks'>,
  onCard: ReadonlySet<number> | null,
): boolean {
  return !onCard || plan.tasks.some((t) => !onCard.has(t.id))
}

/** Each moving task's landing, for drawing the rows moved at once. */
export function selectionLandings(
  plan: SelectionMovePlan,
  scope: SelectionMoveScope,
): Map<number, string> {
  return new Map(selectionMoves(plan, scope).map((m) => [m.task.id, m.to]))
}

/**
 * How many of a scope's moves stop at their deadline, as planned — for a
 * caller whose server does not count them (`target-today`); `bulk/snooze`
 * answers `capped_deadline` itself.
 */
export function plannedCaps(plan: SelectionMovePlan, scope: SelectionMoveScope): number {
  return selectionMoves(plan, scope).filter((m) => m.capped).length
}

const its = (n: number) => (n === 1 ? 'its' : 'their')
const has = (n: number) => (n === 1 ? 'has' : 'have')

/**
 * What the toast appends to its line: "Targeted 2 tasks · 1 moved earlier".
 * - `moved earlier`: an upcoming target the press pulled in.
 * - `stopped at its deadline`: `capped`, the caller's count — the server's
 *   (`capped_deadline`) where it gives one; 0 where its own line says it
 *   already (Defer's summary).
 * - `upcoming left as is`: Move past only.
 * - `has no target`: an undated task left alone (Defer; Target's past only).
 * - `already there`: the no-ops, not sent — or ", marked" where the queue
 *   sent them to be marked considered (`noopsMarked`).
 */
export function selectionMoveSuffix(
  plan: SelectionMovePlan,
  scope: SelectionMoveScope,
  capped = 0,
  /** The no-ops were sent and marked considered (the queue, `withNoops`). */
  noopsMarked = false,
): string {
  const moves = selectionMoves(plan, scope)
  const parts: string[] = []
  const earlier = moves.filter((m) => m.direction === 'earlier').length
  if (earlier > 0) parts.push(`${earlier} moved earlier`)
  if (capped > 0) parts.push(`${capped} stopped at ${its(capped)} deadline`)
  if (scope === 'past' && plan.upcoming.length > 0) {
    parts.push(`${plan.upcoming.length} upcoming left as is`)
  }
  const undated =
    plan.action === 'defer' ? plan.undated.length : scope === 'past' ? plan.firsts.length : 0
  if (undated > 0) parts.push(`${undated} ${has(undated)} no target`)
  if (plan.noops.length > 0) {
    const marked = noopsMarked && scope === 'all' ? ', marked' : ''
    parts.push(`${plan.noops.length} already there${marked}`)
  }
  return parts.map((p) => ` · ${p}`).join('')
}

/**
 * A press with nothing to move (no request is sent): "Nothing to defer: 1 has
 * no target", "Nothing to target: 2 already there".
 */
export function nothingToMoveMessage(plan: SelectionMovePlan): string {
  const parts: string[] = []
  if (plan.undated.length > 0) {
    parts.push(`${plan.undated.length} ${has(plan.undated.length)} no target`)
  }
  if (plan.noops.length > 0) parts.push(`${plan.noops.length} already there`)
  const head = plan.action === 'defer' ? 'Nothing to defer' : 'Nothing to target'
  return parts.length > 0 ? `${head}: ${parts.join(', ')}` : head
}

/**
 * THE DEFER BUTTON DRAWS ITS MOVE AT ONCE (2026-12-01, Trent: "After pressing
 * Defer, it took a strangely long time before anything happened"). The press
 * used to wait for `bulk/snooze` and then a full refetch before a row moved
 * or a selection cleared; now `useSnoozeOverdue` moves the rows it knows will
 * move as the request leaves, and the server's `moved_ids` settles the rest.
 *
 * Which rows move at once:
 * - a selection: every task sent (`include_task_ids` moves any priority);
 * - a sweep: the tasks below the High tier only. The High tier's movers
 *   depend on what else is left and, with the task queue on, on one High per
 *   press, so those wait for `moved_ids`.
 *   (restates RULE BULK-SWEEP-CEILING, home: src/core/tasks/bulk.ts)
 *   (restates RULE DL-PASSED-HIGH, home: src/core/tasks/bulk.ts)
 */
export function sureSweepMovers(overdue: Task[], now: Date): Task[] {
  return overdue.filter(
    (t) =>
      !t.is_reminder &&
      !isTracked(t) &&
      (isPastDeadline(t.deadline_at, now)
        ? Math.max(t.priority ?? 0, HIGH_PRIORITY_THRESHOLD)
        : (t.priority ?? 0)) < HIGH_PRIORITY_THRESHOLD,
  )
}

/**
 * Where a deferred row is drawn until the refetch lands: the defer time, or
 * its deadline when that is ahead and earlier (every move stops at the
 * deadline, §8.2). With the task queue on the server may park a task at the
 * rollover instead; the refetch draws that.
 */
export function deferLanding(task: Pick<Task, 'deadline_at'>, until: string, now: Date): string {
  const deadline = task.deadline_at ? Date.parse(task.deadline_at) : NaN
  if (!Number.isNaN(deadline) && deadline > now.getTime() && deadline < Date.parse(until)) {
    return task.deadline_at as string
  }
  return until
}
