'use client'

import { useState } from 'react'
import {
  Clock3,
  Copy,
  Eye,
  EyeOff,
  Image as ImageIcon,
  MoreHorizontal,
  SkipForward,
  XCircle,
} from 'lucide-react'
import { BarAction } from '@/components/SelectionBarShell'
import { SnoozeMenu } from '@/components/SnoozeMenu'
import { DeckMenu } from '@/components/OnDeckButton'
import { OnDeckIcon } from '@/components/icons/OnDeckIcon'
import { OptionMenu } from '@/components/OptionMenu'
import { SkipUntilDialog } from '@/components/SkipUntilDialog'
import { removableTargetIds } from '@/lib/row-corner'
import { canSkipUntil } from '@/lib/skip-until'
import { isTracked } from '@/lib/track'
import { REMOVE_TARGET } from '@/lib/task-model-words'
import { taskWord } from '@/lib/utils'
import type { Task } from '@/types'
import { copyTasks, copyTasksImage } from '@/lib/share-task'
import { canCopyImage } from '@/lib/share-card-draw'

/**
 * THE VERBS THE LIST'S AND THE QUEUE'S SELECTION BARS SHARE (the U1 bar,
 * Trent, 2026-10-30): Target, Deck and More, each a `BarAction` that opens its
 * menu. One set, so the two bars can never offer them differently.
 */

/** On a wider screen a menu's trigger wrapper takes the verb's share of the row. */
const VERB_WRAPPER = 'flex flex-auto'

/** Target: T1's menu, titled for the selection ("Target · 3 tasks"). */
export function TargetVerb({
  count,
  targets,
  onTarget,
}: {
  count: number
  /** The selection's targets (`customPickerStart`: one shared target opens Custom… on it). */
  targets: readonly (string | null)[]
  onTarget: (until: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <SnoozeMenu
      open={open}
      onOpenChange={setOpen}
      title={`Target · ${count} ${taskWord(count)}`}
      onSnooze={onTarget}
      customPurpose="target"
      customFrom={targets}
      triggerClassName={VERB_WRAPPER}
    >
      <BarAction icon={<Clock3 />} label="Target" onClick={() => setOpen(true)} data-bar-target />
    </SnoozeMenu>
  )
}

/**
 * Deck: the On deck menu for the selection. No one task's limit applies to the
 * days offered; the server refuses per task what a deadline forbids, and the
 * toast says so.
 */
const NO_LIMIT_TASK = {
  on_deck_day: null,
  deadline_at: null,
  due_at: null,
  target_auto: false,
  rrule: null,
} as const

export function DeckVerb({
  timezone,
  onDeck,
}: {
  timezone: string
  onDeck: (day: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <DeckMenu
      task={NO_LIMIT_TASK}
      timezone={timezone}
      limit={null}
      open={open}
      onOpenChange={setOpen}
      onPick={onDeck}
      triggerClassName={VERB_WRAPPER}
    >
      <BarAction icon={<OnDeckIcon />} label="Deck" onClick={() => setOpen(true)} data-bar-deck />
    </DeckMenu>
  )
}

const SKIP = 'skip-until'
const REMOVE = 'remove-target'
const COPY = 'copy'
const COPY_IMAGE = 'copy-image'
const HEADS_UP = 'heads-up'

/**
 * THE ⋯ HEADS UP ITEM (2026-11-02): over the selection's ordinary open tasks
 * (not a reminder or a quota — they have no heads-up), "Turn off heads-up"
 * for those with it on while any is; else "Turn on heads-up" for all of them.
 * Null when the selection has none.
 */
function headsUpChoice(tasks: Task[]): { on: boolean; ids: number[] } | null {
  const ordinary = tasks.filter((t) => !t.done && !t.is_reminder && !isTracked(t))
  if (ordinary.length === 0) return null
  const lit = ordinary.filter((t) => t.heads_up !== false)
  if (lit.length > 0) return { on: false, ids: lit.map((t) => t.id) }
  return { on: true, ids: ordinary.map((t) => t.id) }
}

/**
 * More: Skip until… (the selection's repeating tasks) and Remove target (its
 * one-offs with a picked target), each offered when some selected task takes
 * it, with how many when not all do. Share was here (2026-11-18) until it
 * became the bar's own button beside ⋯ (2026-12-04, `SelectionBarShell`'s
 * `onShare`). Disabled when nothing applies. A "⋯"
 * on the bar's top line, beside Cancel (the shell's `more`), not a verb.
 */
export function MoreVerb({
  selectedTasks,
  timezone,
  onRemoveTargets,
  onSkipUntil,
  onHeadsUp,
}: {
  selectedTasks: Task[]
  timezone: string
  /** The selection's one-offs whose target the user picked: their targets go. */
  onRemoveTargets: (ids: number[]) => void
  onSkipUntil?: (ids: number[], until: string | null) => Promise<void>
  /** Heads up (2026-11-02): the tasks' `heads_up`, all in one request. */
  onHeadsUp?: (ids: number[], on: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const [skipOpen, setSkipOpen] = useState(false)
  const removable = removableTargetIds(selectedTasks)
  const repeating = onSkipUntil ? selectedTasks.filter(canSkipUntil) : []
  const headsUp = onHeadsUp ? headsUpChoice(selectedTasks) : null
  const of = (n: number) => (n < selectedTasks.length ? ` (${n})` : '')
  const options = [
    // Copy and Copy image (2026-12-04): the selection's text, or its card,
    // to the clipboard (`copyTasks`, `copyTasksImage`).
    { label: 'Copy', option: COPY, icon: <Copy /> },
    ...(canCopyImage() ? [{ label: 'Copy image', option: COPY_IMAGE, icon: <ImageIcon /> }] : []),
    ...(repeating.length > 0
      ? [{ label: `Skip until…${of(repeating.length)}`, option: SKIP, icon: <SkipForward /> }]
      : []),
    ...(removable.length > 0
      ? [{ label: `${REMOVE_TARGET}${of(removable.length)}`, option: REMOVE, icon: <XCircle /> }]
      : []),
    ...(headsUp
      ? [
          {
            label: `${headsUp.on ? 'Turn on' : 'Turn off'} heads-up${of(headsUp.ids.length)}`,
            option: HEADS_UP,
            icon: headsUp.on ? <Eye /> : <EyeOff />,
          },
        ]
      : []),
  ]
  return (
    <>
      <OptionMenu
        open={open}
        onOpenChange={setOpen}
        title="More"
        options={options}
        onSelect={(option) => {
          setOpen(false)
          if (option === COPY) copyTasks(selectedTasks, timezone)
          else if (option === COPY_IMAGE) copyTasksImage(selectedTasks, timezone)
          else if (option === SKIP) setSkipOpen(true)
          else if (option === REMOVE) onRemoveTargets(removable)
          else if (option === HEADS_UP && headsUp) onHeadsUp?.(headsUp.ids, headsUp.on)
        }}
      >
        <button
          type="button"
          onClick={() => setOpen(true)}
          disabled={options.length === 0}
          aria-label="More"
          title="More"
          data-bar-more
          className="flex size-[30px] items-center justify-center rounded-full bg-white/10 transition-colors hover:bg-white/20 active:bg-white/20 disabled:pointer-events-none disabled:opacity-35"
        >
          <MoreHorizontal className="size-4" />
        </button>
      </OptionMenu>
      {onSkipUntil && (
        <SkipUntilDialog
          open={skipOpen}
          onOpenChange={setSkipOpen}
          tasks={repeating}
          leftAlone={selectedTasks.length - repeating.length}
          timezone={timezone}
          onSkip={async (until) => {
            await onSkipUntil(
              selectedTasks.map((t) => t.id),
              until,
            )
            setSkipOpen(false)
          }}
        />
      )}
    </>
  )
}

/**
 * ⋯ on a bar whose items have no more verbs (Reminders, Quotas; 2026-12-04):
 * Copy — the selection as text to the clipboard, the text a Share sends
 * (`copyTasks`) — and Copy image where the clipboard takes one, so every
 * bar's ⋯ offers both.
 */
export function CopyMoreVerb({
  onCopy,
  onCopyImage,
}: {
  onCopy: () => void
  onCopyImage?: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <OptionMenu
      open={open}
      onOpenChange={setOpen}
      title="More"
      options={[
        { label: 'Copy', option: COPY, icon: <Copy /> },
        ...(onCopyImage && canCopyImage()
          ? [{ label: 'Copy image', option: COPY_IMAGE, icon: <ImageIcon /> }]
          : []),
      ]}
      onSelect={(option) => {
        setOpen(false)
        if (option === COPY_IMAGE) onCopyImage?.()
        else onCopy()
      }}
    >
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="More"
        title="More"
        data-bar-more
        className="flex size-[30px] items-center justify-center rounded-full bg-white/10 transition-colors hover:bg-white/20 active:bg-white/20"
      >
        <MoreHorizontal className="size-4" />
      </button>
    </OptionMenu>
  )
}
