/**
 * DOES A NAMED PUSH STILL STAND? (CORE-6 cleanup, 2026-12-07)
 *
 * The questions the task mutations ask about the named pushes, apart from
 * the senders that send them (reminder-nags.ts, prompt-nags.ts, run by the
 * minute tick). An edit, a count, a consider, a preference or a period change
 * asks before and after whether a named reminder or quota-prompt push stood,
 * and dismisses the banner it ended; the banner reconcile (stale.ts) and the
 * Consider button's day guard ask the same. Before, those callers imported
 * the sender modules for it, and with them the tick and its channels.
 *
 * Here: today's opened periods (`openedPeriods`, which the senders share);
 * a reminder's push (`namedPushStands`, `namedPushEndCheck`,
 * `touchesNamedPush`, `reminderWaitingOn`); a prompt's (`standingPromptKeys`,
 * `promptPushEndCheck*`, `dismissEndedPromptPushes`, `promptTaskId`, and the
 * `prompt-…` stamps they read); and the two move floors, side by side.
 * Moved verbatim from the two sender modules, which re-export what their
 * tests import.
 */

import { getDb } from '@/core/db'
import { promptDate, promptWaiting, type QuotaPrompt } from '@/lib/quota-prompts'
import { isTracked } from '@/lib/track'
import { parseHHMM, sortSlotsByStart, type TimeSlot } from '@/lib/time-slot-assign'
import {
  openTaskDayOf,
  openTaskDaySpan,
  periodOpensAt,
  type OpenTaskDaySpan,
} from '@/lib/opentask-day'
import { lastOpenedPeriod } from '@/lib/reminder-move'
import { listTimeSlots } from '@/core/time-slots'
import { getRemindersBySlot, getTodaysReminders } from '@/core/tasks/reminders'
import { getQuotaPromptsBySlot } from '@/core/tasks/quota-prompts'
import { dayBoundaryForUser } from '@/core/tasks/rollover-time'
import { dismissPromptNotifications } from '@/core/notifications/dismiss'
import { getsNamedPush, promptGetsNamedPush } from '@/core/notifications/reminder-nag-rule'

/**
 * RULE NAMED-PUSH-TIMING: A named push fires first when its period opens, then repeats at the
 *   slot_nag rung on clock marks. It stops once the item is considered, done or met, or the
 *   OpenTask day ends. "Its period" is the one it is in TODAY: a reminder moved for the day
 *   (RM-MOVE-PLACE) starts fresh at the new period's open, its earlier sends being before it;
 *   moved into one that had already opened, it is paced from the move (RM-MOVE-NAG).
 * Why: No extra state: the roster and the end of the OpenTask day stop it.
 * Ruling: Trent 2026-10-26 (src/core/notifications/reminder-nags.ts:1).
 */
/**
 * Today's OpenTask day for a user, and when each of its periods that has
 * opened opened. Shared with the named quota-prompt pushes (prompt-nags.ts).
 */
export function openedPeriods(
  userId: number,
  timezone: string,
  now: Date,
): {
  day: OpenTaskDaySpan
  slots: TimeSlot[]
  opened: Map<number, Date>
  /** The user's day start (HH:MM), which the day and every open were read with. */
  dayStart: string
} {
  const dayStart = dayBoundaryForUser(userId)
  const day = openTaskDaySpan(now, timezone, dayStart)
  const slots = sortSlotsByStart(listTimeSlots(userId))
  const opened = new Map<number, Date>()
  for (const slot of slots) {
    if (parseHHMM(slot.start_time) === null) continue
    const at = periodOpensAt(day.date, slot.start_time, timezone, dayStart)
    if (at.getTime() <= now.getTime()) opened.set(slot.id, at)
  }
  return { day, slots, opened, dayStart }
}

/**
 * The id of the day's LAST period once it has opened, else null: an item
 * waiting there has no period after it, so "→ Next period" has nowhere to go
 * (RULE NAMED-PUSH-LAST, apns.ts). The web's own test (`lastOpenedPeriod`,
 * behind `lastPeriodReached`, RULE RM-MOVE-NEXT): periods in opening order as
 * instants, so a 01:00 period after a 03:00 day start is the last. Worked out
 * once per user per tick; compare each item's period id to it.
 */
export function lastOpenedPeriodId(
  periods: Pick<ReturnType<typeof openedPeriods>, 'slots' | 'dayStart'>,
  now: Date,
  timezone: string,
): number | null {
  return lastOpenedPeriod(periods.slots, now, timezone, periods.dayStart)?.id ?? null
}

// --- A named reminder push ---

/** Task fields whose change can take a reminder out of its named push. */
const NAMED_PUSH_FIELDS = new Set([
  'priority',
  'is_reminder',
  'rrule',
  'anchor_time',
  'anchor_dow',
  'anchor_dom',
  'due_at',
  'occurrence_at',
  'recurrence_mode',
  'repeat_anchor',
  'repeat_until',
  'repeat_count',
])

/** Whether an edit touched a field that can take a reminder out of its named push. */
export function touchesNamedPush(fieldsChanged: readonly string[]): boolean {
  return fieldsChanged.some((f) => NAMED_PUSH_FIELDS.has(f))
}

/**
 * Whether a reminder's named push STANDS at `now`: it is waiting in its
 * owner's roster today, in a period that has opened, and `getsNamedPush`.
 * The task mutations (update.ts, bulk.ts) ask it before and after an edit
 * that `touchesNamedPush`: stood before and not after — priority below
 * Medium, converted to a task, moved to Anytime or to a period not
 * yet open, its schedule moved off today — means its delivered banner is
 * stale, and they dismiss it (review of #368). Reads the database.
 */
export function namedPushStands(userId: number, taskId: number, now: Date = new Date()): boolean {
  return namedPushStandsAt(userId, taskId, now)
}

/**
 * For an edit ABOUT to be applied to `task`: a check to run after it, true
 * when the edit ended the reminder's named push (it stood before, and no
 * longer does), so its delivered banner is stale. Reads the roster only for
 * a reminder and an edit that `touchesNamedPush`; anything else gets a check
 * that is always false.
 */
export function namedPushEndCheck(
  task: { id: number; user_id: number; is_reminder: boolean },
  fieldsChanged: readonly string[],
): () => boolean {
  if (!task.is_reminder || !touchesNamedPush(fieldsChanged)) return () => false
  if (!namedPushStandsAt(task.user_id, task.id, new Date())) return () => false
  return () => !namedPushStandsAt(task.user_id, task.id, new Date())
}

function namedPushStandsAt(userId: number, taskId: number, now: Date): boolean {
  const row = getDb().prepare('SELECT timezone FROM users WHERE id = ?').get(userId) as
    | { timezone: string }
    | undefined
  if (!row) return false
  const periods = openedPeriods(userId, row.timezone, now)
  if (periods.opened.size === 0) return false
  return getRemindersBySlot(userId, row.timezone, now).some(
    (group) =>
      group.slot !== null &&
      periods.opened.has(group.slot.id) &&
      group.reminders.some((t) => t.id === taskId && getsNamedPush(t)),
  )
}

/**
 * THE CONSIDERED BUTTON'S DAY GUARD (POST /api/notifications/actions with
 * `day`). A named reminder push carries the OpenTask date it was waiting on
 * (`reminder_day`), and the button sends it back. Considering is `markDone`,
 * which on a repeating reminder ADVANCES its occurrence — so a push from
 * another day, or for a reminder no longer waiting (considered elsewhere,
 * or no reminder at all), must change nothing. True only when `day` is the
 * user's current OpenTask day (`reminderDay`'s boundary) and the task is
 * waiting in that day's roster.
 */
export function reminderWaitingOn(
  userId: number,
  timezone: string,
  taskId: number,
  day: string,
  now: Date = new Date(),
): boolean {
  if (openTaskDayOf(now, timezone, dayBoundaryForUser(userId)) !== day) return false
  return getTodaysReminders(userId, timezone, now).some((t) => t.id === taskId)
}

// --- A named quota-prompt push ---

/** The `nag_sends` key prefix: `prompt-<prompt_key>`. */
export const PROMPT_NAG_KEY_PREFIX = 'prompt-'

/** Today's `prompt-…` stamps for a user, by prompt key. */
export function stampsFor(userId: number, date: string): Map<string, string> {
  const rows = getDb()
    .prepare(
      `SELECT key, last_sent_at FROM nag_sends
       WHERE user_id = ? AND key LIKE '${PROMPT_NAG_KEY_PREFIX}q:%' AND key LIKE '%:' || ?`,
    )
    .all(userId, date) as { key: string; last_sent_at: string }[]
  return new Map(rows.map((r) => [r.key.slice(PROMPT_NAG_KEY_PREFIX.length), r.last_sent_at]))
}

/**
 * A user's waiting prompts that are pushed by name, in opened real periods.
 *
 * One per quota per period: a daily quota's numbers are separate rows since
 * 2026-11-04, and two of them in one period (the last period's clamp, or a
 * move) would otherwise push the same name twice. The lowest number waiting
 * there speaks for them; its Did it ticks that row, and the next one's push
 * follows on its own schedule.
 */
export function standingNamedPrompts(
  userId: number,
  timezone: string,
  now: Date,
  opened: Map<number, Date>,
): QuotaPrompt[] {
  const out: QuotaPrompt[] = []
  for (const [slotId, prompts] of getQuotaPromptsBySlot(userId, timezone, now)) {
    // Anytime (no slot) never opens; a period still ahead has not opened.
    if (slotId === null || !opened.has(slotId)) continue
    const first = new Map<number, QuotaPrompt>()
    for (const p of prompts) {
      if (!promptWaiting(p) || !promptGetsNamedPush(p)) continue
      const seen = first.get(p.task_id)
      if (!seen || (p.number ?? 0) < (seen.number ?? 0)) first.set(p.task_id, p)
    }
    out.push(...first.values())
  }
  return out
}

/** Fields whose change can take a quota's prompt out of its named push. */
const PROMPT_PUSH_FIELDS = new Set([
  'priority',
  'is_tracked',
  'progress_target',
  'progress_current',
  'rrule',
  'quota_prompt_config',
  'quota_day_state',
  'done',
  'archived_at',
  'is_reminder',
])

/**
 * For a mutation ABOUT to be applied: a check to run after it, answering the
 * prompt keys whose named push it ended — a prompt pushed today (a `prompt-…`
 * stamp of today) that stood before (waiting, Medium+, in an opened period)
 * and no longer does — so their delivered banners are stale. `quotaIds`
 * limits it to those quotas; `'all'` is every quota of the user (a
 * user-level change: the prompt switch, the default period, a period
 * deleted or retimed, the day start). Reads nothing more than one stamp
 * query unless a prompt in scope was pushed today.
 */
export function promptPushEndCheck(
  userId: number,
  quotaIds: readonly number[] | 'all',
): () => string[] {
  const none = () => []
  if (quotaIds !== 'all' && quotaIds.length === 0) return none
  const user = getDb().prepare('SELECT timezone FROM users WHERE id = ?').get(userId) as
    | { timezone: string }
    | undefined
  if (!user) return none
  const now = new Date()
  const date = promptDate(user.timezone, dayBoundaryForUser(userId), now)
  const ids = quotaIds === 'all' ? null : new Set(quotaIds)
  const sent = [...stampsFor(userId, date).keys()].filter(
    (key) => ids === null || ids.has(promptTaskId(key)),
  )
  if (sent.length === 0) return none
  const standing = (at: Date) => standingPromptKeys(userId, user.timezone, at)
  const before = standing(now)
  const stood = sent.filter((key) => before.has(key))
  if (stood.length === 0) return none
  return () => {
    const after = standing(new Date())
    return stood.filter((key) => !after.has(key))
  }
}

/**
 * The prompt keys whose named push STANDS at `now`: waiting, Medium+, in a
 * period that has opened, the lowest number of its quota there. Shared with
 * the banner reconcile (stale.ts): a delivered prompt banner whose key is not
 * in here is stale — another day's key never is.
 */
export function standingPromptKeys(userId: number, timezone: string, now: Date): Set<string> {
  const { opened } = openedPeriods(userId, timezone, now)
  return new Set(standingNamedPrompts(userId, timezone, now, opened).map((p) => p.prompt_key))
}

/**
 * After the mutation commits: dismiss the prompts `ended` names (a
 * `promptPushEndCheck` result) — nothing at all when it names none, so a
 * mutation that ended no named prompt push sends no dismiss push.
 */
export function dismissEndedPromptPushes(userId: number, ended: () => string[]): void {
  const keys = ended()
  if (keys.length > 0) dismissPromptNotifications(userId, keys)
}

/** The quota id in a prompt key (`q:<taskId>:<k>:<date>`). */
export function promptTaskId(key: string): number {
  return Number(key.split(':')[1])
}

/**
 * `promptPushEndCheck` for an edit of one task (updateTask, bulkEdit): only a
 * quota, and only an edit that touches a field that can end a prompt's push.
 */
export function promptPushEndCheckForEdit(
  task: { id: number; user_id: number; is_tracked: boolean; progress_target: number },
  fieldsChanged: readonly string[],
): () => string[] {
  if (!isTracked(task) || !fieldsChanged.some((f) => PROMPT_PUSH_FIELDS.has(f))) return () => []
  return promptPushEndCheck(task.user_id, [task.id])
}

// --- The move floors (RULE RM-MOVE-NAG) ---

/**
 * How a named push is paced today (`dueAfter` / `claimNagSend`, nag-sends.ts):
 *  - `since`: a send from before it does not count, so the push is due at
 *    once — each day (and each period moved into) starts afresh at its open;
 *  - `restFrom`: paced as if a push had gone out then (RULE RM-MOVE-NAG).
 */
export interface MovePacing {
  since?: Date
  restFrom?: Date
}

/**
 * RULE RM-MOVE-NAG: An item moved today into a period that had ALREADY OPENED (earlier or later,
 *   RM-MOVE-TARGET, the last period included) is paced as if pushed at the move: the next named
 *   push waits one considering interval at its priority (slot_nag, NAG-LADDER) on the mark
 *   nearest move + interval (MARKS-GRID), then its cadence; a send after the move paces from it.
 *   Into a period still ahead, the push starts at its open (NAMED-PUSH-TIMING). Quota prompts
 *   too. Computed from the stored move, never written into nag_sends: an Undo puts the old
 *   pacing back, and an Undo or Redo after the interval can make the next push due at once.
 * Why: A move into an open period said "not now, later"; re-nagging within a minute made it an
 *   extra push. An item never pushed today and moved EARLIER into an opened period waits too:
 *   moving it is handling it, so the user has just seen it.
 * Ruling: Trent 2026-12-14, "Both" (approving the recommendation: a move into an opened period
 *   waits one considering interval at its priority). Replaces Trent 2026-11-27 ("the named nag
 *   starts at once for Medium+").
 */
export function moveFloor(
  opened: Date,
  move: { date: string; at?: string } | null | undefined,
  date: string,
): MovePacing {
  if (!move || move.date !== date || !move.at) return { since: opened }
  return { since: opened, ...restAfter(opened, move.at) }
}

/** `restFrom` for a move at `movedAt`: only when it is after the period opened. */
function restAfter(opened: Date, movedAt: string): { restFrom?: Date } {
  const at = new Date(movedAt)
  return Number.isNaN(at.getTime()) || at <= opened ? {} : { restFrom: at }
}

// THE TWO MOVE FLOORS, side by side and deliberately apart. A reminder's
// `since` (`moveFloor`, above) is its period's open whether or not it moved
// today; a prompt's (`movedFloor`, below) is undefined when it has not moved —
// no floor — since a prompt key already names its day and each day's
// `nag_sends` row starts fresh (a reminder's row carries no date). Moved
// today, both rest from the move when the period had already opened. Do not
// merge them (cleanup audit, CORE-6).
/** The pacing of a prompt moved at `movedAt` into a period opened at `opened` (RULE RM-MOVE-NAG, above). */
export function movedFloor(opened: Date, movedAt: string | undefined): MovePacing {
  if (!movedAt || Number.isNaN(new Date(movedAt).getTime())) return {}
  return { since: opened, ...restAfter(opened, movedAt) }
}
