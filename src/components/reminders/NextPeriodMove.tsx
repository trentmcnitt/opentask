'use client'

import { useState, type ReactNode } from 'react'
import { OptionMenu } from '@/components/OptionMenu'
import type { BarPress } from '@/components/SelectionBarShell'
import { useDayStart } from '@/components/PreferencesProvider'
import { useSimpleLongPress } from '@/hooks/useLongPress'
import { movePeriodsForAll, nextPeriodForAll } from '@/lib/reminder-move'
import { formatClockTime } from '@/lib/time-utils'
import type { TimeSlot } from '@/lib/time-slot-assign'

/**
 * NEXT PERIOD (RULE RM-MOVE-NEXT, `src/lib/reminder-move.ts`; Trent,
 * 2026-12-04): the one-day move's button. A tap moves to the next period, a
 * hold or a right-click opens the menu of every period of today the items can
 * go to (titled "Today", as the move's menu always was). The press timing is
 * the row buttons' (`useSimpleLongPress`, 400 ms, a move past 10 px abandons).
 *
 * Used by the reminders select bar's verb (`ReminderSelectionBar`), on
 * /reminders and the dashboard's Reminders card.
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
