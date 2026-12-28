'use client'

import { useMemo } from 'react'
import { CheckCheck, ClockArrowDown, FileText, Trash2 } from 'lucide-react'
import { BarAction, SELECTION_BAR_HINT_ID, SelectionBarShell } from '@/components/SelectionBarShell'
import { CopyMoreVerb } from '@/components/SelectionBarVerbs'
import { NextPeriodMenu, useNextPeriodMove } from '@/components/reminders/NextPeriodMove'
import { useDayStart } from '@/components/PreferencesProvider'
import {
  lastPeriodReached,
  movePeriodsForAll,
  movePeriodsToday,
  nextPeriodMove,
  type UnfinishedPeriods,
} from '@/lib/reminder-move'
import type { TimeSlot } from '@/lib/time-slot-assign'

/**
 * The floating action bar for a selection on the Reminders surface.
 *
 * Deliberately the same object as the dashboard's bar (`SelectionActionSheet`):
 * same position, same black pill, same button shapes — the user asked for the
 * reminders screen to behave like the dashboard, not like a second app. What
 * differs is the verb set. A reminder has no due date to move and no priority
 * ladder worth editing in bulk, and the server refuses to snooze one (RM-006),
 * so the task bar's Snooze / More would be dead or misleading here. What
 * remains: consider the selection, open its details (one reminder's editor,
 * or several reminders' schedule edited together — Trent, 2026-09-05: "we
 * need that"), move the selection to Trash ("why doesn't it have a trash
 * can?"), clear.
 *
 * QUOTA PROMPTS in the selection (2026-09-25). A prompt is a quota's row, not
 * a reminder, so the verbs narrow to what is safe for it:
 * - Considered covers everything selected, prompts as "considered" (never +1).
 * - Details opens ONE kind of editor: the reminders' when only reminders are
 *   selected, the quota editor (deduped to the quotas behind the prompts) when
 *   only prompts are. A mix has no single editor, so Details is disabled and
 *   the bar says why, in one line.
 * - Delete is ALWAYS offered (Trent, 2026-11-12: with a prompt selected
 *   there was no Delete — "It's confusing"). Reminders alone delete at once.
 *   With any prompt in the selection Delete would delete the QUOTA itself,
 *   so the surface asks first, once (`DeleteQuotasDialog`): all of it, the
 *   reminders only, or cancel. This replaced the 2026-09-25 rule that Trash
 *   was not offered while a prompt was selected.
 * - Next period (the one-day move; "Later today" 2026-11-21 to 11-27, when
 *   Trent allowed earlier periods, then "Today" to 2026-12-04) covers both:
 *   reminders and prompts move together. A tap goes to the next period, a
 *   hold opens the menu of every period all of them can go to (RULE
 *   RM-MOVE-NEXT: the first unfinished one after theirs). Into a period
 *   already open the verb names it ("Next period · Midday"); with all of
 *   them already in the opened last period it is dimmed and does nothing on a tap, the
 *   hint line says why, and the hold still opens the menu (Trent,
 *   2026-12-10: "Only up to the last period").
 */
interface ReminderSelectionBarProps {
  selectedCount: number
  /** How many of the selection are reminders, and how many quota prompts. */
  reminderCount: number
  promptCount: number
  /** Mark everything selected as considered — one bulk call, one Undo. */
  onConsidered: () => void
  /** Open the selection's details — reminders' editor, or the prompts' quotas. */
  onDetails: () => void
  /** Delete the selection — reminders at once; with a prompt in it, after the one confirmation. */
  onDelete: () => void
  /** The period each selected row is in today (null = Anytime), for Today. */
  currents: (TimeSlot | null)[]
  timeSlots: TimeSlot[]
  /** The whole day's unfinished periods (`useReminders().unfinished`). */
  unfinished: UnfinishedPeriods
  /** The clock those are read against (`useReminders().now`). */
  now: Date
  timezone: string
  /** Today's pick: move the whole selection to `to` for today. */
  onMoveForToday: (to: TimeSlot) => void
  /** Share the selection (`SelectionBarShell`'s `onShare`). */
  onShare?: () => void
  /** Copy the selection as text, or its card (⋯ → Copy, Copy image; `CopyMoreVerb`). */
  onCopy?: () => void
  onCopyImage?: () => void
  onClear: () => void
}

/** Why Details is off for a mixed selection — the bar's hint line. */
export const MIXED_DETAILS_HINT = 'Details: pick only reminders or only quotas'

/**
 * Why Next period is off when some of the selection could move, but no one
 * period fits all of it and a tap has nowhere to go: one in Anytime, or —
 * before the day's last period opens — a selection spanning every period.
 * Not shown when none of it could move: there the disabled verb says enough.
 */
export const LATER_NONE_HINT = 'Next period: no one period fits all of them'

/**
 * Why Next period's tap does nothing: every one of the selection is already
 * in the day's last period, and a move never goes past it (RULE
 * RM-MOVE-NEXT, Trent 2026-12-10). The hold still offers the earlier ones.
 */
export const lastPeriodHint = (label: string) => `Next period: already in ${label}, the last period`

export function ReminderSelectionBar({
  selectedCount,
  reminderCount,
  promptCount,
  onConsidered,
  onDetails,
  onDelete,
  currents,
  timeSlots,
  unfinished,
  now,
  timezone,
  onMoveForToday,
  onShare,
  onCopy,
  onCopyImage,
  onClear,
}: ReminderSelectionBarProps) {
  const mixed = reminderCount > 0 && promptCount > 0
  const canDetails = !mixed && reminderCount + promptCount > 0
  const dayStart = useDayStart()
  // As of the surface's clock, like the verb's own word and press; Today's
  // menu works its list out again when it opens.
  const { later, canTap, laterBlocked, atLast } = useMemo(() => {
    const common = movePeriodsForAll(currents, timeSlots, now, timezone, dayStart)
    const next = nextPeriodMove(currents, timeSlots, unfinished, now, timezone, dayStart)
    // Every one already in the opened last period: nowhere further to go.
    const reached = lastPeriodReached(currents, timeSlots, now, timezone, dayStart)
    return {
      later: common,
      canTap: next !== null,
      laterBlocked:
        !next &&
        common.length === 0 &&
        currents.length > 1 &&
        currents.some((c) => movePeriodsToday(c, timeSlots, now, timezone, dayStart).length > 0),
      atLast: reached ? reached.label : null,
    }
  }, [currents, timeSlots, unfinished, now, timezone, dayStart])
  const hints = [
    mixed && MIXED_DETAILS_HINT,
    laterBlocked && LATER_NONE_HINT,
    atLast !== null && lastPeriodHint(atLast),
  ].filter((h): h is string => !!h)
  return (
    <SelectionBarShell
      count={selectedCount}
      onClear={onClear}
      onShare={onShare}
      more={onCopy && <CopyMoreVerb onCopy={onCopy} onCopyImage={onCopyImage} />}
      onDoubleClickIntent={canDetails ? onDetails : undefined}
      hint={hints.length > 0 ? hints.join(' · ') : undefined}
    >
      <BarAction tone="done" icon={<CheckCheck />} label="Consider" onClick={onConsidered} />
      <BarAction
        icon={<FileText />}
        label="Details"
        onClick={onDetails}
        disabled={!canDetails}
        describedBy={mixed ? SELECTION_BAR_HINT_ID : undefined}
      />
      <NextPeriodVerb
        count={selectedCount}
        currents={currents}
        timeSlots={timeSlots}
        unfinished={unfinished}
        now={now}
        timezone={timezone}
        // Off with nowhere to go at all (one in Anytime); a selection spanning
        // every period still taps into the day's last one.
        disabled={later.length === 0 && !canTap}
        dimmed={atLast !== null}
        describedBy={laterBlocked || atLast !== null ? SELECTION_BAR_HINT_ID : undefined}
        onPick={onMoveForToday}
      />
      <BarAction
        tone="danger"
        icon={<Trash2 />}
        label="Delete"
        onClick={onDelete}
        ariaLabel={selectedCount === 1 ? 'Move to Trash' : `Move ${selectedCount} to Trash`}
      />
    </SelectionBarShell>
  )
}

/**
 * Next period (RULE RM-MOVE-NEXT, Trent 2026-12-04; "Today" before): a tap
 * moves the whole selection to the next period, a hold or a right-click opens
 * the menu of the periods it can go to for today (`movePeriodsForAll`: every
 * period none of them is in, in day order), titled "Today" — the app's hold
 * menu (`OptionMenu`: a sheet on a phone, a dropdown at the verb on a wider
 * screen). Into a period already open the verb names it ("Next period ·
 * Midday"); with all of them already in the opened last period the verb is dimmed (`dimmed`), its tap does nothing, and the
 * hold still opens the menu (Trent, 2026-12-10).
 */
function NextPeriodVerb({
  count,
  currents,
  timeSlots,
  unfinished,
  now,
  timezone,
  disabled,
  dimmed,
  describedBy,
  onPick,
}: {
  count: number
  currents: (TimeSlot | null)[]
  timeSlots: TimeSlot[]
  unfinished: UnfinishedPeriods
  now: Date
  timezone: string
  disabled: boolean
  /** Every one already in the day's last period: the tap does nothing, the hold still works. */
  dimmed: boolean
  describedBy?: string
  onPick: (to: TimeSlot) => void
}) {
  const move = useNextPeriodMove({ currents, timeSlots, unfinished, now, timezone, onMove: onPick })
  return (
    <NextPeriodMenu
      menu={move.menu}
      title={count === 1 ? 'Today' : `Today · ${count}`}
      triggerClassName="flex flex-auto"
    >
      <BarAction
        icon={<ClockArrowDown />}
        label={move.word}
        wrap={move.next?.opened ?? false}
        press={move.press}
        disabled={disabled}
        dimmed={dimmed}
        describedBy={describedBy}
        ariaLabel={
          move.next
            ? `Move to ${move.next.to.label} for today (hold for other periods)`
            : dimmed
              ? 'Already in the last period (hold for other periods)'
              : 'Move for today (choose a period)'
        }
        data-bar-later
      />
    </NextPeriodMenu>
  )
}
