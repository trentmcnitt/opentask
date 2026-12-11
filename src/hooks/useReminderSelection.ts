'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DeleteQuotasRequest } from '@/components/DeleteQuotasDialog'
import type { DeletedQuota } from '@/hooks/useReminders'
import { slotGroupKey } from '@/lib/reminder-slots'
import { bulkSweep, type StayCounts } from '@/lib/bulk-consider'
import { promptWaiting, type QuotaPrompt } from '@/lib/quota-prompts'
import type { ReminderGroup } from '@/hooks/useReminders'
import type { useSelectionMode } from '@/hooks/useSelectionMode'
import { SLOT_PREVIEW_COUNT, slotShowsEverything } from '@/components/reminders/ReminderSlotGroup'
import type { Task } from '@/types'

/**
 * The rows actually rendered, in DOM order — the universe for range
 * selection — and which of them are selected. Per slot that is the reminders
 * on screen, then the slot's waiting quota prompts (`SlotPromptList`, which
 * draws every one: prompts are never capped), so a Shift-click range runs
 * across the seam exactly as the eye reads it.
 */
export function useRenderedSelection({
  searching,
  searchGroups,
  visibleGroups,
  started,
  isOpen,
  expandedKeys,
  selectedIds,
}: {
  searching: boolean
  searchGroups: ReminderGroup[]
  visibleGroups: ReminderGroup[]
  started: ReminderGroup[]
  isOpen: (key: string) => boolean
  expandedKeys: Set<string>
  selectedIds: Set<number | string>
}) {
  const rendered = useMemo(() => {
    // While searching every match is on screen, so range selection spans all
    // of them rather than the usual open-and-expanded subset (and a search
    // group's prompts are already only the waiting ones).
    if (searching) {
      return searchGroups.map((group) => ({ reminders: group.reminders, prompts: group.prompts }))
    }
    return visibleGroups
      .filter((group) => isOpen(slotGroupKey(group)))
      .map((group) => ({
        // Must mirror ReminderSlotGroup's own slice, or a shift-click range
        // would span rows that are not on screen.
        reminders: slotShowsEverything(
          started.includes(group),
          expandedKeys.has(slotGroupKey(group)),
        )
          ? group.reminders
          : group.reminders.slice(0, SLOT_PREVIEW_COUNT),
        prompts: group.prompts.filter(promptWaiting),
      }))
  }, [searching, searchGroups, visibleGroups, isOpen, expandedKeys, started])
  const orderedIds = useMemo(
    () =>
      rendered.flatMap((g) => [
        ...g.reminders.map((r) => r.id),
        ...g.prompts.map((p) => p.prompt_key),
      ]),
    [rendered],
  )
  const selectedTasks = useMemo(
    () => rendered.flatMap((g) => g.reminders).filter((r) => selectedIds.has(r.id)),
    [rendered, selectedIds],
  )
  const selectedPrompts = useMemo(
    () => rendered.flatMap((g) => g.prompts).filter((p) => selectedIds.has(p.prompt_key)),
    [rendered, selectedIds],
  )
  return { orderedIds, selectedTasks, selectedPrompts }
}

/**
 * The period each selected row is in today (a moved one's new period; null =
 * Anytime), reminders then prompts — what Today's periods are worked
 * out from (`movePeriodsForAll`, the one-day move). Read from `groups`, as
 * the rows themselves don't carry it.
 */
export function useSelectedPeriods(
  groups: ReminderGroup[],
  selectedTasks: Task[],
  selectedPrompts: QuotaPrompt[],
): (ReminderGroup['slot'] | null)[] {
  return useMemo(() => {
    const slotOf = new Map<number | string, ReminderGroup['slot']>()
    for (const g of groups) {
      for (const r of g.reminders) slotOf.set(r.id, g.slot)
      for (const p of g.prompts) slotOf.set(p.prompt_key, g.slot)
    }
    return [
      ...selectedTasks.map((t) => slotOf.get(t.id) ?? null),
      ...selectedPrompts.map((p) => slotOf.get(p.prompt_key) ?? null),
    ]
  }, [groups, selectedTasks, selectedPrompts])
}

/**
 * The surface's verbs, wired to the selection so a row that leaves the screen
 * leaves the selection too, whichever path took it. Escape clears a selection,
 * as it does on the dashboard.
 */
export function useReminderActions({
  selection,
  orderedIds,
  selectedTasks,
  selectedPrompts,
  startedGroups,
  complete,
  completeMany,
  completeGroup,
  considerPrompt,
  didPrompt,
  remove,
}: {
  selection: ReturnType<typeof useSelectionMode<number | string>>
  orderedIds: (number | string)[]
  selectedTasks: Task[]
  selectedPrompts: QuotaPrompt[]
  startedGroups: ReminderGroup[]
  complete: (task: Task) => Promise<void>
  completeMany: (tasks: Task[], prompts?: QuotaPrompt[], stays?: StayCounts) => Promise<void>
  completeGroup: (group: ReminderGroup, picked?: ReadonlySet<number | string>) => Promise<void>
  considerPrompt: (prompt: QuotaPrompt) => Promise<void>
  didPrompt: (prompt: QuotaPrompt) => Promise<void>
  remove: (tasks: Task[], quotas?: DeletedQuota[]) => Promise<void>
}) {
  const { isSelectionMode, toggle, rangeSelect, removeAll, clear, selectedIds } = selection

  useEffect(() => {
    if (!isSelectionMode) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clear()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isSelectionMode, clear])

  /**
   * Add or remove one row. Deliberately `toggle`, where the dashboard's plain
   * desktop click is `selectOnly`: there, a click that replaced the selection
   * costs a click to undo, but here dropping out of selection mode means the
   * NEXT tap considers the thought. Replace-and-exit is a footgun this surface
   * has and the dashboard does not, so every tap in selection mode accumulates.
   */
  const selectRow = useCallback((task: Task) => toggle(task.id), [toggle])
  const rangeSelectRow = useCallback(
    (task: Task) => rangeSelect(task.id, orderedIds),
    [rangeSelect, orderedIds],
  )
  const completeOne = useCallback(
    (task: Task) => {
      removeAll([task.id])
      void complete(task)
    },
    [removeAll, complete],
  )
  // A prompt is selected by its `prompt_key`, never its task id: a daily
  // quota's numbers are separate rows sharing one task.
  const selectPrompt = useCallback((prompt: QuotaPrompt) => toggle(prompt.prompt_key), [toggle])
  const rangeSelectPrompt = useCallback(
    (prompt: QuotaPrompt) => rangeSelect(prompt.prompt_key, orderedIds),
    [rangeSelect, orderedIds],
  )
  // A prompt's own dashed circle and "did it" square act on that one row, and it
  // leaves the selection as it goes — `completeOne`'s rule for a reminder.
  const considerOnePrompt = useCallback(
    (prompt: QuotaPrompt) => {
      removeAll([prompt.prompt_key])
      void considerPrompt(prompt)
    },
    [removeAll, considerPrompt],
  )
  const didOnePrompt = useCallback(
    (prompt: QuotaPrompt) => {
      removeAll([prompt.prompt_key])
      void didPrompt(prompt)
    },
    [removeAll, didPrompt],
  )
  // A High or Urgent reminder stays (RULE REM-BULK-SKIPS-HIGH) unless picked
  // by hand, when it goes along; what the sweep takes leaves the selection.
  const completeSlot = useCallback(
    (group: ReminderGroup) => {
      const sweep = bulkSweep([group], selectedIds)
      removeAll([...sweep.reminders.map((r) => r.id), ...sweep.prompts.map((p) => p.prompt_key)])
      void completeGroup(group, selectedIds)
    },
    [removeAll, completeGroup, selectedIds],
  )
  // Reminders and prompts together: ONE request (bulk/complete when it is a
  // mix), one Undo. Prompts are considered, never +1 — the bar's green
  // button means what every sweep means.
  const considerSelection = useCallback(() => {
    const tasks = selectedTasks
    const prompts = selectedPrompts
    clear()
    void completeMany(tasks, prompts)
  }, [selectedTasks, selectedPrompts, clear, completeMany])
  const considerSoFar = useCallback(() => {
    // Waiting quota prompts are part of "so far" — considered, never +1. High
    // and Urgent reminders stay (RULE REM-BULK-SKIPS-HIGH), but one picked by
    // hand goes along: the pick is not dropped by `clear()`.
    const sweep = bulkSweep(startedGroups, selectedIds)
    clear()
    void completeMany(sweep.reminders, sweep.prompts, sweep.stays)
  }, [startedGroups, selectedIds, clear, completeMany])
  /**
   * DELETE (Trent, 2026-11-12: a prompt row selected, and no Delete — "It's
   * confusing"; "I think we go with one confirmation").
   * - Reminders only: at once, no confirmation (the toast's Undo is the net).
   * - Any quota prompt selected: nothing happens yet — ONE dialog
   *   (`DeleteQuotasDialog`) names every quota behind the selection (two
   *   prompts of one quota are one quota) and says the quota itself goes, not
   *   just today's prompt. Its answers: all of it, the reminders only, or
   *   cancel — which changes nothing and keeps the selection.
   * Either way one request, one undo entry (`remove`).
   */
  const [deleteRequest, setDeleteRequest] = useState<DeleteQuotasRequest | null>(null)
  // RULE REM-DELETE-QUOTA: The Reminders tab's selection bar always
  //   offers Delete. Reminders alone delete at once. With any quota
  //   prompt selected, ONE dialog names each quota (two prompts of one
  //   quota are one) and says the quota itself is deleted: all of it,
  //   the reminders only, or cancel, which keeps the selection. One
  //   request and one undo entry either way.
  // Why: A prompt row is today's nudge; deleting from it deletes the quota for every day,
  //   which the row does not say.
  // Ruling: Trent 2026-11-12: "It's confusing." and "I think we go with one
  //   confirmation."
  const deleteSelection = useCallback(() => {
    if (selectedPrompts.length === 0) {
      const tasks = selectedTasks
      clear()
      void remove(tasks)
      return
    }
    const quotas = new Map<number, DeletedQuota>()
    for (const p of selectedPrompts)
      if (!quotas.has(p.task_id)) quotas.set(p.task_id, { id: p.task_id, title: p.title })
    setDeleteRequest({ reminders: selectedTasks, quotas: [...quotas.values()] })
  }, [selectedTasks, selectedPrompts, clear, remove])
  const cancelDelete = useCallback(() => setDeleteRequest(null), [])
  const confirmDelete = useCallback(
    (scope: 'all' | 'reminders') => {
      const request = deleteRequest
      setDeleteRequest(null)
      if (!request) return
      if (scope === 'all') {
        clear()
        void remove(request.reminders, request.quotas)
      } else {
        // The quotas stay, and stay selected.
        removeAll(request.reminders.map((t) => t.id))
        void remove(request.reminders)
      }
    },
    [deleteRequest, clear, removeAll, remove],
  )
  // The details editor's verbs: the reminder(s) it holds, whether or not
  // they are the selection.
  const considerMany = useCallback(
    (tasks: Task[]) => {
      removeAll(tasks.map((t) => t.id))
      void completeMany(tasks)
    },
    [removeAll, completeMany],
  )
  const deleteMany = useCallback(
    (tasks: Task[]) => {
      removeAll(tasks.map((t) => t.id))
      void remove(tasks)
    },
    [removeAll, remove],
  )

  return {
    isSelectionMode,
    selectRow,
    rangeSelectRow,
    selectPrompt,
    rangeSelectPrompt,
    considerPrompt: considerOnePrompt,
    didPrompt: didOnePrompt,
    complete: completeOne,
    completeGroup: completeSlot,
    considerSelection,
    considerSoFar,
    deleteSelection,
    deleteRequest,
    confirmDelete,
    cancelDelete,
    considerMany,
    deleteMany,
  }
}
