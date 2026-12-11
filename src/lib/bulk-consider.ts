import { HIGH_PRIORITY_THRESHOLD, URGENT_PRIORITY } from '@/lib/priority'
import { promptWaiting, type QuotaPrompt } from '@/lib/quota-prompts'

/**
 * WHICH REMINDERS A BULK CONSIDER TAKES (2026-12-10).
 *
 * Every "consider the lot" gesture over reminders asks this file which of a
 * period's waiting reminders it may take: the dashboard card's and the
 * Reminders page's Consider all, the page's Consider all so far, and Check
 * all on both (the web's `CheckAllLine`). The native twin is `BulkConsider`
 * in `ios/Shared/NotificationChecklist.swift` (the period push's Consider
 * all and the notification checklists' Check all). Only the sweeps call it:
 * a tap on one row, or a row ticked by hand and committed, still considers a
 * High or Urgent reminder. Overdue TASKS are not reminders: the overdue
 * checklist's Check all takes every row. The server completes only the ids
 * it is sent, so the clients are the gate.
 *
 * RULE REM-BULK-SKIPS-HIGH: Consider all and Check all leave out High and
 *   Urgent reminders (priority 3 and 4) on every surface: they stay at the
 *   top of their period, waiting, to be considered one by one. Medium and
 *   below, and every quota prompt, are swept. The sweep says what stays
 *   ("Consider 12 · 2 High stay for you"); with only those waiting there is
 *   no Consider all.
 * Why: a High reminder is one the user said matters; a sweep would mark it
 *   considered without it being seen.
 * Ruling: Trent 2026-12-10: "when you consider all, high-priority things
 *   can't be bulk considered like that. They'd have to be manually checked
 *   off."
 */
export function bulkTakesReminder(reminder: { priority?: number | null }): boolean {
  return (reminder.priority ?? 0) < HIGH_PRIORITY_THRESHOLD
}

/** How many High and Urgent reminders a sweep left. */
export interface StayCounts {
  urgent: number
  high: number
}

export const NO_STAYS: StayCounts = { urgent: 0, high: 0 }

export function staysTotal(stays: StayCounts): number {
  return stays.urgent + stays.high
}

/** The High and Urgent among `reminders` (the ones a sweep leaves). */
export function stayCounts(reminders: readonly { priority?: number | null }[]): StayCounts {
  let urgent = 0
  let high = 0
  for (const r of reminders) {
    if (bulkTakesReminder(r)) continue
    if ((r.priority ?? 0) >= URGENT_PRIORITY) urgent++
    else high++
  }
  return { urgent, high }
}

/** "2 High", "1 Urgent", "1 Urgent and 2 High"; null when none. */
function stayNames(stays: StayCounts): string | null {
  const parts: string[] = []
  if (stays.urgent > 0) parts.push(`${stays.urgent} Urgent`)
  if (stays.high > 0) parts.push(`${stays.high} High`)
  return parts.length > 0 ? parts.join(' and ') : null
}

/** "2 High stay for you", "1 High stays for you"; null when none stay. */
export function staysForYou(stays: StayCounts): string | null {
  const names = stayNames(stays)
  if (!names) return null
  return `${names} ${staysTotal(stays) === 1 ? 'stays' : 'stay'} for you`
}

/** Check all's note once it has checked the rest: "2 High left for you". */
export function leftForYou(stays: StayCounts): string | null {
  const names = stayNames(stays)
  return names ? `${names} left for you` : null
}

/** A period as the reminders surfaces hold it. */
interface BulkGroup<T extends { id: number; priority?: number | null }> {
  reminders: T[]
  prompts?: QuotaPrompt[]
}

/** What a Consider all over one or more periods takes, and what it leaves. */
export interface BulkSweep<T> {
  /** The reminders it considers: every waiting one below High. */
  reminders: T[]
  /** Every waiting quota prompt (considered, never +1). */
  prompts: QuotaPrompt[]
  /** The High and Urgent reminders it leaves waiting. */
  stays: StayCounts
  /** How many rows it considers: `reminders` and `prompts`. */
  count: number
}

/**
 * A Consider all over `groups` (one period, or every started one). A High or
 * Urgent reminder the user picked by hand (`picked`, the selection) goes
 * along: a row chosen one by one is never left behind (the native
 * checklist's `ticked`, the same rule).
 */
export function bulkSweep<T extends { id: number; priority?: number | null }>(
  groups: readonly BulkGroup<T>[],
  picked: ReadonlySet<number | string> = new Set(),
): BulkSweep<T> {
  const goes = (r: T) => bulkTakesReminder(r) || picked.has(r.id)
  const reminders = groups.flatMap((g) => g.reminders.filter(goes))
  const prompts = groups.flatMap((g) => (g.prompts ?? []).filter(promptWaiting))
  const stays = stayCounts(groups.flatMap((g) => g.reminders.filter((r) => !goes(r))))
  return { reminders, prompts, stays, count: reminders.length + prompts.length }
}

/**
 * A period's select-line ids: every waiting row (`all`, what "N of M"
 * counts and Uncheck all clears) and the rows Check all takes (`checkable`:
 * all but the High and Urgent reminders).
 */
export function checkAllIds<T extends { id: number; priority?: number | null }>(
  group: BulkGroup<T>,
): { all: (number | string)[]; checkable: (number | string)[] } {
  const prompts = (group.prompts ?? []).filter(promptWaiting).map((p) => p.prompt_key)
  return {
    all: [...group.reminders.map((r) => r.id), ...prompts],
    checkable: [...group.reminders.filter(bulkTakesReminder).map((r) => r.id), ...prompts],
  }
}

/**
 * Check all's note: once every row it takes is checked, the High and Urgent
 * rows still unchecked ("2 High left for you"), so the line doesn't read as
 * broken; otherwise null.
 */
export function checkAllNote<T extends { id: number; priority?: number | null }>(
  group: BulkGroup<T>,
  selected: ReadonlySet<number | string>,
): string | null {
  const { checkable } = checkAllIds(group)
  if (checkable.length === 0 || !checkable.every((id) => selected.has(id))) return null
  return leftForYou(stayCounts(group.reminders.filter((r) => !selected.has(r.id))))
}
