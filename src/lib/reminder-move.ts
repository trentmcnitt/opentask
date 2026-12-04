/**
 * THE ONE-DAY MOVE, CLIENT SIDE (2026-11-21): which periods a reminder or a
 * quota prompt waiting today can be moved to, and how a move is drawn before
 * the server's next payload confirms it.
 *
 * The server's rule is RULE RM-MOVE-TARGET (`src/core/tasks/reminder-move.ts`):
 * any period of today other than the one the item is in now (a moved item's
 * "own" period is the one it was moved to), earlier or later, open or not
 * (Trent, 2026-11-27; later periods only until then); never from or to
 * Anytime. This file is
 * that rule, once, for every web surface that offers a move (the dashboard
 * bubble's chips, the /reminders select bar's menu), so the UI never offers a
 * period the server would refuse. `tests/behavioral/rm-move-later.test.ts`
 * holds the two to each other.
 *
 * Instants, never HH:MM minutes: a period that starts before the day start
 * (a 01:00 "Late night" with the 3:00 AM default) opens on the NEXT calendar
 * date, so it is the latest period of the day, not the earliest.
 */
import { openTaskDayOf, periodOpensAt } from '@/lib/opentask-day'
import { byPriorityRank } from '@/lib/priority'
import { applyPromptMoves, promptWaiting, type PromptGroup } from '@/lib/quota-prompts'
import { parseHHMM, type TimeSlot } from '@/lib/time-slot-assign'

/** When `slot` opens on the OpenTask day `date`; null for an unparseable start. */
function opensAt(slot: TimeSlot, date: string, timezone: string, dayStart: string): Date | null {
  if (parseHHMM(slot.start_time) === null) return null
  return periodOpensAt(date, slot.start_time, timezone, dayStart)
}

/**
 * The periods an item in `current` (the period it is in NOW; null = Anytime)
 * can be moved to for today: every period of `now`'s OpenTask day but its
 * own, earlier and later, open or not, in day order (RULE RM-MOVE-TARGET,
 * 2026-11-27). Anytime has none, and is never one.
 */
export function movePeriodsToday(
  current: TimeSlot | null,
  slots: readonly TimeSlot[],
  now: Date,
  timezone: string,
  dayStart: string,
): TimeSlot[] {
  if (!current) return []
  const date = openTaskDayOf(now, timezone, dayStart)
  if (!opensAt(current, date, timezone, dayStart)) return []
  return slots
    .filter((slot) => slot.id !== current.id)
    .map((slot) => ({ slot, at: opensAt(slot, date, timezone, dayStart) }))
    .filter((x): x is { slot: TimeSlot; at: Date } => x.at !== null)
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map((x) => x.slot)
}

/**
 * The periods EVERY one of a selection can move to (`movePeriodsToday` of
 * each, intersected): every period none of them is in now. One request
 * moves them all to one period, and the server refuses the whole request if
 * any one of them can't go there. Nothing selected, or one in Anytime: none.
 */
export function movePeriodsForAll(
  currents: readonly (TimeSlot | null)[],
  slots: readonly TimeSlot[],
  now: Date,
  timezone: string,
  dayStart: string,
): TimeSlot[] {
  if (currents.length === 0) return []
  let common = movePeriodsToday(currents[0], slots, now, timezone, dayStart)
  for (const current of currents.slice(1)) {
    if (common.length === 0) break
    const ids = new Set(
      movePeriodsToday(current, slots, now, timezone, dayStart).map((slot) => slot.id),
    )
    common = common.filter((slot) => ids.has(slot.id))
  }
  return common
}

/**
 * RULE RM-MOVE-NEXT: "Next period" is the first period of today that opens
 *   after now AND after the period each item is in now (the native push
 *   checklist's "→" row, `NagChecklist.moveTarget`). On the reminders select
 *   bar (/reminders and the dashboard's Reminders card) a TAP on Next period
 *   moves the selection there, in one request and one Undo (RULE
 *   RM-MOVE-COMMIT); a HOLD, or a right-click on a desktop, opens the menu of
 *   every period it can go to, titled "Today". With no such period left today
 *   the tap opens the menu.
 * Why: the verb opened the menu on every tap, and the next period is the
 *   usual pick.
 * Ruling: Trent 2026-12-04: "If I just tap that clock with the arrow, it
 *   should go to the next period. If I press and hold it, that would let me
 *   choose which period it belongs in."
 */
export function nextPeriodForAll(
  currents: readonly (TimeSlot | null)[],
  slots: readonly TimeSlot[],
  now: Date,
  timezone: string,
  dayStart: string,
): TimeSlot | null {
  const date = openTaskDayOf(now, timezone, dayStart)
  let floor = now.getTime()
  for (const current of currents) {
    const own = current ? opensAt(current, date, timezone, dayStart) : null
    if (own) floor = Math.max(floor, own.getTime())
  }
  for (const slot of movePeriodsForAll(currents, slots, now, timezone, dayStart)) {
    const at = opensAt(slot, date, timezone, dayStart)
    if (at && at.getTime() > floor) return slot
  }
  return null
}

/**
 * RULE RM-MOVE-SWEEP: A period's "Next period" sweep — on the dashboard's
 *   Reminders card's actions line, left of Consider all, and on each
 *   /reminders period header — moves every reminder and quota prompt waiting
 *   in that period to the next period (RULE RM-MOVE-NEXT's target), in one
 *   request and one Undo (RULE RM-MOVE-COMMIT); a hold (a right-click on a
 *   desktop) opens the period menu for them all. With no later period left
 *   today the sweep is not shown.
 * Why: after a period ended with leftovers, moving them meant Select, each
 *   row, then a period; the card stays on the current period, so the
 *   leftovers only came back once the current page was done.
 * Ruling: Trent 2026-12-04 ("Any thoughts about moving all the items, maybe a
 *   button or something?"), the mockup approved the same day.
 */
export function periodSweep<T, P extends { considered: boolean; done: boolean }>(
  group: { slot: TimeSlot | null; reminders: readonly T[]; prompts?: readonly P[] },
  slots: readonly TimeSlot[],
  now: Date,
  timezone: string,
  dayStart: string,
): { to: TimeSlot; reminders: T[]; prompts: P[] } | null {
  const prompts = (group.prompts ?? []).filter(promptWaiting)
  if (group.reminders.length + prompts.length === 0) return null
  const to = nextPeriodForAll([group.slot], slots, now, timezone, dayStart)
  return to ? { to, reminders: [...group.reminders], prompts } : null
}

/** The part of a reminder group a move touches (`ReminderGroup`'s). */
export interface MovableGroup<
  T extends { id: number; priority?: number | null },
> extends PromptGroup {
  reminders: T[]
  count: number
}

/**
 * Groups with each moved item drawn in its new period — reminders by id,
 * prompts by `prompt_key` (`moves`: item → slot id). Idempotent: an item
 * already in its target period, or not waiting in any group, is left alone,
 * so re-applying a move to a payload that already has it changes nothing. A
 * moved reminder takes its place by the server's own order (priority rank,
 * then id — `getRemindersBySlot`), so the next payload doesn't shuffle it.
 * `GET /api/reminders` sends a group for every period, so the target is
 * there; a move to a period missing from `groups` is skipped.
 */
export function applyDayMoves<
  T extends { id: number; priority?: number | null },
  G extends MovableGroup<T>,
>(groups: G[], moves: ReadonlyMap<number | string, number>): G[] {
  if (moves.size === 0) return groups
  const promptMoves = new Map<string, number>()
  let out = groups
  for (const [item, toSlotId] of moves) {
    if (typeof item === 'string') {
      promptMoves.set(item, toSlotId)
      continue
    }
    const toIndex = out.findIndex((g) => g.slot?.id === toSlotId)
    const fromIndex = out.findIndex(
      (g, i) => i !== toIndex && g.reminders.some((r) => r.id === item),
    )
    if (toIndex < 0 || fromIndex < 0) continue
    const moving = out[fromIndex].reminders.find((r) => r.id === item)!
    out = out.map((g, i) => {
      if (i === fromIndex) {
        const reminders = g.reminders.filter((r) => r.id !== item)
        return { ...g, reminders, count: reminders.length }
      }
      if (i === toIndex) {
        const reminders = [...g.reminders, moving].sort(
          (a, b) => byPriorityRank(a, b) || a.id - b.id,
        )
        return { ...g, reminders, count: reminders.length }
      }
      return g
    })
  }
  return promptMoves.size > 0 ? applyPromptMoves(out, promptMoves) : out
}

/**
 * The move's toast, in the server's words (`describeMove` in
 * `src/core/tasks/reminder-move.ts`, the undo entry's description): shown at
 * once, before the server answers, like a consider's.
 */
export function moveMessage(titles: readonly string[], label: string): string {
  const what = titles.length === 1 ? `“${titles[0]}”` : `${titles.length}`
  return `Moved ${what} to ${label} for today`
}
