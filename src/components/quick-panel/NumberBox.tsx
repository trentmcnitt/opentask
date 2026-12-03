'use client'

import { useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'

/**
 * THE NUMBER FIELD — one control for every small whole-number box: a time's
 * hour and minute (the Defer until… / Set target picker and the editor's date
 * picker through `PickerTimeFields`, every-time mode's "Exact time…") and
 * every-time mode's counts ("every [2] weeks", "After [6] times").
 *
 * It never fights the typing (2026-12-01, Trent: "if you select the value in
 * the field and press Backspace, it doesn't let it be empty… I have to
 * double-tap whatever value is on there… and then type in the single-digit
 * number"; the custom picker's fields clamped on every keystroke, so an
 * emptied box became "1" or "00" before the next digit landed):
 *
 * - FOCUS selects the whole value, so a tap and then a digit replaces it.
 * - WHILE FOCUSED the text is the box's own: it may be empty, or hold a
 *   number out of range on its way to one in range ("1" on the way to "12").
 *   A value in range is passed on as it is typed, so a button pressed while
 *   the box still has focus acts on what is shown.
 * - BLUR or ENTER commits: a value in range stays; an empty or out-of-range
 *   box goes back to the value it had when it was focused.
 */
export function NumberBox({
  value,
  min,
  max,
  onChange,
  label,
  disabled = false,
  dirty = false,
  pad = 0,
  className,
}: {
  value: number
  min: number
  max: number
  onChange: (n: number) => void
  label: string
  disabled?: boolean
  dirty?: boolean
  /** Zero-pad to this many digits when not being typed in (a minute: 2). */
  pad?: number
  className?: string
}) {
  const shown = String(value).padStart(pad, '0')
  const [text, setText] = useState<string | null>(null)
  // The value when the box was focused: what an empty or out-of-range box
  // goes back to on blur.
  const before = useRef(value)
  // The tap that focused the box: its mouseup would collapse the selection
  // that focus just made, so that one is cancelled.
  const selecting = useRef(false)
  const inRange = (n: number) => !Number.isNaN(n) && n >= min && n <= max
  return (
    <Input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      enterKeyHint="done"
      value={text ?? shown}
      disabled={disabled}
      aria-label={label}
      onFocus={(e) => {
        before.current = value
        setText(shown)
        selecting.current = true
        e.currentTarget.select()
      }}
      onMouseUp={(e) => {
        if (selecting.current) e.preventDefault()
        selecting.current = false
      }}
      onChange={(e) => {
        selecting.current = false
        const raw = e.target.value.replace(/\D/g, '').slice(0, 3)
        setText(raw)
        const n = parseInt(raw)
        if (inRange(n)) onChange(n)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      onBlur={() => {
        selecting.current = false
        const n = parseInt(text ?? '')
        const kept = inRange(n) ? n : before.current
        if (kept !== value) onChange(kept)
        setText(null)
      }}
      className={cn('h-8 px-1 text-center', dirty && 'font-medium text-blue-500', className)}
    />
  )
}
