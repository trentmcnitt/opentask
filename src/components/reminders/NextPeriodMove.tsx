'use client'

import { useState, type ReactNode } from 'react'
import { ClockArrowDown } from 'lucide-react'
import { OptionMenu } from '@/components/OptionMenu'
import type { BarPress } from '@/components/SelectionBarShell'
import { useDayStart } from '@/components/PreferencesProvider'
import { useSimpleLongPress } from '@/hooks/useLongPress'
import {
  lastPeriodReached,
  movePeriodsForAll,
  nextPeriodMove,
  nextPeriodWord,
  periodSweep,
  type UnfinishedPeriods,
} from '@/lib/reminder-move'
import { formatClockTime } from '@/lib/time-utils'
import { cn } from '@/lib/utils'
import type { TimeSlot } from '@/lib/time-slot-assign'

/**
 * NEXT PERIOD (RULE RM-MOVE-NEXT, `src/lib/reminder-move.ts`; Trent,
 * 2026-12-04): the one-day move's button. A tap moves to the next period, a
 * hold or a right-click opens the menu of every period of today the items can
 * go to (titled "Today", as the move's menu always was). The press timing is
 * the row buttons' (`useSimpleLongPress`, 400 ms, a move past 10 px abandons).
 *
 * "Next" is the first UNFINISHED period after the items' own: one that has
 * already opened and still has something waiting, else the next to open, else
 * the day's last (Trent, 2026-12-27 and 2026-12-10). Into one already open the
 * button names it ("Next period · Midday", `nextPeriodWord`). With every item
 * already in the opened last period, the tap does nothing.
 *
 * Used by the reminders select bar's verb (`ReminderSelectionBar`), on
 * /reminders and the dashboard's Reminders card, and by the period sweep
 * (`NextPeriodSweep`, RULE RM-MOVE-SWEEP) on the card's actions line and each
 * /reminders period header.
 */

/**
 * The tap and hold of a Next period button, and its menu's state. `currents`:
 * where each item is now; `unfinished`: the day's periods with something
 * waiting. The tap goes to the period the button NAMED, worked out once, at
 * render, for the word, the accessible name and the press alike: a period that
 * opened since can't send it elsewhere (as the native rows do). With none
 * it opens the menu, as before 2026-12-10 — except with every item already in
 * the opened last period, where it does nothing. The hold opens the menu
 * whenever it has a period to offer.
 */
export function useNextPeriodMove({
  currents,
  timeSlots,
  unfinished,
  timezone,
  onMove,
}: {
  currents: readonly (TimeSlot | null)[]
  timeSlots: readonly TimeSlot[]
  unfinished: UnfinishedPeriods
  timezone: string
  onMove: (to: TimeSlot) => void
}) {
  const dayStart = useDayStart()
  const [openedAt, setOpenedAt] = useState<Date | null>(null)
  const openMenu = () => {
    const at = new Date()
    // An empty menu is no menu (a selection spanning every period).
    if (movePeriodsForAll(currents, timeSlots, at, timezone, dayStart).length > 0) setOpenedAt(at)
  }
  const next = nextPeriodMove(currents, timeSlots, unfinished, new Date(), timezone, dayStart)
  const tap = () => {
    if (next) onMove(next.to)
    else if (!lastPeriodReached(currents, timeSlots, new Date(), timezone, dayStart)) openMenu()
  }
  const long = useSimpleLongPress({ onLongPress: openMenu, onShortPress: tap })
  const press: BarPress = { ...long, onContextMenu: openMenu }
  const periods = openedAt
    ? movePeriodsForAll(currents, timeSlots, openedAt, timezone, dayStart)
    : []
  return {
    press,
    /** Where a tap goes now; null with none (the tap opens the menu, or does nothing in the last period). */
    next,
    /** The button's word: "Next period", or "Next period · Midday" into one already open. */
    word: nextPeriodWord(next),
    menu: {
      open: openedAt !== null,
      onOpenChange: (open: boolean) => setOpenedAt(open ? new Date() : null),
      periods,
      onPick: (to: TimeSlot) => {
        setOpenedAt(null)
        onMove(to)
      },
    },
  }
}

type NextPeriodMenuState = ReturnType<typeof useNextPeriodMove>['menu']

/** The hold's menu: every period the items can go to today, with its start. */
export function NextPeriodMenu({
  menu,
  title,
  triggerClassName,
  children,
}: {
  menu: NextPeriodMenuState
  title: string
  triggerClassName?: string
  children: ReactNode
}) {
  return (
    <OptionMenu
      open={menu.open}
      onOpenChange={menu.onOpenChange}
      title={title}
      options={menu.periods.map((slot) => ({
        label: slot.label,
        option: String(slot.id),
        icon: null,
        caption: formatClockTime(slot.start_time),
      }))}
      onSelect={(option) => {
        const to = menu.periods.find((slot) => String(slot.id) === option)
        if (to) menu.onPick(to)
      }}
      triggerClassName={triggerClassName}
    >
      {children}
    </OptionMenu>
  )
}

/**
 * A period's Next period sweep (RULE RM-MOVE-SWEEP, `periodSweep`): every
 * waiting reminder and prompt in `slot` to the next period for today — a tap
 * — or to one picked from the menu — a hold or a right-click — in one
 * request and one Undo (`onMove`). Into a period already open it is named
 * ("Next period · Midday"); the opened last period's own is not drawn.
 * `variant`: the card's actions line (`PagerSweep`'s look, with its word) or a
 * /reminders period header (the header sweeps' look, the word from `sm` up).
 */
export function NextPeriodSweep<T, P extends { considered: boolean; done: boolean }>({
  group,
  label,
  timeSlots,
  unfinished,
  timezone,
  onMove,
  variant,
  className,
}: {
  /** The period: its slot, its waiting reminders, its prompts. */
  group: { slot: TimeSlot | null; reminders: readonly T[]; prompts?: readonly P[] }
  /** The period's name, for the accessible name. */
  label: string
  timeSlots: readonly TimeSlot[]
  /** The whole day's unfinished periods (`useReminders().unfinished`). */
  unfinished: UnfinishedPeriods
  timezone: string
  /** Move these, for today, to `to`: one request, one Undo. */
  onMove: (reminders: T[], prompts: P[], to: TimeSlot) => void
  variant: 'card' | 'header'
  className?: string
}) {
  const dayStart = useDayStart()
  const sweep = periodSweep(group, timeSlots, unfinished, new Date(), timezone, dayStart)
  const move = useNextPeriodMove({
    currents: [group.slot],
    timeSlots,
    unfinished,
    timezone,
    onMove: (to) => {
      // What waits at the moment of the press, not of the last render.
      const now = periodSweep(group, timeSlots, unfinished, new Date(), timezone, dayStart)
      if (now) onMove(now.reminders, now.prompts, to)
    },
  })
  // The name is the press's own destination (`move.next`), never `sweep.to`:
  // the two are memoised apart and could be from different moments.
  const { next } = move
  if (!sweep || !next) return null
  const count = sweep.reminders.length + sweep.prompts.length
  const { press } = move
  return (
    <NextPeriodMenu menu={move.menu} title="Today" triggerClassName="inline-flex shrink-0">
      <button
        type="button"
        data-next-period-sweep
        onClick={press.onClick}
        onPointerDown={press.onPointerDown}
        onPointerUp={press.onPointerUp}
        onPointerLeave={press.onPointerLeave}
        onPointerMove={press.onPointerMove}
        onPointerCancel={press.onPointerCancel}
        onContextMenu={(e) => {
          e.preventDefault()
          press.onContextMenu()
        }}
        aria-label={`Move ${count === 1 ? 'the one' : `all ${count}`} in ${label} to ${next.to.label} for today (hold for other periods)`}
        title={`${next.opened ? move.word : `To ${next.to.label}`} \u00b7 hold for other periods`}
        className={cn(
          'touch-manipulation select-none [-webkit-touch-callout:none]',
          variant === 'card' &&
            'text-muted-foreground hover:bg-foreground/5 hover:text-foreground inline-flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium transition-colors',
          className,
        )}
      >
        <ClockArrowDown className="size-3.5" strokeWidth={2.5} />
        <SweepWord
          to={next.to.label}
          opened={next.opened}
          className={variant === 'header' ? 'hidden sm:inline' : undefined}
        />
      </button>
    </NextPeriodMenu>
  )
}

/**
 * The sweep's word. To the next period to open, "Next period". Into one
 * already open (RULE RM-MOVE-SWEEP) it names where it goes, short where
 * room is short: "→ Evening" on the card's actions line under its header and
 * on a /reminders period header, where the full words pushed the line onto
 * two at a 402 phone with the app's 119% text; "Next period · Evening" only
 * where the card's header row holds it (`@xl`, the header's own container,
 * `SlotPagerHeader`'s inline place). The full words are always in the
 * button's accessible name and title.
 */
function SweepWord({ to, opened, className }: { to: string; opened: boolean; className?: string }) {
  if (!opened) return <span className={className}>Next period</span>
  return (
    <span className={className}>
      <span className="@xl:hidden">{`\u2192 ${to}`}</span>
      <span className="hidden @xl:inline">{`Next period \u00b7 ${to}`}</span>
    </span>
  )
}
