import { DateTime } from 'luxon'
import { queueMarked } from '@/lib/queue-tomorrow'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { isTracked, quotaPeriodOf, type QuotaFreq } from '@/lib/track'
import type { Task } from '@/types'
import { WHEN_LABEL, type ShareItem } from '@/lib/share-card'
import { drawShareCardFiles, shareCardFiles } from '@/lib/share-card-draw'

/**
 * SHARE A TASK (Trent, 2026-11-18: wanting someone's opinion on a task; "just
 * the ability to quickly attach this to a message"), and since 2026-12-04
 * several at once, a card image beside the text (`share-card.ts`), and Copy.
 *
 * THE TEXT (2026-12-04, one format for Share and Copy — Trent: "if we are
 * going to have two, we need to justify it"; and of the first draft, "There's
 * no indication where the note starts"). Per item:
 *
 *     Task #36363 — Return the borrowed drill
 *     Target Sat Dec 5, 10:00 AM · Deadline Tue Dec 8, 5:00 PM
 *     > It is in the garage, left shelf.
 *     > Call first.
 *
 * - Line 1: "<Kind> #<id> — <title>": Task, Reminder or Quota (one `tasks`
 *   table, so the number is unique across the three), the title untouched.
 * - Line 2, the when, left out when there is none: a task's "Target …" and
 *   "Deadline …", only those the user set, joined by " · " — not an automatic
 *   target, not the queue's "tomorrow" mark; a reminder's period name; a
 *   quota's count ("3 a week"). Dates are absolute in the sharer's timezone
 *   ("Fri Nov 20, 5:00 PM", the year when not this year): "tomorrow" means
 *   nothing in a message read a day later.
 * - The notes, every line after "> " (a blank line in them a bare ">"), their
 *   machine lines stripped, nothing cut.
 * - Items are separated by one blank line.
 */
export type ShareableTask = Pick<
  Task,
  'title' | 'notes' | 'due_at' | 'deadline_at' | 'rrule' | 'progress_target'
> &
  Partial<Pick<Task, 'id' | 'target_auto' | 'is_reminder' | 'is_tracked' | 'queue_mark'>> & {
    /** A reminder's period today ("Morning"), where the surface knows it. */
    period?: string | null
  }

const FREQ_WORD: Record<QuotaFreq, string> = {
  DAILY: 'day',
  WEEKLY: 'week',
  MONTHLY: 'month',
  YEARLY: 'year',
}

/** "2 a week", "1 every 2 weeks"; null for a quota with no period. */
export function quotaShareWords(task: Pick<Task, 'rrule' | 'progress_target'>): string | null {
  const period = quotaPeriodOf(task.rrule)
  const count = task.progress_target
  if (!period) return null
  const word = FREQ_WORD[period.freq]
  return period.interval > 1 ? `${count} every ${period.interval} ${word}s` : `${count} a ${word}`
}

/** "Fri Nov 20, 5:00 PM" in `timezone`, with the year when it is not `now`'s. */
export function shareMoment(iso: string, timezone: string, now: Date = new Date()): string {
  const at = DateTime.fromISO(iso, { zone: 'utc' }).setZone(timezone)
  const thisYear = DateTime.fromJSDate(now).setZone(timezone).year
  return at.toFormat(at.year === thisYear ? 'ccc LLL d, h:mm a' : 'ccc LLL d yyyy, h:mm a')
}

/**
 * THE MACHINE PARTS OF NOTES, left out of a share. Tasks made by other
 * programs carry lines that are for those programs (how to find the source
 * message again, which program owns the task); they mean nothing to the
 * person the task is shared with. Four shapes, each narrow enough that a
 * line a person wrote is not caught:
 *
 * 1. A bracketed command with a reference, on a line of its own or closing
 *    one: `[tool verb <reference>]` or `[tool verb scheme:reference]` — two
 *    or more lowercase words, then one token that is `<…>` or holds a colon.
 *    "[x] buy milk" and "[draft]" are not this.
 * 2. A key line: `some-slug: name=value`, optionally followed by `#tag`
 *    tokens — a hyphenated lowercase slug, a colon, and a `name=value` with
 *    no spaces. "follow-up: call back" is not this.
 * 3. A program's signature sentence: a line opening "Made by the … desk".
 * 4. A pointer to a file on the sharer's own machine: a short label, a
 *    colon, then an absolute path ("full notes: /some/folder/file"), as a
 *    whole line or closing one after a dash. A web address is not this.
 *
 * Blank lines left at the ends, and runs of them inside, are tidied after.
 */
const BRACKET_COMMAND =
  /[ \t]*\[[a-z][a-z0-9_-]*(?: [a-z][a-z0-9_-]*)+ (?:<[^<>\]\n]+>|[^\s\]]*:[^\s\]]+)\][ \t]*$/
const KEY_LINE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+: [^\s=]+=\S+(?: #\S+)*$/
const SIGNATURE_LINE = /^Made by the [a-z][a-z -]* desk\b/
const LOCAL_PATH_POINTER =
  /(?:^|\s+[—–-]\s+)[A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+){0,3}: (?:~\/|\/)(?:[\w.@%+-]+\/)+[\w.@%+-]*[ \t]*$/

export function stripMachineLines(notes: string): string {
  const kept: string[] = []
  for (const raw of notes.split(/\r?\n/)) {
    const line = raw.replace(BRACKET_COMMAND, '').replace(LOCAL_PATH_POINTER, '')
    const text = line.trim()
    if (text === '' && raw.trim() !== '') continue
    if (KEY_LINE.test(text) || SIGNATURE_LINE.test(text)) continue
    kept.push(line.trimEnd())
  }
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** A task as a shared item (`ShareItem`), the text's and the card's (see the header). */
export function shareItem(
  task: ShareableTask,
  timezone: string,
  now: Date = new Date(),
): ShareItem {
  const quota = isTracked({
    progress_target: task.progress_target,
    is_tracked: task.is_tracked ?? false,
  })
  const kind = quota ? 'Quota' : task.is_reminder ? 'Reminder' : 'Task'
  const whens: ShareItem['whens'] = []
  if (kind === 'Task') {
    if (task.due_at && !task.target_auto && !queueMarked(task)) {
      whens.push({ kind: 'target', words: shareMoment(task.due_at, timezone, now) })
    }
    if (task.deadline_at) {
      whens.push({ kind: 'deadline', words: shareMoment(task.deadline_at, timezone, now) })
    }
  }
  return {
    kind,
    id: task.id ?? null,
    title: task.title.trim(),
    whens,
    period: kind === 'Reminder' ? (task.period ?? null) : null,
    count: quota ? quotaShareWords(task) : null,
    notes: stripMachineLines(task.notes ?? ''),
  }
}

/** "Task #36363 — Return the borrowed drill" (no number when there is none). */
export function itemHeading(item: Pick<ShareItem, 'kind' | 'id'>): string {
  return item.id === null ? item.kind : `${item.kind} #${item.id}`
}

/** The when line: a task's labelled dates, a reminder's period, a quota's count; null for none. */
export function itemWhen(item: ShareItem): string | null {
  if (item.kind === 'Reminder') return item.period
  if (item.kind === 'Quota') return item.count
  if (item.whens.length === 0) return null
  return item.whens.map((w) => `${WHEN_LABEL[w.kind]} ${w.words}`).join(' · ')
}

/** The notes, quoted: every line after "> ", a blank one a bare ">". */
export function quoteNotes(notes: string): string {
  return notes
    .split('\n')
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n')
}

/** The text of shared items, Share's and Copy's alike (see the header). */
export function shareItemsText(items: readonly ShareItem[]): string {
  return items
    .map((item) => {
      const when = itemWhen(item)
      return [
        `${itemHeading(item)} \u2014 ${item.title}`,
        ...(when ? [when] : []),
        ...(item.notes ? [quoteNotes(item.notes)] : []),
      ].join('\n')
    })
    .join('\n\n')
}

/** The text a Share hands over (see the header). */
export function taskShareText(
  task: ShareableTask,
  timezone: string,
  now: Date = new Date(),
): string {
  return shareItemsText([shareItem(task, timezone, now)])
}

/** Several at once: one text, an item after another (`shareItemsText`). */
export function tasksShareText(
  tasks: readonly ShareableTask[],
  timezone: string,
  now: Date = new Date(),
): string {
  return shareItemsText(tasks.map((t) => shareItem(t, timezone, now)))
}

/**
 * A quota prompt (a row of the Reminders surface) as something to share: its
 * quota's title and count ("2 a week"). A prompt carries no notes, only that
 * there are some.
 */
export function promptShareable(prompt: {
  task_id: number
  title: string
  target: number
  period: string | null
  period_interval: number | null
}): ShareableTask {
  return {
    id: prompt.task_id,
    title: prompt.title,
    notes: null,
    due_at: null,
    deadline_at: null,
    rrule: prompt.period
      ? `FREQ=${prompt.period}${prompt.period_interval && prompt.period_interval > 1 ? `;INTERVAL=${prompt.period_interval}` : ''}`
      : null,
    progress_target: prompt.target,
    is_tracked: true,
  }
}

/**
 * Hand `text` to whatever shares here, from inside the click that asked (the
 * share sheet and the clipboard both need the user's gesture, so nothing is
 * awaited before them):
 *
 * 1. the system share sheet (`navigator.share`), where it exists — a phone's
 *    browser, Safari, and the native apps' web views, which need no bridge
 *    for it (a WKWebView on iOS and on macOS shows the system sheet;
 *    checked in a bare web view on each, 2026-11-18). A sheet the user closes without sharing is not a failure
 *    and copies nothing;
 * 2. else the clipboard, with a "Copied" toast.
 */
export function shareText(text: string, files?: File[] | null): void {
  if (typeof navigator.share === 'function') {
    navigator.share(files ? { files, text } : { text }).catch((err: unknown) => {
      // Closed without sharing: nothing to say. Anything else: the clipboard.
      if (err instanceof DOMException && err.name === 'AbortError') return
      copyText(text)
    })
    return
  }
  copyText(text)
}

export function copyText(text: string): void {
  if (!navigator.clipboard) {
    showErrorToast("Couldn't copy")
    return
  }
  navigator.clipboard.writeText(text).then(
    () => showSuccessToast('Copied'),
    () => showErrorToast("Couldn't copy"),
  )
}

/** Share one task: its card and its text (`shareTasks`). */
export function shareTask(task: ShareableTask, timezone: string): void {
  shareTasks([task], timezone)
}

/**
 * Share a selection: its card (`share-card.ts`, where the share sheet takes
 * images) and its text, one block per item. Everything is made inside the
 * tap, so the share sheet is still allowed to open.
 */
export function shareTasks(tasks: readonly ShareableTask[], timezone: string): void {
  if (tasks.length === 0) return
  const now = new Date()
  const items = tasks.map((t) => shareItem(t, timezone, now))
  shareText(shareItemsText(items), shareCardFiles(items))
}

/**
 * COPY (Trent, 2026-12-04: to paste shared tasks into a chat or Claude Code):
 * the very text a Share sends, to the clipboard, with a "Copied" toast; no
 * image. Every bar's ⋯ and the task editor's ⋯ offer it, for 1..N items.
 */
export function copyTasks(tasks: readonly ShareableTask[], timezone: string): void {
  if (tasks.length === 0) return
  copyText(tasksShareText(tasks, timezone))
}

/**
 * COPY IMAGE (2026-12-04): the card (`share-card.ts`) to the clipboard as a
 * PNG, where the clipboard takes images (`canCopyImage`; the ⋯ leaves it out
 * elsewhere). The clipboard holds one image: a card split for its height
 * copies its first part and says so.
 */
export function copyTasksImage(tasks: readonly ShareableTask[], timezone: string): void {
  if (tasks.length === 0) return
  const now = new Date()
  const files = drawShareCardFiles(tasks.map((t) => shareItem(t, timezone, now)))
  if (!files || files.length === 0) {
    showErrorToast("Couldn't copy the image")
    return
  }
  navigator.clipboard.write([new ClipboardItem({ 'image/png': files[0] })]).then(
    () =>
      showSuccessToast(
        files.length > 1
          ? `Copied image 1 of ${files.length}; Share sends all of them`
          : 'Copied image',
      ),
    () => showErrorToast("Couldn't copy the image"),
  )
}
