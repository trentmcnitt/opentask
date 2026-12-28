'use client'

import type { SegmentKind, SegmentLeft, SegmentState, UpcomingSection } from '@/lib/task-segments'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { groupBySlot, parseHHMM, type TimeSlot } from '@/lib/time-slot-assign'
import type { Task } from '@/types'
import { showToast } from '@/lib/toast'
import { bulkSweep, NO_STAYS, staysForYou, type StayCounts } from '@/lib/bulk-consider'
import { summarizeReminders, type RemindersSummary } from '@/lib/reminders-summary'
import { useDayStart } from '@/components/PreferencesProvider'
import { usePagerClock } from '@/hooks/usePagerClock'
import { applyPromptMoves, groupWaiting, type QuotaPrompt } from '@/lib/quota-prompts'
import { createLatestRequestGuard } from '@/lib/refresh-guards'
import { PinnedUndone, SettlingConsiders, restoreInPlace } from '@/lib/reminder-undo'
import { applyPromptIntents, completionRequest, type PromptIntent } from '@/lib/prompt-intents'
import { REMINDERS_URL } from '@/lib/reminders-query'
import { ghostRows } from '@/lib/row-ghost'
import { AGED_OUT_ENABLED, AGED_OUT_QUERY } from '@/lib/aged-out'
import {
  applyDayMoves,
  moveMessage,
  unfinishedPeriods,
  type UnfinishedPeriods,
} from '@/lib/reminder-move'
import {
  activePending,
  addPending,
  dropPending,
  nextPendingToken,
  prunePending,
  settlePending,
  type PendingMap,
} from '@/lib/pending-overlay'

/**
 * Today's reminders, grouped by time slot (REDESIGN-V03 §6).
 *
 * The server owns both the grouping and the within-slot ordering, so this hook
 * deliberately does no sorting: §6's "priority is prominence" is expressed as
 * position, and position is decided once, server-side, rather than being
 * re-derived by every surface that renders it.
 */
export interface ReminderGroup {
  slot: TimeSlot | null
  reminders: Task[]
  count: number
  /** Considered today in this slot (progress, §6). Reminders only — see `groupConsidered`. */
  considered: number
  /** The considered ones, most recent first — shown behind the counter, each with a way back. */
  consideredItems: Task[]
  /**
   * Quota prompts assigned to this slot today (2026-09-24) — every one, the
   * handled ones included with their flags, so the slot's size stays fixed
   * for the day. A row renders only while `promptWaiting`; handled ones count
   * as considered (`groupConsidered`) and are listed after `consideredItems`
   * in the considered list, but never join it: its put-back is /undone, which
   * a quota refuses. A prompt's put-back is `putBackPrompt` (2026-09-25).
   */
  prompts: QuotaPrompt[]
}

/**
 * Prompts being put back, shown waiting while the request is out — and kept
 * so by a refresh that lands before the server has committed it. Only the
 * row's state changes: the count is left for the server's answer, since what
 * a did-it added (and so what comes off) is recorded only there.
 */
function applyPromptRestores(groups: ReminderGroup[], keys: Set<string>): ReminderGroup[] {
  if (keys.size === 0) return groups
  return groups.map((g) =>
    g.prompts.some((p) => keys.has(p.prompt_key))
      ? {
          ...g,
          prompts: g.prompts.map((p) =>
            keys.has(p.prompt_key) ? { ...p, considered: false, done: false } : p,
          ),
        }
      : g,
  )
}

interface UseRemindersOptions {
  /**
   * Undo the last action — wired to the completion toast. Awaited when it
   * returns a promise (the pages' `useUndoRedo`): its answer is what confirms
   * an optimistic restore (`src/lib/reminder-undo.ts`).
   */
  onUndo: () => void | Promise<unknown>
  /**
   * Called after a reminder is completed. The page uses this to keep its own
   * undo counter in step; completion here goes through the ordinary /done
   * endpoint, so it produces an ordinary undo entry.
   */
  onCompleted?: () => void
  /**
   * For placing a newly created reminder into its slot at once, before the
   * server's next payload confirms it.
   */
  timeSlots?: TimeSlot[]
  timezone: string
  /**
   * A considered row's ghost fades where it was (`src/lib/row-ghost.ts`) —
   * the /reminders page. The dashboard's card has no leaving animation.
   */
  ghostLeavingRows?: boolean
}

export interface UseRemindersReturn {
  groups: ReminderGroup[]
  total: number
  /**
   * Whether the user has any reminders at all, today or otherwise. Only the empty
   * state uses it — see `hasAnyReminders` in `@/core/tasks/reminders`.
   */
  hasAny: boolean
  loading: boolean
  error: string | null
  /** True once anything has been completed on this surface in this session. */
  consideredAny: boolean
  complete: (task: Task) => Promise<void>
  /**
   * The undo pipeline's answer (`POST /api/undo`'s `undone_id`): when it is
   * the entry one of this surface's own considers wrote, that consider's rows
   * are put back at once, without waiting for the refresh
   * (`src/lib/reminder-undo.ts`).
   */
  applyUndone: (undoneId: number) => void
  /**
   * True once a fetch has resolved since this hook mounted. The module cache
   * paints the surface instantly on a revisit, so `loading === false` is not
   * the same as "this is the current truth" — anything that must not act on
   * stale data (the `?reminder=` deep link) waits for this instead.
   */
  hydrated: boolean
  /**
   * Complete ("consider") a set of reminders at once — a selection made on the
   * surface, or a whole slot. One bulk call, one undo entry.
   */
  completeMany: (tasks: Task[], prompts?: QuotaPrompt[], stays?: StayCounts) => Promise<void>
  /**
   * Complete every reminder in one slot with a single tap — the container-level
   * gesture the design record calls "my task is to do my reminders" — but its
   * High and Urgent ones, which stay (RULE REM-BULK-SKIPS-HIGH) unless picked
   * by hand (`picked`).
   */
  completeGroup: (group: ReminderGroup, picked?: ReadonlySet<number | string>) => Promise<void>
  /** A quota prompt's circle: handled for today, no progress (2026-09-24). */
  considerPrompt: (prompt: QuotaPrompt) => Promise<void>
  /** A quota prompt's square checkbox: did it — progress, and handled. */
  didPrompt: (prompt: QuotaPrompt) => Promise<void>
  /**
   * Show a prompt in another period at once while `save` (the quota's PATCH)
   * runs; the refresh after it reconciles. A failed save puts it back.
   */
  movePrompt: (prompt: QuotaPrompt, toSlotId: number, save: () => Promise<void>) => Promise<void>
  /** Reverse a consideration: the thought returns to waiting. */
  putBack: (task: Task) => Promise<void>
  /**
   * Put a handled quota prompt back (2026-09-25): it waits again, and a
   * did-it's progress comes off. POST /api/quota-prompts/restore — never
   * /undone, which a quota refuses.
   */
  putBackPrompt: (prompt: QuotaPrompt) => Promise<void>
  /** Move reminders — and quotas, once confirmed — to Trash (soft delete), one Undo. */
  remove: (tasks: Task[], quotas?: DeletedQuota[]) => Promise<void>
  /**
   * The one-day move (2026-11-21): reminders and quota prompts waiting today
   * to another period, for today only (`POST /api/reminders/move`, one undo
   * entry). The caller offers only `movePeriodsToday`'s periods
   * (`src/lib/reminder-move.ts`); see `useMoveForToday`.
   */
  moveForToday: (tasks: Task[], prompts: QuotaPrompt[], to: TimeSlot) => Promise<void>
  /** The day's periods with something waiting, from every group: what Next period looks at (RULE RM-MOVE-NEXT). */
  unfinished: UnfinishedPeriods
  /**
   * The surface's clock (`usePagerClock`): moves when a period opens, the day
   * turns or the app comes back. Next period reads it, so its word, name and
   * press follow a period opening with no change in the data.
   */
  now: Date
  refresh: () => Promise<void>
  /** Reminders with no occurrence today — reachable, never counted. */
  notToday: Task[]
  /**
   * Today's task segments (2026-10-10). Never part of `groups` or any count —
   * acted on through `useTaskSegments`.
   */
  taskSegments: TaskSegmentPayload[]
  /** The request seq of the payload on screen (0: the cache's) — see `requestSeq`. */
  payloadSeq: number
  /**
   * The fetch's latest request seq now. A payload with a greater seq was
   * requested after this moment, so it includes every write answered before
   * it (`src/lib/pending-overlay.ts`).
   */
  requestSeq: () => number
  /**
   * Create a reminder. A daily one is placed in its slot the moment the server
   * answers; any other cadence waits for the refresh, since only the server
   * knows whether it is today's.
   */
  create: (input: ReminderCreateInput) => Promise<Task>
}

/**
 * The question this hook asks the server: `REMINDERS_URL`
 * (`src/lib/reminders-query.ts` says what each flag opts in to). Re-exported,
 * so the hook stays where the web's query is read from; the native apps ask
 * the same (`APIClient.remindersPath`, guarded by `reminders-query.json`).
 */
export { REMINDERS_URL }

/**
 * What THIS client fetches: `REMINDERS_URL`, plus Aged out's `&aged=1` on a
 * build with that segment (prod and dev — `src/lib/aged-out.ts`), which is
 * kept out of `REMINDERS_URL` itself, the question the native apps mirror
 * exactly.
 */
const WEB_REMINDERS_URL = REMINDERS_URL + (AGED_OUT_ENABLED ? AGED_OUT_QUERY : '')

export interface ReminderCreateInput {
  title: string
  /**
   * The schedule. OMITTED puts the reminder in the user's default reminder
   * slot, server-side (the quick add); `null` is a deliberate one-time thought
   * with no schedule (the editor's "once") and is sent as null so the server
   * can tell the two apart.
   */
  rrule?: string | null
  notes?: string | null
  priority?: number
  /**
   * Hand the text to AI enrichment after creating it. The quick add sets this:
   * the server puts the row in the default reminder slot so it is on screen at
   * once, and enrichment then reads what was actually typed ("every Friday
   * evening") and corrects the schedule. The form does not — there the user
   * chose.
   */
  enrich?: boolean
}

/**
 * Last successful payload, module-scoped so a revisit to the Reminders surface
 * paints instantly from memory while a background refresh reconciles
 * (stale-while-revalidate). Survives client-side navigation only — sign-out
 * goes through a full page load, which resets module state, so one user's
 * cache cannot leak into another's session.
 */
interface RemindersCache {
  groups: ReminderGroup[]
  hasAny: boolean
  notToday: Task[]
  /** Task segments (2026-10-10) — `GET /api/reminders` `task_segments`. */
  taskSegments: TaskSegmentPayload[]
}

/** One task segment as the API sends it (`src/app/api/reminders/route.ts`). */
export interface TaskSegmentPayload {
  /** A horizon, or `upcoming` (2026-10-12, the heads-up segment). */
  horizon: SegmentKind
  /** `recurring`: a repeating task's occurrence (Upcoming only) — no Today, no Remove target.
   *  `segment_left`: how a row that left the segment today was handled (`?handled=1`).
   *  `safety_net` / `seen` (the deadlines page only, `?deadlines=1`): from the day before the
   *  deadline seeing the row does not silence it — it stays `waiting`, `seen` says it was seen
   *  this OpenTask day.
   *  `upcoming_section` (Upcoming rows only, 2026-10-25): 'tomorrow' (the day before the
   *  anchor) or 'later' — Tomorrow's rows first. Read by the sections (PR B).
   *  `new` (a horizon segment's rows, 2026-11-17): the task is New (RULE NEW-WHO).
   *  `window` / `next_round` (the deadlines page only, 2026-11-12): 'open' — a row in its open
   *  window, listed on its rounds, under "Open window" (`next_round` its next round day) —
   *  or 'due'. Open rows come last. */
  tasks: (Task & {
    segment_state: SegmentState
    recurring?: boolean
    segment_left?: SegmentLeft
    safety_net?: boolean
    seen?: boolean
    upcoming_section?: UpcomingSection
    new?: boolean
    window?: 'open' | 'due'
    next_round?: string | null
  })[]
  waiting: number
  considered: number
  deferred: number
  nudge: boolean
}
let remindersCache: RemindersCache | null = null
/** The rest of a payload, beside the groups — see `writeGroups`. */
type CacheExtra = Partial<Omit<RemindersCache, 'groups'>>

// Anyone showing a number derived from the cache (the nav badge) subscribes
// here and re-renders whenever the surface refreshes or completes something.
const cacheListeners = new Set<() => void>()
function setRemindersCache(next: typeof remindersCache) {
  remindersCache = next
  for (const listener of cacheListeners) listener()
}

/** The API speaks snake_case; the one place its reminder groups become ours. */
function parseGroups(json: unknown): ReminderGroup[] {
  const groups = (json as { data?: { groups?: unknown[] } })?.data?.groups ?? []
  return groups.map((raw) => {
    const g = raw as Omit<ReminderGroup, 'consideredItems'> & { considered_items?: Task[] }
    return {
      slot: g.slot,
      reminders: g.reminders ?? [],
      count: g.count ?? g.reminders?.length ?? 0,
      considered: g.considered ?? 0,
      consideredItems: g.considered_items ?? [],
      prompts: g.prompts ?? [],
    }
  })
}

/**
 * A whole `/api/reminders` body, parsed — the shape the module cache holds.
 * One reader for both fetchers (the surface's `refresh` and the navs'
 * `loadRemindersCache`), so they cannot disagree about a field.
 */
function parseRemindersPayload(json: unknown): NonNullable<typeof remindersCache> {
  const data = (
    json as {
      data?: { has_any?: unknown; not_today?: Task[]; task_segments?: TaskSegmentPayload[] }
    } | null
  )?.data
  return {
    groups: parseGroups(json),
    hasAny: data?.has_any === true,
    notToday: data?.not_today ?? [],
    taskSegments: data?.task_segments ?? [],
  }
}

/**
 * Apply what is still in flight to a payload the server just sent: ids being
 * considered leave `reminders` for `consideredItems`, ids being put back go
 * the other way. Without this a refresh landing mid-request re-inserted the
 * row in its old place (a visible gap, or a thought that flickered back).
 */
function reconcileInFlight(
  incoming: ReminderGroup[],
  pending: Set<number | string>,
  restoring: Set<number>,
  pendingPrompts: Map<string, PromptIntent>,
  pendingMoves: Map<string, number>,
  restoringPrompts: Set<string>,
): ReminderGroup[] {
  // Prompts in flight: the same promise as for reminders — a refresh landing
  // mid-request must not bring a handled prompt back, nor a moved one back to
  // the period it just left, nor re-handle one being put back.
  const withPrompts = applyPromptRestores(
    applyPromptIntents(applyPromptMoves(incoming, pendingMoves), pendingPrompts),
    restoringPrompts,
  )
  if (pending.size === 0 && restoring.size === 0) return withPrompts
  // A row being put back wins over its own consider still in flight: an
  // Undo pressed before the consider's request answered (`reminder-undo.ts`).
  const isLeaving = (id: number) => pending.has(id) && !restoring.has(id)
  return withPrompts.map((g) => {
    const leaving = g.reminders.filter((r) => isLeaving(r.id))
    const returning = g.consideredItems.filter((r) => restoring.has(r.id))
    if (leaving.length === 0 && returning.length === 0) return g
    const reminders = [...g.reminders.filter((r) => !isLeaving(r.id)), ...returning]
    const consideredItems = [...leaving, ...g.consideredItems.filter((r) => !restoring.has(r.id))]
    return {
      ...g,
      reminders,
      count: reminders.length,
      consideredItems,
      considered: consideredItems.length,
    }
  })
}

/**
 * Place a fresh reminder in the group for its slot, creating the group if the
 * slot had nothing today; groups stay in slot order with the un-slotted last.
 */
function insertIntoGroups(
  groups: ReminderGroup[],
  task: Task,
  slots: TimeSlot[],
  timezone: string,
): ReminderGroup[] {
  const slot = groupBySlot([task], slots, timezone)[0]?.slot ?? null
  const existing = groups.findIndex((g) => (g.slot?.id ?? null) === (slot?.id ?? null))
  if (existing >= 0) {
    return groups.map((g, i) =>
      i === existing
        ? { ...g, reminders: [...g.reminders, task], count: g.reminders.length + 1 }
        : g,
    )
  }
  const fresh: ReminderGroup = {
    slot,
    reminders: [task],
    count: 1,
    considered: 0,
    consideredItems: [],
    prompts: [],
  }
  const startOf = (g: ReminderGroup) => (g.slot ? parseHHMM(g.slot.start_time) : null)
  const mine = startOf(fresh)
  const at = groups.findIndex((g) => {
    const theirs = startOf(g)
    if (mine === null) return false
    return theirs === null || theirs > mine
  })
  return at < 0 ? [...groups, fresh] : [...groups.slice(0, at), fresh, ...groups.slice(at)]
}

/** One of this surface's own considers, by the undo entry it wrote. */
interface OwnConsider {
  ids: number[]
  keys: string[]
  /** The groups before it, for putting its rows back where they were. */
  snapshot: ReminderGroup[]
}
/** How many of this surface's own considers an `undone_id` can name. */
const OWN_CONSIDERS_KEPT = 20

export function useReminders({
  onUndo,
  onCompleted,
  timeSlots,
  timezone,
  ghostLeavingRows = false,
}: UseRemindersOptions): UseRemindersReturn {
  const [groups, setGroups] = useState<ReminderGroup[]>(remindersCache?.groups ?? [])
  const [hasAny, setHasAny] = useState(remindersCache?.hasAny ?? false)
  const [notToday, setNotToday] = useState<Task[]>(remindersCache?.notToday ?? [])
  const [taskSegments, setTaskSegments] = useState<TaskSegmentPayload[]>(
    remindersCache?.taskSegments ?? [],
  )
  /**
   * The request seq (`requestGuard`) of the payload on screen — 0 for the
   * cache's. With `requestSeq()`, how a surface's optimistic changes know a
   * payload already includes their write (`src/lib/pending-overlay.ts`).
   */
  const [payloadSeq, setPayloadSeq] = useState(0)
  const [loading, setLoading] = useState(remindersCache === null)
  const [error, setError] = useState<string | null>(null)
  const [consideredAny, setConsideredAny] = useState(false)
  const consideredAnyRef = useRef(consideredAny)
  consideredAnyRef.current = consideredAny
  const [hydrated, setHydrated] = useState(false)

  // Callbacks live in a ref so `refresh` and `complete` stay referentially
  // stable — the parent registers `refresh` in a ref and calls it from its own
  // refresh chain, and an identity that changed every render would make that
  // registration a moving target.
  const callbacksRef = useRef({ onUndo, onCompleted })
  callbacksRef.current = { onUndo, onCompleted }
  const placementRef = useRef({ timeSlots, timezone })
  placementRef.current = { timeSlots, timezone }

  // IDs whose completion request is still in flight. A background refresh
  // (sync stream, undo chain) can land BETWEEN the optimistic removal and the
  // server recording the completion; the payload it brings still contains the
  // row, and re-inserting it produced an invisible gap (the row re-rendered in
  // its "completing" state and stayed). Any refresh strips these first.
  // The same in the other direction: a put-back whose request is still out.
  const pendingIdsRef = useRef<Set<number>>(new Set())
  const restoringIdsRef = useRef<Set<number>>(new Set())
  // Prompt keys whose action is still in flight, and which action — a
  // refresh re-applies them (`applyPromptIntents`), as it strips pending ids.
  const pendingPromptsRef = useRef<Map<string, PromptIntent>>(new Map())
  // Prompt moves whose PATCH is still out (prompt_key → target slot id).
  const pendingMovesRef = useRef<Map<string, number>>(new Map())
  // Prompt keys whose put-back is still out (`putBackPrompt`).
  const restoringPromptsRef = useRef<Set<string>>(new Set())
  // Rows an undo put back, pinned waiting until a payload requested after the
  // undo lands (`src/lib/reminder-undo.ts`), and this surface's own considers
  // by the undo entry each wrote — what an `undone_id` names.
  const pinnedRef = useRef<PinnedUndone>(new PinnedUndone())
  // Considers that answered, drawn until a payload requested after the answer
  // is applied (`SettlingConsiders`): an older refresh must not bring them back.
  const settlingRef = useRef<SettlingConsiders>(new SettlingConsiders())
  const ownConsidersRef = useRef<Map<number, OwnConsider>>(new Map())
  // One-day moves (reminder id or prompt key → the slot id it is drawn in),
  // kept over every payload until one requested after the write answered
  // lands (`src/lib/pending-overlay.ts`; `useMoveForToday`).
  const dayMovesRef = useRef<PendingMap<number | string, number>>(new Map())
  // Out-of-order guard for `refresh` (see `createLatestRequestGuard`).
  const [requestGuard] = useState(createLatestRequestGuard)
  /**
   * The current groups — what every optimistic change computes from and every
   * failure snapshot is taken from. `writeGroups` updates it at once, so two
   * writes in one handler (`completeIds` commits reminders, then prompts)
   * compose instead of the second overwriting the first.
   */
  const groupsRef = useRef<ReminderGroup[]>(groups)
  groupsRef.current = groups
  /**
   * The one way `groups` changes: the ref, the state and the module cache
   * together. Always called with a computed value, never from inside a
   * `setGroups` updater — the cache write notifies other components (the nav
   * badge), and an updater runs during this component's render, where React
   * refuses a setState of another component ("Cannot update a component while
   * rendering…"). `extra` carries the rest of a payload (`refresh`, `create`);
   * without a full one an empty cache stays empty, so the badge never reads a
   * `hasAny`/`notToday` nobody fetched.
   */
  const writeGroups = useCallback((next: ReminderGroup[], extra?: CacheExtra) => {
    groupsRef.current = next
    setGroups(next)
    if (extra?.hasAny !== undefined) setHasAny(extra.hasAny)
    if (extra?.notToday !== undefined) setNotToday(extra.notToday)
    if (extra?.taskSegments !== undefined) setTaskSegments(extra.taskSegments)
    if (remindersCache) setRemindersCache({ ...remindersCache, ...extra, groups: next })
    else if (extra?.hasAny !== undefined && extra.notToday !== undefined) {
      setRemindersCache({
        groups: next,
        hasAny: extra.hasAny,
        notToday: extra.notToday,
        taskSegments: extra.taskSegments ?? [],
      })
    }
  }, [])
  /**
   * A payload with what is still in flight drawn over it. `seq` is the
   * payload's request seq (`requestGuard`): a day move is drawn until a
   * payload requested after its write answered — this one, once `seq` passes
   * it — and then forgotten.
   */
  const stripPending = (incoming: ReminderGroup[], seq: number) => {
    const moves = activePending(dayMovesRef.current, seq)
    dayMovesRef.current = prunePending(dayMovesRef.current, seq)
    return reconcileInFlight(
      applyDayMoves(incoming, moves),
      new Set([...pendingIdsRef.current, ...settlingRef.current.ids()]),
      new Set([...restoringIdsRef.current, ...pinnedRef.current.ids()]),
      new Map([...settlingRef.current.prompts(), ...pendingPromptsRef.current]),
      pendingMovesRef.current,
      new Set([...restoringPromptsRef.current, ...pinnedRef.current.keys()]),
    )
  }

  const refresh = useCallback(async () => {
    const seq = requestGuard.begin()
    try {
      const res = await fetch(WEB_REMINDERS_URL)
      if (!res.ok) throw new Error('Failed to load reminders')
      const json = await res.json()
      // A newer refresh was sent while this one was out: its answer is the
      // current one, so this (older) payload must not overwrite it — nor the
      // shared cache the nav badge reads.
      if (!requestGuard.isLatest(seq)) return
      const parsed = parseRemindersPayload(json)
      // Undos confirmed before this request was sent are in it: stop pinning.
      pinnedRef.current.settle(seq)
      // And considers answered before it.
      settlingRef.current.settle(seq)
      writeGroups(stripPending(parsed.groups, seq), {
        hasAny: parsed.hasAny,
        notToday: parsed.notToday,
        taskSegments: parsed.taskSegments,
      })
      setPayloadSeq(seq)
      setError(null)
      setHydrated(true)
    } catch (err) {
      // A failed background refresh over cached data is not an error state —
      // the stale render plus the next successful refresh beats an error
      // banner replacing content the user can already see.
      if (remindersCache === null && requestGuard.isLatest(seq)) {
        setError(err instanceof Error ? err.message : 'Failed to load reminders')
      }
    } finally {
      setLoading(false)
    }
  }, [requestGuard, writeGroups])

  useEffect(() => {
    void refresh()
  }, [refresh])

  /** Move ids out of `reminders` and in behind the slot's counter. */
  const commitConsidered = useCallback(
    (ids: number[]) => {
      if (ids.length === 0) return
      const idSet = new Set(ids)
      const next = groupsRef.current.map((g) => {
        const considered = g.reminders.filter((r) => idSet.has(r.id))
        if (considered.length === 0) return g
        const reminders = g.reminders.filter((r) => !idSet.has(r.id))
        return {
          ...g,
          reminders,
          count: reminders.length,
          consideredItems: [...considered, ...g.consideredItems],
          considered: considered.length + g.consideredItems.length,
        }
      })
      writeGroups(next)
    },
    [writeGroups],
  )

  /**
   * Apply prompt actions to `groups` — the prompts' `commitConsidered`. A
   * handled prompt stays in its group (it counts as considered there) but no
   * longer renders, since only waiting prompts are rows.
   */
  const commitPrompts = useCallback(
    (keys: string[], intent: PromptIntent) => {
      if (keys.length === 0) return
      const intents = new Map(keys.map((k) => [k, intent] as const))
      writeGroups(applyPromptIntents(groupsRef.current, intents))
    },
    [writeGroups],
  )

  /**
   * Put a consider's rows back, at once (`src/lib/reminder-undo.ts`): out of
   * the considered list into their place, prompts waiting again — and pinned there until a payload from after the
   * undo lands.
   */
  const restoreLocally = useCallback(
    (ids: number[], keys: string[], snapshot: ReminderGroup[]) => {
      const all: (number | string)[] = [...ids, ...keys]
      pinnedRef.current.pin(all)
      settlingRef.current.release(all)
      writeGroups(restoreInPlace(groupsRef.current, snapshot, new Set(ids), new Set(keys)))
    },
    [writeGroups],
  )

  const applyUndone = useCallback(
    (undoneId: number) => {
      const own = ownConsidersRef.current.get(undoneId)
      if (!own) return
      ownConsidersRef.current.delete(undoneId)
      const all = [...own.ids, ...own.keys]
      // The header's undo: nothing was put back yet. The toast's: it was.
      if (pinnedRef.current.unconfirmed(all).length === 0)
        restoreLocally(own.ids, own.keys, own.snapshot)
      // The undo is on the server: the next refresh sent includes it.
      pinnedRef.current.confirm(all, requestGuard.latest() + 1)
    },
    [requestGuard, restoreLocally],
  )

  /**
   * Consider reminders, and act on quota prompts, in one request and one undo
   * entry. Reminders are always "considered" (/done); prompts take `intent` —
   * the circle and every sweep send 'consider', only the square checkbox sends
   * 'did'. The request goes to the narrowest endpoint that covers it: a
   * reminder's /done, bulk/done, a prompt endpoint, or bulk/complete for a
   * mix (which is what makes a slot's "Considered all" one Undo), so the
   * toast's Undo restores everything it removed.
   *
   * A reminder goes through the ordinary completion endpoints, so completion,
   * undo, webhooks and recurrence advance behave exactly as they do for a
   * task — §6 changes what a reminder LOOKS like, not how completion works.
   *
   * OPTIMISTIC, in both directions: the rows leave and the toast appears at
   * once, BEFORE the server round trip — over a real network the round trip
   * is what made check-off feel frozen. The toast's Undo is safe to press
   * before the server has answered: it waits for this request to settle
   * first, so it can never undo whatever action came before. (Offering Undo
   * only after the round trip was the old rule; that read as a frozen
   * half-second between the tap and any acknowledgement.) A FAILED call
   * restores the snapshot taken before anything moved, so the item honestly
   * reappears, and turns the toast's promise into a no-op — the same failure
   * semantics as the widget's tombstones (§8).
   *
   * THE ROWS LEAVE THE LIST AT ONCE (Trent, 2026-11-20: "if I'm going through
   * very quickly, sometimes it won't register"). From 09-era until then an
   * on-screen row held its place, struck through and inert, for its 180 ms
   * collapse, so the second click of a double-click could not land on the row
   * that slid up. But a fast run of taps at one spot IS that gesture: measured
   * on /reminders with 10 taps 120 ms apart, 2–3 landed on the collapsing row
   * or its gap and did nothing, and the row he aimed at stayed waiting. Now the
   * next row is under the finger the moment a tap has been taken, as on the
   * dashboard's Reminders card; on /reminders a ghost of the row fades over the
   * spot (`ghostRows`, `src/lib/row-ghost.ts`), and pointers pass through it.
   * The accepted cost: a double-click on one row considers the row below it
   * too, and the toast's Undo is the recovery. No double-click guard either:
   * a fast run at one spot sends clicks with a rising click count, so any
   * guard on them would swallow exactly the run it was meant to keep.
   */
  const completeIds = useCallback(
    async (
      tasks: Task[],
      message: (considered: number) => string,
      prompts: QuotaPrompt[] = [],
      intent: PromptIntent = 'consider',
    ) => {
      // One completion per reminder in flight. A slot sweep confirmed while a
      // row's own consider is still out would otherwise send /done twice — and a recurring reminder would advance two
      // occurrences for one intention.
      const fresh = tasks.filter((t) => !pendingIdsRef.current.has(t.id))
      const ids = fresh.map((t) => t.id)
      // The same for prompts, keyed by prompt_key (numbered prompts share a
      // task id).
      const keys = prompts.map((p) => p.prompt_key).filter((k) => !pendingPromptsRef.current.has(k))
      if (ids.length === 0 && keys.length === 0) return
      const all: (number | string)[] = [...ids, ...keys]
      // Considered again after an undo: no longer pinned waiting.
      pinnedRef.current.release(all)
      for (const id of ids) pendingIdsRef.current.add(id)
      for (const key of keys) pendingPromptsRef.current.set(key, intent)
      // The ghosts are drawn from the rows as they are now, before the commit
      // takes them out of the list.
      if (ghostLeavingRows) ghostRows(ids, keys)
      const snapshot = groupsRef.current
      const hadConsidered = consideredAnyRef.current
      commitConsidered(ids)
      commitPrompts(keys, intent)
      setConsideredAny(true)

      const request = (async () => {
        const res = await fetch(...completionRequest(ids, keys, intent))
        if (!res.ok) throw new Error('Failed to complete reminders')
        // The undo entry this consider wrote: an undo that names it puts these
        // rows back without waiting for a refresh (`applyUndone`).
        const body = (await res.json().catch(() => null)) as {
          data?: { undo_id?: number | null }
        } | null
        const undoId = body?.data?.undo_id
        if (typeof undoId === 'number') {
          const own = ownConsidersRef.current
          own.set(undoId, { ids, keys, snapshot })
          if (own.size > OWN_CONSIDERS_KEPT) own.delete(own.keys().next().value as number)
        }
        callbacksRef.current.onCompleted?.()
      })()

      // Undo puts the rows back AT ONCE, then waits for the completion to be
      // recorded and undoes exactly it. If the undo's answer did not name this
      // consider (it undid something else, or nothing), the server still has
      // these considered: stop pinning them, and a refresh shows the truth.
      let settledOk = false
      const undo = async () => {
        await request
        await callbacksRef.current.onUndo()
        const stray = pinnedRef.current.unconfirmed(all)
        if (stray.length > 0) {
          pinnedRef.current.release(stray)
          void refresh()
        }
      }
      showToast({
        message: message(ids.length + keys.length),
        type: 'success',
        action: {
          label: 'Undo',
          onClick: () => {
            restoreLocally(ids, keys, snapshot)
            void undo().catch(() => undefined)
          },
        },
      })

      try {
        await request
        settledOk = true
      } catch {
        // Put the rows back where they were, and take back the session flag if
        // this was the first one.
        writeGroups(snapshot)
        if (!hadConsidered) setConsideredAny(false)
        showToast({ message: 'Could not complete reminders', type: 'error' })
      } finally {
        // Answered: drawn considered until a payload requested from now on is
        // applied — not merely until the next one lands (`SettlingConsiders`).
        if (settledOk) settlingRef.current.add(all, intent, requestGuard.latest() + 1)
        for (const id of ids) pendingIdsRef.current.delete(id)
        for (const key of keys) pendingPromptsRef.current.delete(key)
        // A refresh after a confirmed completion converges the cache with the
        // server (the recurring case: a considered reminder is gone until its next
        // occurrence, which only the server knows). After a FAILURE too when
        // prompts were involved: the likeliest cause is a page left open past
        // the day's turn (midnight, or the user's "Day starts at" with the task
        // queue on), whose prompt keys are yesterday's and are refused — without
        // a refresh every tap would fail the same way until something else
        // reloaded the list.
        if (settledOk || keys.length > 0) void refresh()
      }
    },
    [
      refresh,
      commitConsidered,
      commitPrompts,
      writeGroups,
      restoreLocally,
      requestGuard,
      ghostLeavingRows,
    ],
  )

  const completeMany = useCallback(
    (tasks: Task[], prompts: QuotaPrompt[] = [], stays: StayCounts = NO_STAYS) => {
      // A Consider all's toast says what it left (RULE REM-BULK-SKIPS-HIGH).
      const note = staysForYou(stays)
      return completeIds(tasks, (n) => `Considered ${n}${note ? ` \u00b7 ${note}` : ''}`, prompts)
    },
    [completeIds],
  )

  /** The circle on a quota prompt: considered for today, no progress. */
  const considerPrompt = useCallback(
    (prompt: QuotaPrompt) =>
      completeIds([], () => `Considered “${prompt.title}”`, [prompt], 'consider'),
    [completeIds],
  )
  /** The square checkbox on a quota prompt: did it — progress, and considered. */
  const didPrompt = useCallback(
    (prompt: QuotaPrompt) => {
      // One check is one (2026-11-04), a daily row's too.
      const next = prompt.current + 1
      return completeIds(
        [],
        () => `Logged “${prompt.title}” · ${next}/${prompt.target}`,
        [prompt],
        'did',
      )
    },
    [completeIds],
  )

  /**
   * Move a prompt to another period (the period chips in its bubble). The
   * row jumps at once; `save` is the quota editor's own write (a PATCH of
   * `quota_prompt_config`, one undo entry, its toast and refresh). The move
   * stays applied to any payload that lands while the PATCH is out, and a
   * failed save refreshes it back to where the server still has it.
   */
  const movePrompt = useCallback(
    async (prompt: QuotaPrompt, toSlotId: number, save: () => Promise<void>) => {
      if (prompt.slot_id === toSlotId) return
      const moves = new Map([[prompt.prompt_key, toSlotId]])
      pendingMovesRef.current.set(prompt.prompt_key, toSlotId)
      writeGroups(applyPromptMoves(groupsRef.current, moves))
      // Only this move's own entry is cleared: a second move of the same row
      // made while this one was out owns the key now.
      const settle = () => {
        if (pendingMovesRef.current.get(prompt.prompt_key) === toSlotId) {
          pendingMovesRef.current.delete(prompt.prompt_key)
        }
      }
      try {
        await save()
        settle()
      } catch {
        // `save` has already said so (its error toast); put the row back.
        settle()
        await refresh()
      }
    },
    [refresh, writeGroups],
  )

  const optimisticDeps = { writeGroups, groupsRef, refresh, callbacksRef }
  const putBack = usePutBack({ ...optimisticDeps, restoringIdsRef, settlingRef })
  const putBackPrompt = usePutBackPrompt({ ...optimisticDeps, restoringPromptsRef, settlingRef })
  const remove = useRemove({ ...optimisticDeps, pendingIdsRef })
  const moveForToday = useMoveForToday({ ...optimisticDeps, dayMovesRef, requestGuard })

  const complete = useCallback(
    (task: Task) => completeIds([task], () => `Considered \u201c${task.title}\u201d`),
    [completeIds],
  )

  /**
   * Create a reminder (POST /api/tasks with the flag). The row is shown the
   * moment the server answers when it is certainly today's — a daily one —
   * so the quick add feels immediate; otherwise the refresh decides where it
   * belongs (today's slot, or "Not today"). Undoable like any creation.
   */
  const create = useCallback(
    async (input: ReminderCreateInput): Promise<Task> => {
      const body: Record<string, unknown> = { title: input.title, is_reminder: true }
      if (input.rrule !== undefined) body.rrule = input.rrule
      if (input.notes) body.notes = input.notes
      if (input.priority) body.priority = input.priority
      if (input.enrich) body.enrich = true
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null
        throw new Error(err?.error || 'Could not add the reminder')
      }
      const task = (await res.json()).data as Task
      setHasAny(true)
      const { timeSlots: slots, timezone: tz } = placementRef.current
      const daily =
        /^FREQ=DAILY(?:;|$)/.test(task.rrule ?? '') && !/INTERVAL=/.test(task.rrule ?? '')
      if (daily && slots && tz) {
        writeGroups(insertIntoGroups(groupsRef.current, task, slots, tz), { hasAny: true })
        void refresh()
      } else {
        await refresh()
      }
      callbacksRef.current.onCompleted?.()
      return task
    },
    [refresh, writeGroups],
  )

  // A slot's "Considered all" sweeps its waiting prompts too — as considered,
  // never as done (Trent's rule: consider-all is never +1) — and leaves its
  // High and Urgent reminders waiting (RULE REM-BULK-SKIPS-HIGH) — but any
  // the user picked by hand (`picked`, the selection).
  const completeGroup = useCallback(
    (group: ReminderGroup, picked?: ReadonlySet<number | string>) => {
      const sweep = bulkSweep([group], picked)
      return completeMany(sweep.reminders, sweep.prompts, sweep.stays)
    },
    [completeMany],
  )

  const unfinished = useMemo(() => unfinishedPeriods(groups), [groups])
  const { now } = usePagerClock(
    (timeSlots ?? []).map((s) => s.start_time),
    timezone,
    useDayStart(),
  )
  const total = groups.reduce((sum, group) => sum + groupWaiting(group), 0)

  return {
    groups,
    total,
    hasAny,
    loading,
    error,
    consideredAny,
    complete,
    completeMany,
    completeGroup,
    considerPrompt,
    didPrompt,
    movePrompt,
    applyUndone,
    hydrated,
    putBack,
    putBackPrompt,
    remove,
    moveForToday,
    unfinished,
    now,
    refresh,
    notToday,
    taskSegments,
    payloadSeq,
    requestSeq: requestGuard.latest,
    create,
  }
}

/** What `useReminders` hands the three small optimistic hooks below. */
interface OptimisticDeps {
  writeGroups: (next: ReminderGroup[]) => void
  groupsRef: React.MutableRefObject<ReminderGroup[]>
  refresh: () => Promise<void>
  callbacksRef: React.MutableRefObject<Pick<UseRemindersOptions, 'onUndo' | 'onCompleted'>>
}

/** A put-back takes its row out of the settling considers (`SettlingConsiders`). */
type SettlingDep = { settlingRef: React.MutableRefObject<SettlingConsiders> }

/**
 * The request half of `useRemove`, `usePutBack` and `usePutBackPrompt`, once
 * each has moved its rows: send the request, show the success toast at once
 * with an Undo that waits for the request to settle (so it can never undo
 * whatever came before), and on failure write `snapshot` back with an error
 * toast. `settle` clears the hook's in-flight mark. The refresh after it runs
 * on success, and after a failure only when `refreshOnFailure` says so — each
 * hook's own policy, passed explicitly rather than defaulted.
 */
async function runOptimisticRequest({
  send,
  message,
  errorMessage,
  snapshot,
  settle,
  refreshOnFailure,
  deps: { writeGroups, refresh, callbacksRef },
}: {
  send: () => Promise<Response>
  message: string
  errorMessage: string
  snapshot: ReminderGroup[]
  settle: () => void
  refreshOnFailure: boolean
  deps: OptimisticDeps
}): Promise<void> {
  const request = (async () => {
    const res = await send()
    if (!res.ok) throw new Error(errorMessage)
    callbacksRef.current.onCompleted?.()
  })()

  let settledOk = false
  showToast({
    message,
    type: 'success',
    action: {
      label: 'Undo',
      onClick: () => {
        void request.then(() => callbacksRef.current.onUndo()).catch(() => undefined)
      },
    },
  })

  try {
    await request
    settledOk = true
  } catch {
    writeGroups(snapshot)
    showToast({ message: errorMessage, type: 'error' })
  } finally {
    settle()
    if (settledOk || refreshOnFailure) void refresh()
  }
}

/** A quota deleted from the Reminders surface, by the prompt row(s) selected. */
export interface DeletedQuota {
  id: number
  title: string
}

/**
 * The delete toast. Reminders alone keep their words; with a quota in it,
 * "Deleted 4 reminders and 2 quotas" (Trent's ruling, 2026-11-12).
 */
export function deletedMessage(tasks: Task[], quotas: DeletedQuota[]): string {
  if (quotas.length === 0)
    return tasks.length === 1
      ? `Moved “${tasks[0].title}” to Trash`
      : `Moved ${tasks.length} reminders to Trash`
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  if (tasks.length === 0)
    return quotas.length === 1
      ? `Deleted quota “${quotas[0].title}”`
      : `Deleted ${count(quotas.length, 'quota')}`
  return `Deleted ${count(tasks.length, 'reminder')} and ${count(quotas.length, 'quota')}`
}

/**
 * Trash one or more reminders — and, from a confirmed selection, the quotas
 * behind selected prompt rows (`DeleteQuotasDialog`) — (POST
 * /api/tasks/bulk/delete — a soft delete,
 * one undo entry). Trent (2026-09-05): the surface had no way to get rid of a
 * reminder. Same optimistic shape as considering: the rows leave at once,
 * the toast's Undo waits for the request, a failure restores the snapshot.
 * The ids ride in `pendingIdsRef` so a refresh landing mid-request does not
 * re-insert them. No refresh after a failure: the snapshot is the truth.
 */
function useRemove({
  pendingIdsRef,
  ...deps
}: OptimisticDeps & { pendingIdsRef: React.MutableRefObject<Set<number>> }) {
  const { writeGroups, groupsRef, refresh, callbacksRef } = deps
  return useCallback(
    async (tasks: Task[], quotas: DeletedQuota[] = []) => {
      // Reminders and quotas in ONE request: one undo entry for the action.
      const ids = [...tasks.map((t) => t.id), ...quotas.map((q) => q.id)]
      if (ids.length === 0) return
      const idSet = new Set(ids)
      for (const id of ids) pendingIdsRef.current.add(id)
      const snapshot = groupsRef.current
      writeGroups(
        snapshot.map((g) => {
          const reminders = g.reminders.filter((r) => !idSet.has(r.id))
          const consideredItems = g.consideredItems.filter((r) => !idSet.has(r.id))
          // A deleted quota takes every one of its prompt rows with it.
          const prompts = g.prompts.filter((p) => !idSet.has(p.task_id))
          if (
            reminders.length === g.reminders.length &&
            consideredItems.length === g.consideredItems.length &&
            prompts.length === g.prompts.length
          )
            return g
          return {
            ...g,
            reminders,
            count: reminders.length,
            consideredItems,
            considered: consideredItems.length,
            prompts,
          }
        }),
      )

      await runOptimisticRequest({
        send: () =>
          fetch('/api/tasks/bulk/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids }),
          }),
        message: deletedMessage(tasks, quotas),
        errorMessage: quotas.length > 0 ? 'Could not delete them' : 'Could not delete reminders',
        snapshot,
        settle: () => {
          for (const id of ids) pendingIdsRef.current.delete(id)
        },
        refreshOnFailure: false,
        deps: { writeGroups, groupsRef, refresh, callbacksRef },
      })
    },
    [writeGroups, groupsRef, refresh, callbacksRef, pendingIdsRef],
  )
}

/**
 * THE ONE-DAY MOVE (2026-11-21, `POST /api/reminders/move`): reminders and
 * quota prompts waiting today, to another period for today only. Trent: a
 * reminder that couldn't be done yet nagged all morning, and "Considered"
 * was the only answer though it still needed doing that day.
 *
 * Optimistic, like a consider: the rows jump to the new period and the toast
 * (the server's own words, `moveMessage`) shows at once. The move is held in
 * `dayMovesRef` (`src/lib/pending-overlay.ts`): drawn over every payload
 * until one REQUESTED AFTER the write answered lands, so a refresh already on
 * its way can't draw the rows back in the period they left.
 *
 * Undo (the toast's) is a move the other way: the rows go back to where they
 * were at once, held there by an entry of its own until a payload from after
 * the undo lands; it waits for the move's request first, so it can never
 * undo whatever came before. A failed move puts the rows back where they
 * were (not the snapshot: other rows may have changed since) and says why —
 * most often an item handled or moved on another device meanwhile.
 */
function useMoveForToday({
  dayMovesRef,
  requestGuard,
  ...deps
}: OptimisticDeps & {
  dayMovesRef: React.MutableRefObject<PendingMap<number | string, number>>
  requestGuard: { latest: () => number }
}) {
  const { writeGroups, groupsRef, refresh, callbacksRef } = deps
  return useCallback(
    async (allTasks: Task[], allPrompts: QuotaPrompt[], to: TimeSlot) => {
      // Where each one is now: Undo's (and a failure's) way back.
      const from = new Map<number | string, number>()
      for (const g of groupsRef.current) {
        if (!g.slot) continue
        for (const r of g.reminders)
          if (allTasks.some((t) => t.id === r.id)) from.set(r.id, g.slot.id)
        for (const p of g.prompts)
          if (allPrompts.some((x) => x.prompt_key === p.prompt_key))
            from.set(p.prompt_key, g.slot.id)
      }
      // One already in `to` stays where it is, left out of the request (the
      // server refuses the whole move for it): Next period into the day's
      // last period with some of the selection there already (RULE
      // RM-MOVE-NEXT, 2026-12-10).
      const stay = new Set([...from].filter(([, slotId]) => slotId === to.id).map(([item]) => item))
      for (const item of stay) from.delete(item)
      const tasks = allTasks.filter((t) => !stay.has(t.id))
      const prompts = allPrompts.filter((p) => !stay.has(p.prompt_key))
      const ids = tasks.map((t) => t.id)
      const keys = prompts.map((p) => p.prompt_key)
      const items = [...from.keys()]
      if (items.length === 0) return
      const back = () => {
        writeGroups(applyDayMoves(groupsRef.current, from))
      }

      const token = nextPendingToken()
      dayMovesRef.current = addPending(dayMovesRef.current, items, to.id, token)
      writeGroups(
        applyDayMoves(groupsRef.current, new Map(items.map((item) => [item, to.id] as const))),
      )

      const request = (async () => {
        const res = await fetch('/api/reminders/move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, prompt_keys: keys, slot_id: to.id }),
        })
        if (!res.ok) {
          const err = (await res.json().catch(() => null)) as { error?: string } | null
          throw new Error(err?.error || 'Could not move it')
        }
        callbacksRef.current.onCompleted?.()
      })()

      const undo = async () => {
        const backToken = nextPendingToken()
        dayMovesRef.current = addPending(dayMovesRef.current, items, (i) => from.get(i)!, backToken)
        back()
        try {
          await request
          await callbacksRef.current.onUndo()
          dayMovesRef.current = settlePending(
            dayMovesRef.current,
            items,
            backToken,
            requestGuard.latest(),
          )
        } catch {
          dayMovesRef.current = dropPending(dayMovesRef.current, items, backToken)
        } finally {
          void refresh()
        }
      }
      showToast({
        // One name per quota, as the server counts them (a daily quota's rows share one).
        message: moveMessage(
          [
            ...tasks.map((t) => t.title),
            ...[...new Map(prompts.map((p) => [p.task_id, p.title])).values()],
          ],
          to.label,
        ),
        type: 'success',
        action: { label: 'Undo', onClick: () => void undo() },
      })

      try {
        await request
        dayMovesRef.current = settlePending(
          dayMovesRef.current,
          items,
          token,
          requestGuard.latest(),
        )
      } catch (err) {
        // Only this move's own entries: an Undo pressed meanwhile owns them now.
        const mine = items.filter((i) => dayMovesRef.current.get(i)?.token === token)
        dayMovesRef.current = dropPending(dayMovesRef.current, items, token)
        writeGroups(
          applyDayMoves(groupsRef.current, new Map(mine.map((i) => [i, from.get(i)!] as const))),
        )
        showToast({
          message: err instanceof Error ? err.message : 'Could not move it',
          type: 'error',
        })
      } finally {
        void refresh()
      }
    },
    [writeGroups, groupsRef, refresh, callbacksRef, dayMovesRef, requestGuard],
  )
}

/**
 * Put a considered thought back (POST /api/tasks/:id/undone — for a
 * recurring reminder that reverses the latest completion). Optimistic the
 * same way as considering: the row returns at once, the toast's Undo waits
 * for the request, a failure restores the snapshot (and does not refresh).
 */
function usePutBack({
  restoringIdsRef,
  settlingRef,
  ...deps
}: OptimisticDeps & SettlingDep & { restoringIdsRef: React.MutableRefObject<Set<number>> }) {
  const { writeGroups, groupsRef, refresh, callbacksRef } = deps
  return useCallback(
    async (task: Task) => {
      const id = task.id
      restoringIdsRef.current.add(id)
      settlingRef.current.release([id])
      const snapshot = groupsRef.current
      writeGroups(
        snapshot.map((g) => {
          if (!g.consideredItems.some((r) => r.id === id)) return g
          const consideredItems = g.consideredItems.filter((r) => r.id !== id)
          const reminders = [...g.reminders, task]
          return {
            ...g,
            reminders,
            count: reminders.length,
            consideredItems,
            considered: consideredItems.length,
          }
        }),
      )

      await runOptimisticRequest({
        send: () => fetch(`/api/tasks/${id}/undone`, { method: 'POST' }),
        message: `Put back “${task.title}”`,
        errorMessage: 'Could not put it back',
        snapshot,
        settle: () => {
          restoringIdsRef.current.delete(id)
        },
        refreshOnFailure: false,
        deps: { writeGroups, groupsRef, refresh, callbacksRef },
      })
    },
    [writeGroups, groupsRef, refresh, callbacksRef, restoringIdsRef, settlingRef],
  )
}

/**
 * Put a handled quota prompt back (POST /api/quota-prompts/restore,
 * 2026-09-25) — `usePutBack`'s shape: the row returns to waiting at once, the
 * toast's Undo waits for the request, a failure restores the snapshot. The
 * count is the server's to change (a did-it's progress comes off, exactly
 * what it added), so the refresh after the request brings the new count.
 * It refreshes after a failure too: the likeliest cause is a page left open
 * past the day's turn (midnight, or the day start), whose keys are
 * yesterday's and are refused, and only the
 * server has today's.
 */
function usePutBackPrompt({
  restoringPromptsRef,
  settlingRef,
  ...deps
}: OptimisticDeps & SettlingDep & { restoringPromptsRef: React.MutableRefObject<Set<string>> }) {
  const { writeGroups, groupsRef, refresh, callbacksRef } = deps
  return useCallback(
    async (prompt: QuotaPrompt) => {
      const key = prompt.prompt_key
      if (restoringPromptsRef.current.has(key)) return
      restoringPromptsRef.current.add(key)
      settlingRef.current.release([key])
      const snapshot = groupsRef.current
      writeGroups(applyPromptRestores(snapshot, new Set([key])))

      await runOptimisticRequest({
        send: () =>
          fetch('/api/quota-prompts/restore', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // `source`: the put-back's −1 is recorded as the web's.
            body: JSON.stringify({ keys: [key], source: 'web' }),
          }),
        message: `Put back “${prompt.title}”`,
        errorMessage: 'Could not put it back',
        snapshot,
        settle: () => {
          restoringPromptsRef.current.delete(key)
        },
        refreshOnFailure: true,
        deps: { writeGroups, groupsRef, refresh, callbacksRef },
      })
    },
    [writeGroups, groupsRef, refresh, callbacksRef, restoringPromptsRef, settlingRef],
  )
}

/**
 * One fetch for everyone. The sidebar, the tab bar and the Reminders top bar
 * all read the cache and all mount at once, so without this each would fire
 * its own `/api/reminders` on the same tick. Concurrent callers share the
 * in-flight request; the next call after it settles starts a fresh one.
 */
let cacheLoad: Promise<void> | null = null
function loadRemindersCache(): Promise<void> {
  if (cacheLoad) return cacheLoad
  cacheLoad = (async () => {
    try {
      const res = await fetch(WEB_REMINDERS_URL)
      if (!res.ok) return
      const json = await res.json()
      setRemindersCache(parseRemindersPayload(json))
    } catch {
      // A badge that stays at its last value beats one that flickers.
    } finally {
      cacheLoad = null
    }
  })()
  return cacheLoad
}

/**
 * The day's numbers (waiting so far, later, considered) for the nav badge and
 * the Reminders top bar, read from the shared cache.
 *
 * Fetches once when nothing is cached, then re-derives whenever the Reminders
 * surface refreshes or completes something (same cache), and re-fetches when
 * the tab regains focus so a stale count never survives a trip away from the
 * app. Deliberately does NOT open its own sync stream — the navs are mounted
 * everywhere, and one EventSource per hook instance would multiply
 * connections; the surface's own stream keeps the cache honest while it is
 * open, and focus covers the rest.
 */
function subscribeToCache(listener: () => void) {
  cacheListeners.add(listener)
  return () => {
    cacheListeners.delete(listener)
  }
}
const readCache = () => remindersCache
/**
 * The groups last loaded, read once without subscribing — for a decision made
 * in an event handler (where a search result's tap goes, `searchResultLift`).
 * Null before the first load.
 */
export const readRemindersGroups = (): ReminderGroup[] | null => remindersCache?.groups ?? null
const readServerCache = () => null

export function useRemindersSummary(timezone: string): RemindersSummary<ReminderGroup> | null {
  // useSyncExternalStore rather than a force-render counter: the cache is
  // module state, and a render that reads it directly is invisible to the
  // React Compiler, which memoises the derived summary on `timezone` alone and
  // leaves every subscriber stuck at its first (empty) value. As a store
  // snapshot it is a real render input, so the summary recomputes when it
  // changes and only then.
  const cache = useSyncExternalStore(subscribeToCache, readCache, readServerCache)
  const dayStart = useDayStart()
  useEffect(() => {
    if (remindersCache === null) void loadRemindersCache()
    const onFocus = () => void loadRemindersCache()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  return cache ? summarizeReminders(cache.groups, timezone, new Date(), dayStart) : null
}

/** The nav badge number: reminders waiting in slots that have started, plus Anytime. */
export function useRemindersBadge(timezone: string): number {
  return useRemindersSummary(timezone)?.waitingSoFar ?? 0
}
