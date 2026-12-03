'use client'

import { useEffect, useRef, useState } from 'react'
import type { TimeSlot } from '@/lib/time-slot-assign'

/**
 * The user's time slots for a menu or picker: the caller's own when it has
 * them, else fetched when the menu opens and kept for the session.
 *
 * Not `useTimeSlots`: every task row mounts its own `SnoozeMenu`, and that
 * hook fetches on mount — one request per row, for a menu most rows never
 * open. Here nothing is fetched until a menu opens; the first open shows the
 * slots as soon as they arrive, and every later one starts from the cache
 * while it refreshes (slots are rarely edited, but they can be).
 *
 * `known` (2026-12-01): the dashboard has the periods loaded already, so its
 * menus draw them at once and fetch nothing. Before, on a slow phone
 * connection the hold menu opened with no "Next period" row and no period
 * buttons, and its Custom… picker showed only "Default" (Trent's screenshots,
 * 2026-12-01): the fetch had not answered yet, and its answer was thrown
 * away when the menu closed for the picker. An answer is now kept whenever it
 * lands, unless the component has gone.
 */
let slotCache: TimeSlot[] = []
export function useSlotsWhenOpen(open: boolean, known?: readonly TimeSlot[]): readonly TimeSlot[] {
  const [fetched, setFetched] = useState<TimeSlot[]>(slotCache)
  const hasKnown = (known?.length ?? 0) > 0
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (!open || hasKnown) return
    fetch('/api/time-slots')
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        const fresh = json?.data?.time_slots as TimeSlot[] | undefined
        if (!fresh) return
        slotCache = fresh
        if (mounted.current) setFetched(fresh)
      })
      // A failed fetch keeps whatever was cached: the fixed options still work.
      .catch(() => {})
  }, [open, hasKnown])
  return hasKnown && known ? known : fetched
}
