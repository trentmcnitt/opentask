'use client'

import { useState, type ReactNode } from 'react'
import { ClockArrowDown } from 'lucide-react'
import { OptionMenu } from '@/components/OptionMenu'
import type { BarPress } from '@/components/SelectionBarShell'
import { useDayStart } from '@/components/PreferencesProvider'
import { useSimpleLongPress } from '@/hooks/useLongPress'
import { movePeriodsForAll, nextPeriodForAll, periodSweep } from '@/lib/reminder-move'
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
 * Used by the reminders select bar's verb (`ReminderSelectionBar`), on
 * /reminders and the dashboard's Reminders card, and by the period sweep
 * (`NextPeriodSweep`, RULE RM-MOVE-SWEEP) on the card's actions line and each
 * /reminders period header.
 */

/** The button's word. */
export const NEXT_PERIOD_WORD = 'Next period'

/**
 * The tap and hold of a Next period button, and its menu's state. `currents`:
 * where each item is now. The tap works the next period out when it lands; with
 * none left today it opens the menu instead.
 */
export function useNextPeriodMove({
  currents,
  timeSlots,
  timezone,
  onMove,
}: {
  currents: readonly (TimeSlot | null)[]
  timeSlots: readonly TimeSlot[]
  timezone: string
  onMove: (to: TimeSlot) => void
}) {
  const dayStart = useDayStart()
  const [openedAt, setOpenedAt] = useState<Date | null>(null)
  const openMenu = () => setOpenedAt(new Date())
  const tap = () => {
    const next = nextPeriodForAll(currents, timeSlots, new Date(), timezone, dayStart)
    if (next) onMove(next)
    else openMenu()
  }
  const long = useSimpleLongPress({ onLongPress: openMenu, onShortPress: tap })
  const press: BarPress = { ...long, onContextMenu: openMenu }
  const periods = openedAt
    ? movePeriodsForAll(currents, timeSlots, openedAt, timezone, dayStart)
    : []
  return {
    press,
    /** The next period now; null with none left today. */
    next: nextPeriodForAll(currents, timeSlots, new Date(), timezone, dayStart),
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
 * request and one Undo (`onMove`). Not drawn with no later period left
 * today. `variant`: the card's actions line (`PagerSweep`'s look, with its
 * word) or a /reminders period header (the header sweeps' look, the word
 * from `sm` up).
 */
export function NextPeriodSweep<T, P extends { considered: boolean; done: boolean }>({
  group,
  label,
  timeSlots,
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
  timezone: string
  /** Move these, for today, to `to`: one request, one Undo. */
  onMove: (reminders: T[], prompts: P[], to: TimeSlot) => void
  variant: 'card' | 'header'
  className?: string
}) {
  const dayStart = useDayStart()
  const sweep = periodSweep(group, timeSlots, new Date(), timezone, dayStart)
  const move = useNextPeriodMove({
    currents: [group.slot],
    timeSlots,
    timezone,
    onMove: (to) => {
      // What waits at the moment of the press, not of the last render.
      const now = periodSweep(group, timeSlots, new Date(), timezone, dayStart)
      if (now) onMove(now.reminders, now.prompts, to)
    },
  })
  if (!sweep) return null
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
        aria-label={`Move ${count === 1 ? 'the one' : `all ${count}`} in ${label} to ${sweep.to.label} for today (hold for other periods)`}
        title={`To ${sweep.to.label} \u00b7 hold for other periods`}
        className={cn(
          'touch-manipulation select-none [-webkit-touch-callout:none]',
          variant === 'card' &&
            'text-muted-foreground hover:bg-foreground/5 hover:text-foreground inline-flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium transition-colors',
          className,
        )}
      >
        <ClockArrowDown className="size-3.5" strokeWidth={2.5} />
        <span className={variant === 'header' ? 'hidden sm:inline' : undefined}>
          {NEXT_PERIOD_WORD}
        </span>
      </button>
    </NextPeriodMenu>
  )
}
