'use client'

import { targetArrived } from '@/lib/task-counts'
import { BarHorizonControl, SelectionDetailLines } from '@/components/SelectionDetail'
import { requestShowInList } from '@/lib/show-in-list'
import type { HorizonValue } from '@/lib/task-segments'
import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { Check, FileText, Trash2 } from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { UnsavedChangesDialog } from '@/components/UnsavedChangesDialog'
import { QuickActionPanel, type QuickActionPanelChanges } from '@/components/QuickActionPanel'
import { useTimezone } from '@/hooks/useTimezone'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useEditorHost } from '@/hooks/useEditorHost'
import { formatBulkRecurrence } from '@/lib/format-rrule'
import { taskWord } from '@/lib/utils'
import { DirtyCard } from '@/components/DirtyCard'
import { BarAction, SelectionBarShell, type TitleSave } from '@/components/SelectionBarShell'
import { DeckVerb, MoreVerb, TargetVerb } from '@/components/SelectionBarVerbs'
import { shareTasks } from '@/lib/share-task'
import { SelectionMoveConfirm, useSelectionMoveConfirm } from '@/components/SelectionMoveConfirm'
import { planSelectionMove, selectionMoveIds } from '@/lib/defer-selection'
import type { Task, Project } from '@/types'

interface SnoozeCategories {
  overdue: Task[]
  notYetDue: Task[]
}

/**
 * A RELATIVE date change (+1h) on several tasks: which are over target
 * (moved) and which not yet (opt-in, the checkbox). Done tasks are left out.
 * P3/P4 (High/Urgent) tasks ARE included — the user deliberately picked these
 * tasks, so hiding high/urgent ones from the confirmation would be misleading.
 *
 * An ABSOLUTE date change goes through the selection-move confirmation
 * instead (RULE SEL-MOVE-ASK, Trent 2026-12-09) — see `handlePanelSaveAll`.
 */
function categorizeTasksForSnooze(tasks: Task[]): SnoozeCategories {
  const now = new Date()
  const overdue: Task[] = []
  const notYetDue: Task[] = []
  for (const task of tasks) {
    if (task.done || !task.due_at) continue
    if (targetArrived(task.due_at, now)) overdue.push(task)
    else notYetDue.push(task)
  }
  return { overdue, notYetDue }
}

interface SelectionActionSheetProps {
  selectedCount: number
  /** The actual selected tasks (for showing their due dates in QuickActionPanel) */
  selectedTasks: Task[]
  /** Complete selection (bulk done via the floating action bar) */
  onDone: () => void
  /** Delete the full selection (floating action bar + panel trash button) */
  onDelete: () => void
  /**
   * Persist a batch of changes from the QuickActionPanel.
   *
   * The shape matches `QuickActionPanelChanges` from the panel. For multi-task
   * selections, the panel emits additive label diffs and optional
   * `delta_minutes` for relative snoozes; for single-task selections, it emits
   * an absolute `due_at` and a full `labels` list. The parent is responsible
   * for routing this through `saveQuickPanelChanges` (or an equivalent shared
   * utility) and showing the success toast / bumping undo / refreshing tasks.
   *
   * `dateTaskIds`, when provided, scopes the date portion of the change to a
   * subset of the selection (used when the confirmation dialog opts some tasks
   * out of the snooze). Non-date fields always apply to every selected task.
   *
   * Rejects (after reporting the failure) when the save fails: the sheet then
   * stays open with the staged edits and the selection is kept.
   */
  onSaveAll: (changes: QuickActionPanelChanges, dateTaskIds?: number[]) => Promise<void>
  onClear: () => void
  /**
   * Skip until (task queue PR 4): skip the selection's repeating tasks past
   * this occurrence (`until` null) or to a day. The host does the request and
   * the toast, and rejects on a failure (the sheet and selection then stay).
   */
  onSkipUntil?: (ids: number[], until: string | null) => Promise<void>
  /** Called when user wants to navigate to task detail (single task only) */
  onNavigateToDetail?: (taskId: number) => void
  /** Target: move the selection's targets to this instant (the T1 menu). */
  onTarget?: (until: string) => void
  /** Deck: put the selection on deck for a day (null: take it off). */
  onDeck?: (day: string | null) => void
  /** Available projects for project picker (enables inline project selection) */
  projects?: Project[]
  /** Ref populated with openSheet function for external triggering (e.g., Cmd+S shortcut) */
  sheetOpenRef?: React.MutableRefObject<(() => void) | null>
  /**
   * Started by Select All (`useSelectionMode`'s `sticky`): the selection
   * stays through an action that would otherwise end it (the horizon).
   */
  sticky?: boolean
}

export function SelectionActionSheet({
  selectedCount,
  selectedTasks,
  onDone,
  onDelete,
  onSaveAll,
  onClear,
  onSkipUntil,
  onNavigateToDetail,
  onTarget,
  onDeck,
  projects,
  sheetOpenRef,
  sticky = false,
}: SelectionActionSheetProps) {
  const timezone = useTimezone()
  const [sheetOpen, setSheetOpen] = useState(false)
  const isMobile = useIsMobile()

  // Staged changes from the most recent QuickActionPanel.onSaveAll call. The
  // panel collects and emits the full change set in a single callback; we hold
  // onto it here only long enough to run the multi-task snooze confirmation
  // dialog before forwarding to the parent.
  const pendingChangesRef = useRef<QuickActionPanelChanges | null>(null)

  // Compute bulk recurrence summary for display
  const recurrenceSummary = useMemo(() => {
    return formatBulkRecurrence(selectedTasks)
  }, [selectedTasks])

  // Dirty state from QuickActionPanel: `isDirty` locks the sheet's drag (no
  // stripe in a dialog or sheet: see DirtyCard); the dismiss guard reads `dirtyRef`, which is current the
  // moment the panel reports (see useEditorHost for why state is not enough).
  // `saveRef`/`commit` let the unsaved-changes dialog's Save run the panel's
  // own save without duplicating its change-collection logic.
  const {
    isDirty: isPanelDirty,
    dirtyRef,
    onDirtyChange,
    saveRef: panelSaveRef,
    commit,
  } = useEditorHost()
  const [showCloseConfirm, setShowCloseConfirm] = useState(false)

  // The relative (+1h) confirmation: open when snoozeCategories is non-null.
  const [includeNotYetDue, setIncludeNotYetDue] = useState(false)
  const [snoozeCategories, setSnoozeCategories] = useState<SnoozeCategories | null>(null)
  // An absolute date's confirmation (RULE SEL-MOVE-ASK).
  const moveConfirm = useSelectionMoveConfirm()

  const clearPendingState = useCallback(() => {
    pendingChangesRef.current = null
  }, [])

  const openSheet = useCallback(() => {
    clearPendingState()
    setShowCloseConfirm(false)
    setSheetOpen(true)
  }, [clearPendingState])

  // Expose openSheet to parent via ref for external triggering (e.g., Cmd+S shortcut)
  useEffect(() => {
    if (sheetOpenRef) {
      sheetOpenRef.current = openSheet
      return () => {
        sheetOpenRef.current = null
      }
    }
  }, [sheetOpenRef, openSheet])

  // Execute save: forward the staged changes to the parent, then close the
  // sheet and exit selection mode.
  //
  // The close and clear wait for the save: a save the parent refuses rejects
  // (the parent has already toasted the reason), which leaves the sheet open,
  // the selection intact and — on the panel's own Save — the staged edits in
  // place for a retry. Closing first used to drop all three on a failure.
  //
  // `dateTaskIds` scopes the date portion of the change to a subset of the
  // selection — used when the confirmation dialog opts some tasks out of the
  // snooze. Non-date changes always apply to the full selection.
  const executeSave = useCallback(
    async (dateTaskIds?: number[]) => {
      const changes = pendingChangesRef.current
      pendingChangesRef.current = null
      if (changes) {
        // If the user opted all tasks out of a date-only change, strip the date
        // fields and save the rest (if anything remains).
        const hasDateField = 'due_at' in changes || 'delta_minutes' in changes
        if (hasDateField && dateTaskIds && dateTaskIds.length === 0) {
          const { due_at: _d, delta_minutes: _dm, ...rest } = changes
          void _d
          void _dm
          if (Object.keys(rest).length > 0) {
            await onSaveAll(rest)
          }
        } else {
          await onSaveAll(changes, dateTaskIds)
        }
      }
      setSheetOpen(false)
      onClear() // Exit selection mode
    },
    [onSaveAll, onClear],
  )

  // The QuickActionPanel collects and emits the full change set in a single
  // `onSaveAll` callback. A date change on several tasks is checked first:
  //
  // - ABSOLUTE (a time picked): the selection-move plan (RULE SEL-MOVE-ASK,
  //   Trent 2026-12-09: "whenever" a selection would move a target that
  //   hasn't come yet). Every dated task takes the time, earlier or later;
  //   when an upcoming target would move, the confirmation asks (Move N /
  //   Move N past only / Cancel). Undated tasks stay OPT-IN, as before: with
  //   any in the selection the same confirmation opens, with an unticked
  //   "Include N tasks with no due date". The date goes to the answer's tasks
  //   only (`dateTaskIds`) — the other fields to every task. A no-op is not
  //   sent the date.
  // - RELATIVE (+1h): the tasks not yet over target are opt-in (the checkbox).
  const handlePanelSaveAll = useCallback(
    async (changes: QuickActionPanelChanges) => {
      pendingChangesRef.current = changes

      const hasAbsoluteDate = changes.due_at !== undefined && changes.due_at !== null
      const hasRelativeDate = changes.delta_minutes !== undefined

      // Single-task selections skip the dialog — there's no edge case to
      // confirm when there's only one task. The user's explicit tap on "+1h"
      // or a preset is unambiguous.
      if (!(hasAbsoluteDate || hasRelativeDate) || selectedCount <= 1) {
        await executeSave()
        return
      }

      if (hasAbsoluteDate) {
        const open = selectedTasks.filter((t) => !t.done)
        // Undated tasks are opt-in here, as they always were (the editor's
        // deliberate opt-out; only a Target pick gives them a first target):
        // the plan covers the dated ones, the box adds the rest.
        const undated = open.filter((t) => !t.due_at).map((t) => t.id)
        const plan = planSelectionMove(
          open.filter((t) => t.due_at),
          'target',
          changes.due_at as string,
          new Date(),
        )
        if (!plan.ask && undated.length === 0) {
          await executeSave(selectionMoveIds(plan, 'all'))
          return
        }
        moveConfirm.ask(
          plan,
          // The panel already handed its changes over (and reset); a failure
          // here is toasted by the parent, and the sheet and selection stay.
          (scope, optedIn) =>
            void executeSave([...selectionMoveIds(plan, scope), ...(optedIn ? undated : [])]).catch(
              () => {},
            ),
          () => {
            pendingChangesRef.current = null
          },
          undated.length > 0
            ? {
                label: `Include ${undated.length} ${taskWord(undated.length)} with no due date`,
                count: undated.length,
              }
            : undefined,
        )
        return
      }

      const categories = categorizeTasksForSnooze(selectedTasks)
      if (categories.notYetDue.length > 0) {
        setSnoozeCategories(categories)
        setIncludeNotYetDue(false)
        return
      }

      await executeSave()
    },
    [selectedCount, selectedTasks, executeSave, moveConfirm],
  )

  // Cancel button: discard changes, close, keep selection
  const handleCancel = useCallback(() => {
    clearPendingState()
    setSheetOpen(false)
    // Keep selection mode active (don't call onClear)
  }, [clearPendingState])

  const handleDelete = useCallback(() => {
    onDelete()
    setSheetOpen(false)
    onClear() // Exit selection mode
  }, [onDelete, onClear])

  // On dismiss without explicit save/cancel: intercept when dirty to show confirmation
  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open && dirtyRef.current) {
        setShowCloseConfirm(true)
      } else {
        if (!open) clearPendingState()
        setSheetOpen(open)
      }
    },
    [clearPendingState, dirtyRef],
  )

  const handleDiscardAndClose = useCallback(() => {
    setShowCloseConfirm(false)
    clearPendingState()
    setSheetOpen(false)
    // Keep selection mode active (matches Cancel behavior)
  }, [clearPendingState])

  // The unsaved-changes dialog's Save runs the panel's save (published through
  // `panelSaveRef`). It does not reject: a failed save keeps the sheet open
  // with its edits, and either way the confirmation closes.
  const handleSaveAndClose = useCallback(async () => {
    await commit()
    setShowCloseConfirm(false)
  }, [commit])

  // The relative confirmation: the over-target tasks, and the not-yet-due ones
  // when ticked.
  const handleSnoozeConfirm = useCallback(() => {
    const categories = snoozeCategories
    if (!categories) return
    const snoozeIds = categories.overdue.map((t) => t.id)
    if (includeNotYetDue) snoozeIds.push(...categories.notYetDue.map((t) => t.id))
    setSnoozeCategories(null)
    // The panel already handed its changes over (and reset) before this dialog
    // opened; a failure here is toasted by the parent, and the sheet and
    // selection stay so the user can try again.
    executeSave(snoozeIds).catch(() => {})
  }, [snoozeCategories, includeNotYetDue, executeSave])

  const handleSnoozeCancelConfirm = useCallback(() => {
    setSnoozeCategories(null)
    pendingChangesRef.current = null
  }, [])

  // Navigate to task detail (single task only)
  const handleNavigateToDetail = useCallback(() => {
    if (selectedCount === 1 && selectedTasks[0] && onNavigateToDetail) {
      onNavigateToDetail(selectedTasks[0].id)
    }
  }, [selectedCount, selectedTasks, onNavigateToDetail])

  if (selectedCount === 0) return null

  // Details (the bar's button, the panel's link, a double-click on the bar)
  // exists only for a single selection.
  const openDetails = selectedCount === 1 && onNavigateToDetail ? handleNavigateToDetail : undefined

  // Modal title: show task title for single task, count for multiple
  const modalTitle =
    selectedCount === 1 && selectedTasks[0]
      ? selectedTasks[0].title
      : `Details · ${selectedCount} tasks`

  const panelContent = (
    <DirtyCard dirty={isPanelDirty} flat className="space-y-3">
      <QuickActionPanel
        task={null}
        selectedTasks={selectedTasks}
        selectedCount={selectedCount}
        timezone={timezone}
        mode="sheet"
        onSaveAll={handlePanelSaveAll}
        onSave={() => {
          /* handlePanelSaveAll already closed the sheet (or opened the
             confirmation dialog); no further work needed here. */
        }}
        onCancel={handleCancel}
        saveRef={panelSaveRef}
        recurrenceSummary={recurrenceSummary}
        onDelete={handleDelete}
        onNavigateToDetail={openDetails}
        projects={projects}
        onDirtyChange={onDirtyChange}
      />
    </DirtyCard>
  )

  return (
    <>
      {/* The floating action bar. The shell owns the pill, the count, Clear and
          the double-click guard, the same object as Reminders' and Quotas' bars
          (it was a hand copy of it). A double-click that lands on the bar — the
          second click of a double-click on a row near the bottom, whose first
          click summoned the bar over it — opens Details when one task is
          selected, instead of pressing whichever verb it hit. */}
      <ListSelectionBar
        selectedTasks={selectedTasks}
        timezone={timezone}
        onDone={onDone}
        onTarget={onTarget}
        onDeck={onDeck}
        onDetails={openDetails ?? openSheet}
        onDoubleClickIntent={openDetails}
        onDelete={handleDelete}
        onSkipUntil={onSkipUntil}
        onRemoveTargets={(ids) => {
          void onSaveAll({ due_at: null }, ids)
            .then(onClear)
            // The parent has already toasted why; the selection stays.
            .catch(() => undefined)
        }}
        // Heads up (2026-11-02, ⋯ More): one save for the selection — the
        // server keeps a reminder's or a quota's on. The parent toasts, with
        // Undo; out after it unless Select All started it.
        onHeadsUp={(_ids, on) =>
          void onSaveAll({ heads_up: on })
            .then(() => {
              if (!sticky) onClear()
            })
            .catch(() => undefined)
        }
        // One action, then out — unless Select All started it (`sticky`,
        // Trent 2026-10-30). The parent toasts, with Undo.
        onHorizon={(horizon) =>
          void onSaveAll({ horizon })
            .then(() => {
              if (!sticky) onClear()
            })
            .catch(() => undefined)
        }
        // The title, edited in place (2026-11-18): one save, one Undo. It
        // never ends the selection — rename, then Done, is the natural order.
        onTitleSave={(title) => onSaveAll({ title })}
        onShowInList={(id) => {
          requestShowInList(id)
          onClear()
        }}
        onClear={onClear}
      />

      {/* Mobile: bottom sheet */}
      {isMobile ? (
        <Sheet open={sheetOpen} onOpenChange={handleOpenChange}>
          {/* Bounded and scrollable: see QuickActionPopover's sheet. */}
          <SheetContent
            side="bottom"
            className="max-h-[92dvh] overflow-y-auto rounded-t-2xl"
            showCloseButton
            draggable={!isPanelDirty}
          >
            <SheetHeader>
              <SheetTitle className="truncate">{modalTitle}</SheetTitle>
              <SheetDescription className="sr-only">
                Adjust date, priority, and other settings for selected tasks
              </SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-4">{panelContent}</div>
            <div className="h-6 sm:hidden" />
          </SheetContent>
        </Sheet>
      ) : (
        /* Desktop: centered dialog */
        <Dialog open={sheetOpen} onOpenChange={handleOpenChange}>
          <DialogContent className="w-[28rem] max-w-[calc(100%-2rem)] p-4">
            <DialogHeader>
              {/* `pr-6` keeps a long title's ellipsis clear of the close (X) button. */}
              <DialogTitle className="truncate pr-6">{modalTitle}</DialogTitle>
              <DialogDescription className="sr-only">
                Adjust date, priority, and other settings for selected tasks
              </DialogDescription>
            </DialogHeader>
            <div className="min-w-0">{panelContent}</div>
          </DialogContent>
        </Dialog>
      )}

      <UnsavedChangesDialog
        open={showCloseConfirm}
        onOpenChange={setShowCloseConfirm}
        onDiscard={handleDiscardAndClose}
        onSave={handleSaveAndClose}
      />

      <AlertDialog
        open={snoozeCategories !== null}
        onOpenChange={(open) => {
          if (!open) setSnoozeCategories(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm date change</AlertDialogTitle>
            <AlertDialogDescription>
              {snoozeCategories &&
                `${snoozeCategories.overdue.length} ${taskWord(snoozeCategories.overdue.length)} will be deferred.`}
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-3 py-2">
            {snoozeCategories && snoozeCategories.notYetDue.length > 0 && (
              <label className="flex cursor-pointer items-center gap-3">
                <Checkbox
                  checked={includeNotYetDue}
                  onCheckedChange={(checked) => setIncludeNotYetDue(checked === true)}
                />
                <span className="text-sm">
                  Include {snoozeCategories.notYetDue.length}{' '}
                  {taskWord(snoozeCategories.notYetDue.length)} not yet due
                </span>
              </label>
            )}
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleSnoozeCancelConfirm}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleSnoozeConfirm}>
              {(() => {
                const cats = snoozeCategories
                if (!cats) return 'Apply'
                const count = cats.overdue.length + (includeNotYetDue ? cats.notYetDue.length : 0)
                return `Apply to ${count} ${taskWord(count)}`
              })()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SelectionMoveConfirm
        request={moveConfirm.request}
        timezone={timezone}
        onChoose={moveConfirm.choose}
        onCancel={moveConfirm.cancel}
      />
    </>
  )
}

/**
 * The list's U1 bar (Trent, 2026-10-30): Done · Target · Deck · Details ·
 * Delete, and More as the "⋯" beside Cancel. Delete is a verb of its own, never under More ("It's too
 * common to bury it"). Details opens the one task, or the bulk editor for
 * several (the old More sheet, retitled). More holds Skip until… and Remove
 * target.
 */
function ListSelectionBar({
  selectedTasks,
  timezone,
  onDone,
  onTarget,
  onDeck,
  onDetails,
  onDoubleClickIntent,
  onDelete,
  onSkipUntil,
  onRemoveTargets,
  onHeadsUp,
  onHorizon,
  onShowInList,
  onTitleSave,
  onClear,
}: {
  onTitleSave: TitleSave
  selectedTasks: Task[]
  timezone: string
  onDone: () => void
  onTarget?: (until: string) => void
  onDeck?: (day: string | null) => void
  onDetails: () => void
  onDoubleClickIntent?: () => void
  onDelete: () => void
  onSkipUntil?: (ids: number[], until: string | null) => Promise<void>
  onRemoveTargets: (ids: number[]) => void
  onHeadsUp: (ids: number[], on: boolean) => void
  onHorizon: (horizon: HorizonValue | null) => void
  onShowInList: (id: number) => void
  onClear: () => void
}) {
  const count = selectedTasks.length
  const one = count === 1 ? selectedTasks[0] : null
  return (
    <SelectionBarShell
      count={count}
      onClear={onClear}
      onDoubleClickIntent={onDoubleClickIntent}
      // One task: its details on the bar; several: the horizon beside ⋯
      // (`SelectionDetail.tsx`, 2026-10-30).
      title={one?.title}
      onTitleSave={onTitleSave}
      detail={
        one && (
          <SelectionDetailLines
            task={one}
            timezone={timezone}
            onHorizon={onHorizon}
            onOpen={onDetails}
            onShowInList={() => onShowInList(one.id)}
          />
        )
      }
      aside={!one && <BarHorizonControl tasks={selectedTasks} onChange={onHorizon} />}
      onShare={() => shareTasks(selectedTasks, timezone)}
      more={
        <MoreVerb
          selectedTasks={selectedTasks}
          timezone={timezone}
          onSkipUntil={
            onSkipUntil &&
            (async (ids, until) => {
              await onSkipUntil(ids, until)
              onClear()
            })
          }
          onRemoveTargets={onRemoveTargets}
          onHeadsUp={onHeadsUp}
        />
      }
    >
      <BarAction tone="done" icon={<Check />} label="Done" onClick={onDone} />
      {onTarget && (
        <TargetVerb
          count={count}
          targets={selectedTasks.map((t) => t.due_at)}
          onTarget={onTarget}
        />
      )}
      {onDeck && <DeckVerb timezone={timezone} onDeck={onDeck} />}
      <BarAction icon={<FileText />} label="Details" onClick={onDetails} data-bar-details />
      <BarAction
        tone="danger"
        icon={<Trash2 />}
        label="Delete"
        onClick={onDelete}
        ariaLabel={`Delete ${count} ${taskWord(count)}`}
      />
    </SelectionBarShell>
  )
}
