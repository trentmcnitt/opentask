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
import {
  applyPromptMoves,
  groupWaiting,
  promptWaiting,
  type CountableGroup,
  type PromptGroup,
} from '@/lib/quota-prompts'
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
 * Where a Next period press goes (RULE RM-MOVE-NEXT): `to`, and `opened` when
 * that period has already opened (an unfinished one, or the day's last): the
 * button then names it ("Next period · Bedtime", `nextPeriodWord`). Plain
 * "Next period" is always the next one to open.
 */
export interface NextPeriodMove {
  to: TimeSlot
  opened: boolean
}

declare const unfinishedBrand: unique symbol
/** The ids of the periods with something waiting. Only `unfinishedPeriods` makes one, so no caller can pass a stand-in. */
export type UnfinishedPeriods = ReadonlySet<number> & { readonly [unfinishedBrand]: true }

/**
 * The day's unfinished periods (RULE RM-MOVE-NEXT): those with any
 * unconsidered reminder, High and Urgent included, or waiting quota prompt
 * (`groupWaiting`, what every count reads). Pass the WHOLE day's groups, never
 * a page or a search's.
 */
export function unfinishedPeriods(
  groups: readonly (CountableGroup & { slot: TimeSlot | null })[],
): UnfinishedPeriods {
  const ids = groups.flatMap((g) => (g.slot && groupWaiting(g) > 0 ? [g.slot.id] : []))
  return new Set(ids) as ReadonlySet<number> as UnfinishedPeriods
}

/** Today's periods with a start, in opening order (instants, so a 01:00 after a 03:00 day start is last). */
function dayPeriods(slots: readonly TimeSlot[], date: string, timezone: string, dayStart: string) {
  return slots
    .map((slot) => ({ slot, at: opensAt(slot, date, timezone, dayStart) }))
    .filter((x): x is { slot: TimeSlot; at: Date } => x.at !== null)
    .sort((a, b) => a.at.getTime() - b.at.getTime())
}

/**
 * RULE RM-MOVE-NEXT: "Next period" is the first UNFINISHED period after the
 *   latest of the items' own: (1) the earliest already open with anything still
 *   waiting (`unfinishedPeriods`); else (2) the next still to open; else (3)
 *   the day's last period, once it has opened, never past it. One already open
 *   is named on the button ("Next period · Midday").
 * Why: skipping an open, unfinished period sent items further than "next".
 * Ruling: Trent 2026-12-27: "it goes to the next unfinished period, not to the
 *   next period that has not happened yet… If the second period was completed
 *   and we're in the third period, then pressing Next Period on the items in
 *   the first period would go to the third, the currently active one that's
 *   unfinished". Trent 2026-12-10: "You can't move things past the last
 *   period. Only up to the last period." Trent 2026-12-04: "If I just tap that
 *   clock with the arrow, it should go to the next period. If I press and hold
 *   it, that would let me choose which period it belongs in."
 *
 * When every open period after the items' is finished, his words leave open
 * whether they go to the current period or the next to open. (2) picks the
 * next to open: Next period keeps meaning later, and the items come with that
 * period's notification. Items already in the opened last period stay put, and
 * with all of them there the tap does nothing (`lastPeriodReached`); with
 * nowhere to go before it opens, the tap opens the "Today" menu, as a hold or
 * right-click always does.
 *
 * Null with nothing selected, one in Anytime (or a period with no start), none
 * later before the last period opens, or every one already in the opened last
 * period. The moved items never count as waiting: they sit at or before the
 * latest own period, and only later ones are looked at. Where: the reminders
 * select bar (/reminders and the dashboard's Reminders card) and RULE
 * RM-MOVE-SWEEP; the native "→" rows and the push button are the same rule
 * (`NagChecklist.firstPeriod`). Items already in the last period are left out
 * of the request by `useMoveForToday` (the server refuses the whole move for
 * one already in its target).
 */
export function nextPeriodMove(
  currents: readonly (TimeSlot | null)[],
  slots: readonly TimeSlot[],
  unfinished: UnfinishedPeriods,
  now: Date,
  timezone: string,
  dayStart: string,
): NextPeriodMove | null {
  if (currents.length === 0) return null
  const date = openTaskDayOf(now, timezone, dayStart)
  let own = -Infinity
  for (const current of currents) {
    const at = current ? opensAt(current, date, timezone, dayStart) : null
    // Anytime (or a period with no start) has no period to move from.
    if (!at) return null
    own = Math.max(own, at.getTime())
  }
  const day = dayPeriods(slots, date, timezone, dayStart)
  const later = day.filter((x) => x.at.getTime() > own)
  const opened = later.filter((x) => x.at.getTime() <= now.getTime())
  // (1) The earliest opened one with something waiting.
  // THE FLIP POINT: to prefer the current period over the next to open when
  // every opened one is finished, add `?? opened.at(-1)` here (and in
  // `NagChecklist.firstPeriod`).
  const open = opened.find((x) => unfinished.has(x.slot.id))
  if (open) return { to: open.slot, opened: true }
  // (2) The next one still to open.
  const next = later.find((x) => x.at.getTime() > now.getTime())
  if (next) return { to: next.slot, opened: false }
  // (3) Only up to the last period, once it has opened (Trent, 2026-12-10).
  const last = day.at(-1)
  if (!last || now.getTime() < last.at.getTime()) return null
  if (currents.every((current) => current?.id === last.slot.id)) return null
  return { to: last.slot, opened: true }
}

/**
 * The day's last period when it has opened and every one of `currents` is
 * already in it: nowhere further to go (RULE RM-MOVE-NEXT), so the select
 * bar's tap does nothing and its hint says why. Null otherwise.
 */
export function lastPeriodReached(
  currents: readonly (TimeSlot | null)[],
  slots: readonly TimeSlot[],
  now: Date,
  timezone: string,
  dayStart: string,
): TimeSlot | null {
  if (currents.length === 0) return null
  const last = lastOpenedPeriod(slots, now, timezone, dayStart)
  if (!last) return null
  return currents.every((current) => current?.id === last.id) ? last : null
}

/**
 * The day's last period — the one that opens latest in the OpenTask day, by
 * instant (a 01:00 after a 03:00 day start is last) — once it has opened;
 * null before then or with no timed period. `lastPeriodReached`'s test, and
 * the named pushes' (RULE NAMED-PUSH-LAST, src/core/notifications/apns.ts).
 */
export function lastOpenedPeriod(
  slots: readonly TimeSlot[],
  now: Date,
  timezone: string,
  dayStart: string,
): TimeSlot | null {
  const date = openTaskDayOf(now, timezone, dayStart)
  const last = dayPeriods(slots, date, timezone, dayStart).at(-1)
  if (!last || now.getTime() < last.at.getTime()) return null
  return last.slot
}

/** The verb's word: "Next period", or "Next period · Midday" when it goes into a period that has already opened. */
export function nextPeriodWord(move: NextPeriodMove | null): string {
  return move?.opened ? `Next period \u00b7 ${move.to.label}` : 'Next period'
}

/**
 * RULE RM-MOVE-SWEEP: A period's "Next period" sweep (the dashboard Reminders
 *   card's actions line, left of Consider all; each /reminders period header)
 *   moves every reminder and quota prompt waiting in that period to RULE
 *   RM-MOVE-NEXT's target, in one request and one Undo; a hold (right-click)
 *   opens the period menu for them all. Into a period that has already opened
 *   (the first unfinished one after it, or the day's last) it is named ("→
 *   Midday" on a phone's line, "Next period · Midday" where it fits); the last
 *   period's own sweep is not shown. Never past the last period.
 * Why: moving leftovers meant Select, each row, then a period; after the last
 *   period opened the card hid the sweep, leftovers and all (2026-12-10).
 * Ruling: Trent 2026-12-04 ("Any thoughts about moving all the items, maybe a
 *   button or something?"), mockup approved that day. Trent 2026-12-10: "You
 *   can't move things past the last period. Only up to the last period." Trent
 *   2026-12-27: "The first period items should go to the second period because
 *   the second period is not done yet."
 */
export function periodSweep<T, P extends { considered: boolean; done: boolean }>(
  group: { slot: TimeSlot | null; reminders: readonly T[]; prompts?: readonly P[] },
  slots: readonly TimeSlot[],
  unfinished: UnfinishedPeriods,
  now: Date,
  timezone: string,
  dayStart: string,
): { to: TimeSlot; opened: boolean; reminders: T[]; prompts: P[] } | null {
  const prompts = (group.prompts ?? []).filter(promptWaiting)
  if (group.reminders.length + prompts.length === 0) return null
  const move = nextPeriodMove([group.slot], slots, unfinished, now, timezone, dayStart)
  return move ? { ...move, reminders: [...group.reminders], prompts } : null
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
