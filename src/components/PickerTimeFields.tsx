'use client'

import { Button } from '@/components/ui/button'
import { NumberBox } from '@/components/quick-panel/NumberBox'
import { PeriodRowForFields } from '@/components/PeriodChipRow'
import type { TimeSlot } from '@/lib/time-slot-assign'

/**
 * Two digits at whatever size the text is (the iOS app runs at 119%): text
 * fields with the numeric keypad (`inputMode`), no number spinners — a spinner
 * in a fixed `w-14` with `px-3` cut "00" to "0" at 375 (Trent, 2026-10-30) —
 * and the width in `ch` of the field's own font. The fields are `NumberBox`
 * (2026-12-01): empty while typing, select-all on focus, an empty or
 * out-of-range value goes back on blur. They clamped on every keystroke
 * before, so an emptied box became "1" or "00" before the next digit landed.
 */
const TIME_FIELD = 'w-[calc(2ch+1.25rem)] px-2 text-sm'

/**
 * A custom picker's time: 12-hour hour and minute fields with an AM/PM
 * toggle, and under them the user's periods and the Default task time
 * (`PeriodChipRow`, 2026-10-30). The picker owns the values.
 */
export function PickerTimeFields({
  hour12,
  minute,
  period,
  slots,
  defaultTime,
  onSet,
}: {
  hour12: number
  minute: number
  period: 'AM' | 'PM'
  slots: readonly TimeSlot[]
  defaultTime: string
  onSet: (hour12: number, minute: number, period: 'AM' | 'PM') => void
}) {
  return (
    <>
      <div className="flex items-center gap-2">
        <label className="text-muted-foreground text-xs">Time:</label>
        <NumberBox
          value={hour12}
          min={1}
          max={12}
          onChange={(h) => onSet(h, minute, period)}
          label="Hour"
          className={TIME_FIELD}
        />
        <span className="text-muted-foreground text-sm">:</span>
        <NumberBox
          value={minute}
          min={0}
          max={59}
          pad={2}
          onChange={(m) => onSet(hour12, m, period)}
          label="Minute"
          className={TIME_FIELD}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 w-12 text-xs font-medium"
          onClick={() => onSet(hour12, minute, period === 'AM' ? 'PM' : 'AM')}
          aria-label={`Toggle AM/PM, currently ${period}`}
        >
          {period}
        </Button>
      </div>
      <PeriodRowForFields
        slots={slots}
        hour12={hour12}
        minute={minute}
        period={period}
        defaultTime={defaultTime}
        onSet={onSet}
      />
    </>
  )
}
