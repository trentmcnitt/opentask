/**
 * NAMED REMINDER PUSHES (2026-10-26, Trent; plan "named pushes and marks"
 * Part A; docs/NOTIFICATIONS.md § Named reminder pushes).
 *
 * WHAT. A reminder at Medium or above gets a push of its OWN — its title as
 * the banner's title, "Morning · High reminder" as the body — instead of
 * being one of its period's count. None and Low reminders stay in the period
 * push and the period nag (slot-reminders.ts, slot-nags.ts); the ones pushed
 * by name are left out of both (`waitingBySlot`), so a period with only those
 * waiting sends no period push and no period nag.
 *
 * WHEN A REMINDER GETS ONE — all of:
 *  - it is waiting in today's roster (`getRemindersBySlot`, the Reminders
 *    screen's own: scheduled today, not yet considered);
 *  - its priority is Medium (2) or above (reminder-nag-rule.ts);
 *  - it is in a real period, not Anytime (the un-slotted group never opens);
 *  - its period has opened today (`periodOpensAt` within the OpenTask day).
 * Priority is the one dial: a reminder's own Nag value
 * (`auto_snooze_minutes`) is ignored — not read, not rewritten (Trent,
 * 2026-10-26: "Turn off every nag-specific option for reminders").
 *
 * WHEN IT FIRES.
 *  - FIRST at the period's open, exact (the first tick at or after it).
 *  - REPEATS at the slot nag's rung for its priority
 *    (`nagIntervalMinutes('slot_nag', priority)`: the user's tier ×2 —
 *    Medium 120, High 30, Urgent 10 with the shipped tiers), on clock marks
 *    (`nextNagAt`, nag-marks.ts).
 *  - STOPS when considered (it leaves the roster) and at the end of the
 *    OpenTask day (the next day's periods have not opened). No extra state.
 *
 * PACING: `nag_sends`, one row per reminder, key `reminder-<taskId>`, with no
 * date. Due when `last === null || last < periodOpenedAt || now >=
 * nextNagAt(last, I)` — the `since` floor of `claimNagSend` is the period's
 * open, so each day starts afresh whatever the rung. A reminder moved today
 * into a period that had already opened is paced as if pushed at the move
 * (`restFrom`, RULE RM-MOVE-NAG): its next push waits for the mark nearest
 * move + I.
 *
 * CATEGORY: `REMINDER_NAG`, or `REMINDER_NAG_LAST` when the reminder waits in
 * the day's last period (`lastOpenedPeriodId`, RULE NAMED-PUSH-LAST in apns.ts):
 * the same push with no "→ Next period" button. The claim is the
 * compare-and-swap the other nags use, under the tick's per-minute claim
 * (`tick-reminder-nags`). The weekly purge drops the rows of reminders that
 * are gone (`purgeGoneReminderNags`). A cheap gate (`mayBeDue`, from the rows
 * and their stamps) skips a user's roster unless some reminder could be due.
 *
 * HOW (one alert per tick, tick.ts). Kinds `reminder_urgent`,
 * `reminder_high`, `reminder_medium`, in their places in `LEAD_ORDER`. High
 * and Urgent SOUND (APNs `sound: default`, Web Push `renotify`); Medium is
 * SILENT by its own rule (`silent`), so it never leads a minute in which
 * something sounds. Every banner is `interruption-level: active` — never
 * time-sensitive, never critical: evening ones sound until the day start and
 * the phone's Sleep Focus silences them (Trent, ruling 8). Payloads:
 * `buildReminderNagNotification` (apns.ts) and `sendReminderWebPush` below,
 * with a "Considered" button on the web (public/sw.js → POST
 * /api/notifications/actions with `day`).
 *
 * WHY THIS IS NOT A §6 VIOLATION. REDESIGN-V03 §6 says the slot notifies, not
 * the item; Trent ruled the exception on 2026-10-26 for Medium and above. A
 * reminder still carries no debt: never overdue, never in the badge, and
 * nothing rolls forward past the day.
 *
 * DESIGN: a read-only decision (`pendingReminderNags`) and the tick source
 * (`planReminderNagSends`, whose claim writes `nag_sends`), like
 * slot-nags.ts.
 */

import { getDb } from '@/core/db'
import type { DayMove } from '@/types'
import { log } from '@/lib/logger'
import { getPriorityOption, HIGH_PRIORITY_THRESHOLD, URGENT_PRIORITY } from '@/lib/priority'
import { assignSlot } from '@/lib/time-slot-assign'
import { type OpenTaskDaySpan } from '@/lib/opentask-day'
import { getRemindersBySlot } from '@/core/tasks/reminders'
import { APP_URL } from '@/core/notifications/format'
import { reminderCollapseId, sendApnsReminderNag } from '@/core/notifications/apns'
import { sendPushNotification } from '@/core/notifications/web-push'
import { mergeSettled, type DeliveryResult } from '@/core/notifications/delivery-result'
import { notifiableUsers } from '@/core/notifications/notifiable-users'
import { nagIntervalMinutes, userNagTiers, type NagTiers } from '@/core/notifications/nag-ladder'
import { claimNagSend, dueAfter, nagSendDue } from '@/core/notifications/nag-sends'
import { NAMED_REMINDER_MIN_PRIORITY, getsNamedPush } from '@/core/notifications/reminder-nag-rule'
import {
  type Channels,
  type Delivery,
  type PushKind,
  type SourcePlan,
  type TickSource,
} from '@/core/notifications/tick'
import { sendOnChannels } from '@/core/notifications/channels'
import { lastOpenedPeriodId, moveFloor, openedPeriods } from '@/core/notifications/named-push-state'

// "Does a named push still stand?" lives in named-push-state.ts (the task
// mutations ask it there); re-exported for this module's existing importers.
export { reminderWaitingOn } from '@/core/notifications/named-push-state'

/** The `nag_sends` key prefix: `reminder-<taskId>`. */
export const REMINDER_NAG_KEY_PREFIX = 'reminder-'

export function reminderNagKey(taskId: number): string {
  return `${REMINDER_NAG_KEY_PREFIX}${taskId}`
}

/**
 * The Web Push "Consider" button (public/sw.js handles `considered`). The
 * title is imperative since 2026-11-21 (Trent: "Consider" and "Did" on every
 * notification; it read "Considered"); the action id is unchanged, so a
 * service worker of either age handles it.
 */
export const CONSIDERED_ACTION = { action: 'considered', title: 'Consider' } as const

export interface PendingReminderNag {
  userId: number
  taskId: number
  title: string
  priority: number
  slotLabel: string
  /** The OpenTask date (yyyy-MM-dd) of the roster it is waiting in. */
  reminderDay: string
  /** When its period opened today: the `since` floor of the claim. */
  periodOpenedAt: Date
  /** A move today into its period after it opened: paced as if pushed then (RULE RM-MOVE-NAG). */
  restFrom?: Date
  /** It waits in the day's last period: sent as `REMINDER_NAG_LAST` (RULE NAMED-PUSH-LAST). */
  lastPeriod: boolean
  /** The slot nag's rung for its priority (minutes). */
  intervalMinutes: number
  /** The user's zone, whose clock marks the repeats land on. */
  timezone: string
}

/** The tick's kind for a named reminder push (its place in `LEAD_ORDER`). */
export function reminderKind(priority: number): PushKind {
  if (priority >= URGENT_PRIORITY) return 'reminder_urgent'
  if (priority >= HIGH_PRIORITY_THRESHOLD) return 'reminder_high'
  return 'reminder_medium'
}

/** High and Urgent sound; Medium is silent (and so never leads a sounding minute). */
export function reminderSounds(priority: number): boolean {
  return priority >= HIGH_PRIORITY_THRESHOLD
}

/** "Morning · High reminder". */
export function reminderNagBody(slotLabel: string, priority: number): string {
  return `${slotLabel} · ${getPriorityOption(priority).label} reminder`
}

/** One reminder that could be pushed by name, with its `nag_sends` stamp (the cheap gate's input). */
interface NamedReminderCandidate {
  id: number
  priority: number
  anchor_time: string | null
  due_at: string | null
  rrule: string | null
  last_completed_at: string | null
  last_sent_at: string | null
  /** The raw `day_move` column (RM-MOVE-STORE); parsed by `mayBeDue`. */
  day_move: string | null
}

/**
 * The user's reminders that `getsNamedPush` could pick — one statement, with
 * each one's last send. The roster (`getRemindersBySlot`) reads the same
 * open, undeleted, unarchived reminders, so every reminder it could push by
 * name is one of these.
 */
function namedReminderCandidates(userId: number): NamedReminderCandidate[] {
  return getDb()
    .prepare(
      `SELECT t.id, t.priority, t.anchor_time, t.due_at, t.rrule, t.last_completed_at,
              t.day_move, n.last_sent_at
       FROM tasks t
       LEFT JOIN nag_sends n ON n.user_id = t.user_id AND n.key = ? || t.id
       WHERE t.user_id = ? AND t.is_reminder = 1 AND t.done = 0
         AND t.deleted_at IS NULL AND t.archived_at IS NULL
         AND t.priority >= ?`,
    )
    .all(REMINDER_NAG_KEY_PREFIX, userId, NAMED_REMINDER_MIN_PRIORITY) as NamedReminderCandidate[]
}

const withinDay = (iso: string | null, day: OpenTaskDaySpan): boolean => {
  if (!iso) return false
  const t = new Date(iso).getTime()
  return !Number.isNaN(t) && t >= day.start.getTime() && t < day.end.getTime()
}

/**
 * THE CHEAP GATE (review of #368): could this candidate be due at `now`?
 * Read from the row alone — no rrule walk — and a SUPERSET of the real test
 * in `pendingReminderNags`, so it never skips a due push:
 *  - its period, by the roster's own rule (`assignSlot` on the same
 *    `anchor_time` / `due_at`, the slots in the same order), has opened —
 *    the real test asks the same of the group it is in;
 *  - a repeating one was not considered today (`last_completed_at` within
 *    the day takes it off the roster: `getTodaysReminders`);
 *  - its stamp is due by the same rule as the claim (`dueAfter`: never
 *    sent, sent before the period opened, or the mark after the last send
 *    has come).
 * What it cannot see is whether a repeating reminder is scheduled TODAY, so
 * one off its day still lets the roster be read; that only costs a read.
 */
function mayBeDue(
  c: NamedReminderCandidate,
  periods: ReturnType<typeof openedPeriods>,
  tiers: NagTiers,
  now: Date,
  timezone: string,
): boolean {
  const slot = assignSlot(
    { ...c, day_move: parseDayMove(c.day_move) },
    periods.slots,
    timezone,
    periods.day.date,
  )
  const openedAt = slot ? periods.opened.get(slot.id) : undefined
  if (!openedAt) return false
  if (c.rrule && withinDay(c.last_completed_at, periods.day)) return false
  const interval = nagIntervalMinutes('slot_nag', c.priority, tiers)
  if (interval <= 0) return false
  const pacing = moveFloor(openedAt, parseDayMove(c.day_move), periods.day.date)
  return dueAfter(c.last_sent_at, interval, now, timezone, pacing.since, pacing.restFrom)
}

/**
 * Every named reminder push due this minute (read-only). The claim is
 * `planReminderNagSends`'s. `skipGate` (tests) reads every user's roster,
 * to prove the gate never changes the answer.
 */
export function pendingReminderNags(
  now: Date = new Date(),
  { skipGate = false }: { skipGate?: boolean } = {},
): PendingReminderNag[] {
  const pending: PendingReminderNag[] = []
  for (const user of notifiableUsers()) {
    const candidates = namedReminderCandidates(user.id)
    if (candidates.length === 0) continue

    // Which of today's periods have opened (the OpenTask day, the Reminders
    // screen's own: `reminderDay` reads the same boundary). None yet, or no
    // candidate could be due: the roster need not be read.
    const periods = openedPeriods(user.id, user.timezone, now)
    if (periods.opened.size === 0) continue
    const tiers = userNagTiers(user.id)
    if (!skipGate && !candidates.some((c) => mayBeDue(c, periods, tiers, now, user.timezone))) {
      continue
    }

    // The day's last period, once per user (RULE NAMED-PUSH-LAST).
    const lastSlotId = lastOpenedPeriodId(periods, now, user.timezone)
    for (const group of getRemindersBySlot(user.id, user.timezone, now)) {
      // Anytime (no slot) never opens; a period still ahead has not opened.
      const openedAt = group.slot ? periods.opened.get(group.slot.id) : undefined
      if (!group.slot || !openedAt) continue
      const lastPeriod = group.slot.id === lastSlotId
      for (const task of group.reminders) {
        if (!getsNamedPush(task)) continue
        const priority = task.priority ?? 0
        const interval = nagIntervalMinutes('slot_nag', priority, tiers)
        if (interval <= 0) continue
        const key = reminderNagKey(task.id)
        // Moved here after it opened: paced from the move (RULE RM-MOVE-NAG).
        const { restFrom } = moveFloor(openedAt, task.day_move, periods.day.date)
        if (!nagSendDue(user.id, key, interval, now, user.timezone, openedAt, restFrom)) continue
        pending.push({
          userId: user.id,
          taskId: task.id,
          title: task.title,
          priority,
          slotLabel: group.slot.label,
          reminderDay: periods.day.date,
          periodOpenedAt: openedAt,
          restFrom,
          lastPeriod,
          intervalMinutes: interval,
          timezone: user.timezone,
        })
      }
    }
  }
  return pending
}

/**
 * The Web Push banner: the APNs push's words and data, the "Considered"
 * button, tag `reminder-<id>`. High and Urgent renotify (a tagged repeat
 * otherwise lands silently); Medium, or a passive banner, is silent.
 */
async function sendReminderWebPush(
  nag: PendingReminderNag,
  body: string,
  delivery: Delivery,
): Promise<DeliveryResult> {
  const sounds = reminderSounds(nag.priority) && !delivery.passive
  return sendPushNotification(nag.userId, {
    title: nag.title,
    body,
    // The dashboard, which lifts the reminder in its Reminders card (src/lib/panel-lift.ts).
    data: {
      url: `${APP_URL}/?task=${nag.taskId}`,
      taskId: nag.taskId,
      reminder_day: nag.reminderDay,
    },
    tag: reminderCollapseId(nag.taskId),
    actions: [{ ...CONSIDERED_ACTION }],
    ...(sounds ? { renotify: true } : { silent: true }),
  })
}

/** Deliver one named reminder push on the channels that are on. */
async function sendReminderNag(
  nag: PendingReminderNag,
  channels: Channels,
  delivery: Delivery,
): Promise<DeliveryResult> {
  const body = reminderNagBody(nag.slotLabel, nag.priority) + (delivery.suffix ?? '')
  const settled = await sendOnChannels<DeliveryResult>(
    channels,
    {
      webPush: () => sendReminderWebPush(nag, body, delivery),
      apns: () =>
        sendApnsReminderNag(nag.userId, {
          taskId: nag.taskId,
          title: nag.title,
          body,
          slotLabel: nag.slotLabel,
          reminderDay: nag.reminderDay,
          sound: reminderSounds(nag.priority),
          passive: delivery.passive,
          lastPeriod: nag.lastPeriod,
        }),
    },
    'Reminder push error:',
  )
  return mergeSettled(settled)
}

/**
 * This minute's named reminder pushes as tick sends (tick.ts). The claim is
 * the `nag_sends` compare-and-swap, floored at the period's open (and resting
 * from a move into it after it opened, RULE RM-MOVE-NAG).
 */
export function planReminderNagSends(now: Date, channels: Channels): SourcePlan {
  if (!channels.webPush && !channels.apns) return { sends: [] }
  return {
    sends: pendingReminderNags(now).map((nag) => ({
      userId: nag.userId,
      kind: reminderKind(nag.priority),
      items: 1,
      // Medium makes no sound: it never leads a minute in which something sounds.
      silent: !reminderSounds(nag.priority),
      claim: () => {
        const won = claimNagSend(
          nag.userId,
          reminderNagKey(nag.taskId),
          nag.intervalMinutes,
          now,
          nag.timezone,
          nag.periodOpenedAt,
          nag.restFrom,
        )
        if (won) {
          log.info(
            'notifications',
            `Reminder push for user ${nag.userId}: task ${nag.taskId}, every ${nag.intervalMinutes} min`,
          )
        }
        return won
      },
      deliver: (delivery) => sendReminderNag(nag, channels, delivery),
    })),
  }
}

/** The named reminder pushes as one of the minute tick's sources. */
export const REMINDER_NAG_SOURCE: TickSource = {
  name: 'Reminder push checker',
  minuteKey: 'tick-reminder-nags',
  plan: planReminderNagSends,
}

/**
 * The weekly purge: drop the `reminder-<id>` rows of reminders that are gone
 * — the task no longer exists, is in the trash, is done (a one-off
 * considered), or is no longer a reminder. A reminder still around keeps its
 * row, however long since it last sent: the period's open floors it.
 */
export function purgeGoneReminderNags(): number {
  const result = getDb()
    .prepare(
      `DELETE FROM nag_sends
       WHERE key LIKE '${REMINDER_NAG_KEY_PREFIX}%'
         AND NOT EXISTS (
           SELECT 1 FROM tasks t
           WHERE t.id = CAST(substr(nag_sends.key, ${REMINDER_NAG_KEY_PREFIX.length + 1}) AS INTEGER)
             AND t.user_id = nag_sends.user_id
             AND t.is_reminder = 1 AND t.done = 0 AND t.deleted_at IS NULL
         )`,
    )
    .run()
  if (result.changes > 0) {
    log.info('cron', `Deleted ${result.changes} reminder push records of reminders that are gone`)
  }
  return result.changes
}

/** A raw `day_move` column, or null when it isn't one (RM-MOVE-STORE). */
function parseDayMove(raw: string | null): DayMove | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<DayMove>
    if (typeof value?.date !== 'string' || typeof value.slot_id !== 'number') return null
    return typeof value.at === 'string'
      ? { date: value.date, slot_id: value.slot_id, at: value.at }
      : { date: value.date, slot_id: value.slot_id }
  } catch {
    return null
  }
}
