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
 *   chosen time, earlier or later (`/api/task-segments/target-today`, the
 *   queue's `targetMany`). An undated task gets its first target.
 * - DEFER WITH A SELECTION moves each dated task to the defer time, in
 *   either direction; one with no target is left alone.
 * - Either one ASKS FIRST when it would move a target that hasn't come yet
 *   (after now): `planSelectionMove` below decides, `SelectionMoveConfirm`
 *   shows it. Targets already past move without asking, so a plain Defer-all
 *   sweep (no selection) never asks.
 * - A single task's move (the Quick panel, a row's own target) never asks.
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
import { openTaskDaysBetween } from '@/lib/opentask-day'
import { DateTime } from 'luxon'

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
 *   a sweep never asks; a single task's move never asks.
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
  plan.ask = plan.upcoming.length > 0
  return plan
}

/** The tasks a scope moves (what "Move N" counts). */
export function selectionMoves(plan: SelectionMovePlan, scope: SelectionMoveScope) {
  return scope === 'past' ? plan.past : [...plan.upcoming, ...plan.past, ...plan.firsts]
}

/**
 * The ids a scope sends, in selection order. `all`: every move, and — a
 * Target — the no-ops too (a pick stamps them considered, so a queue row
 * finishes on the press, as `targetMany` always did). `past`: the past moves
 * only.
 */
export function selectionMoveIds(plan: SelectionMovePlan, scope: SelectionMoveScope): number[] {
  const sent = new Set(selectionMoves(plan, scope).map((m) => m.task.id))
  if (scope === 'all' && plan.action === 'target') {
    for (const t of plan.noops) sent.add(t.id)
  }
  return plan.tasks.filter((t) => sent.has(t.id)).map((t) => t.id)
}

/** Each moving task's landing, for drawing the rows moved at once. */
export function selectionLandings(
  plan: SelectionMovePlan,
  scope: SelectionMoveScope,
): Map<number, string> {
  return new Map(selectionMoves(plan, scope).map((m) => [m.task.id, m.to]))
}

const its = (n: number) => (n === 1 ? 'its' : 'their')
const has = (n: number) => (n === 1 ? 'has' : 'have')

/**
 * What the toast appends to its line: "Targeted 2 tasks · 1 moved earlier".
 * - `moved earlier`: an upcoming target the press pulled in.
 * - `stopped at its deadline` — Target only: the server's bulk edit caps it
 *   without saying so; Defer's own summary line already does.
 * - `upcoming left as is`: Move past only.
 * - `has no target`: an undated task left alone (Defer; Target's past only).
 * - `already there`: Defer's no-ops, not sent.
 */
export function selectionMoveSuffix(plan: SelectionMovePlan, scope: SelectionMoveScope): string {
  const moves = selectionMoves(plan, scope)
  const parts: string[] = []
  const earlier = moves.filter((m) => m.direction === 'earlier').length
  if (earlier > 0) parts.push(`${earlier} moved earlier`)
  const capped = moves.filter((m) => m.capped).length
  if (plan.action === 'target' && capped > 0) {
    parts.push(`${capped} stopped at ${its(capped)} deadline`)
  }
  if (scope === 'past' && plan.upcoming.length > 0) {
    parts.push(`${plan.upcoming.length} upcoming left as is`)
  }
  const undated =
    plan.action === 'defer' ? plan.undated.length : scope === 'past' ? plan.firsts.length : 0
  if (undated > 0) parts.push(`${undated} ${has(undated)} no target`)
  if (plan.action === 'defer' && plan.noops.length > 0) {
    parts.push(`${plan.noops.length} already there`)
  }
  return parts.map((p) => ` · ${p}`).join('')
}

/** A Defer with nothing to move (no request is sent): "Nothing to defer: 1 has no target". */
export function nothingToDeferMessage(plan: SelectionMovePlan): string {
  const parts: string[] = []
  if (plan.undated.length > 0) {
    parts.push(`${plan.undated.length} ${has(plan.undated.length)} no target`)
  }
  if (plan.noops.length > 0) parts.push(`${plan.noops.length} already there`)
  return parts.length > 0 ? `Nothing to defer: ${parts.join(', ')}` : 'Nothing to defer'
}

/**
 * A time in the confirmation: "9:00 AM" today, "tomorrow 9:00 AM", else
 * "Thu, Dec 10 9:00 AM" — OpenTask days (`dayStart`).
 */
export function moveTimeLabel(iso: string, timezone: string, dayStart: string, now: Date): string {
  const when = DateTime.fromISO(iso, { zone: 'utc' }).setZone(timezone)
  const time = when.toFormat('h:mm a')
  const gap = openTaskDaysBetween(now, new Date(iso), timezone, dayStart)
  if (gap === 0) return time
  if (gap === 1) return `tomorrow ${time}`
  if (gap === -1) return `yesterday ${time}`
  return `${when.toFormat('ccc, LLL d')} ${time}`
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
