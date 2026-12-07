/**
 * QP-010..: quota prompts — which prompts a day has, where they sit, and what
 * the two actions do (quota reminders, 2026-09-24).
 *
 * The test user has the five default periods: Early morning 07:00, Morning
 * 09:00, Midday 12:00, Afternoon 16:00, Evening 20:30. The clock is frozen on
 * Thursday 2026-01-15, 10:00 Chicago.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { getDb } from '@/core/db'
import { createTask, getTaskById, bulkDone, updateTask, rolloverTrackedPeriods } from '@/core/tasks'
import { incrementProgress } from '@/core/tasks/progress'
import { getQuotaPromptsBySlot, type QuotaPrompt } from '@/core/tasks/quota-prompts'
import { actOnPrompts } from '@/core/tasks/quota-prompt-actions'
import { listTimeSlots } from '@/core/time-slots'
import { deleteTimeSlot } from '@/core/time-slots/edit'
import { executeUndo, executeRedo } from '@/core/undo'
import { validateTaskUpdate } from '@/core/validation'
import { promptKey } from '@/lib/quota-prompts'
import {
  setupTestDb,
  teardownTestDb,
  seedTestUser,
  seedTestProject,
  seedTestLabels,
  TEST_TIMEZONE,
  TEST_USER_ID,
} from '../helpers/setup'

const THU = new Date('2026-01-15T16:00:00Z')
const TODAY = '2026-01-15'
const base = { userId: TEST_USER_ID, userTimezone: TEST_TIMEZONE }

function quota(title: string, rrule: string | null, target: number, extra = {}) {
  return createTask({
    ...base,
    input: {
      title,
      ...(rrule ? { rrule } : {}),
      progress_target: target,
      is_tracked: true,
      ...extra,
    },
  })
}

function slotId(label: string): number {
  const slot = listTimeSlots(TEST_USER_ID).find((s) => s.label === label)
  if (!slot) throw new Error(`no slot ${label}`)
  return slot.id
}

/** Every prompt today, flattened, with the label of the period it sits in. */
function prompts(now: Date = THU): (QuotaPrompt & { slot: string | null })[] {
  const labels = new Map(listTimeSlots(TEST_USER_ID).map((s) => [s.id, s.label]))
  const out: (QuotaPrompt & { slot: string | null })[] = []
  for (const [id, list] of getQuotaPromptsBySlot(TEST_USER_ID, TEST_TIMEZONE, now)) {
    for (const p of list) out.push({ ...p, slot: id === null ? null : (labels.get(id) ?? null) })
  }
  return out
}

function setUserDefault(id: number | null) {
  getDb().prepare('UPDATE users SET quota_prompt_slot_id = ? WHERE id = ?').run(id, TEST_USER_ID)
}

function configure(taskId: number, config: object | null) {
  updateTask({
    ...base,
    taskId,
    input: validateTaskUpdate({ quota_prompt_config: config }),
  })
}

/** Every block: a fresh database, the clock frozen, the kill switch unset. */
function freshDay() {
  beforeEach(() => {
    vi.setSystemTime(THU)
    setupTestDb()
    delete process.env.OPENTASK_QUOTA_PROMPTS
  })
  afterEach(() => {
    vi.useRealTimers()
    delete process.env.OPENTASK_QUOTA_PROMPTS
    teardownTestDb()
  })
}

const act = (key: string, did: boolean) => actOnPrompts({ ...base, actions: [{ key, did }] })

describe('Quota prompts — placement', () => {
  freshDay()

  test('QP-010: a weekly quota prompts once, in the first period by default', () => {
    const q = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    expect(prompts()).toEqual([
      expect.objectContaining({
        prompt_key: promptKey(q.id, 0, TODAY),
        task_id: q.id,
        number: null,
        title: 'Cook vegetables',
        current: 0,
        target: 5,
        period: 'WEEKLY',
        considered: false,
        done: false,
        slot: 'Early morning',
      }),
    ])
  })

  test("QP-011: the quota's slot, else the user default; a deleted slot's prompts go to the NEAREST slot, and undo puts them back", () => {
    const q = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    const follower = quota('Read', 'FREQ=WEEKLY', 3) // no slot of its own: follows the default
    setUserDefault(slotId('Morning'))
    const slotOf = (id: number) => prompts().find((p) => p.task_id === id)!.slot
    expect(slotOf(q.id)).toBe('Morning')

    const afternoon = slotId('Afternoon')
    configure(q.id, { slot_id: afternoon })
    expect(slotOf(q.id)).toBe('Afternoon')

    // Trent, 2026-09-25: prompts move the way reminders do. Afternoon (16:00)
    // is nearest Midday (12:00, 4h) rather than Evening (20:30, 4½h) — NOT the
    // user's default, which the old read-time fallback picked.
    const removed = deleteTimeSlot({ ...base, slotId: afternoon })
    expect(removed.quotas_moved).toBe(1)
    expect(slotOf(q.id)).toBe('Midday')
    expect(getTaskById(q.id)!.quota_prompt_config).toEqual({ slot_id: slotId('Midday') })

    // The user's default is a stored id too: Morning (09:00) → Early morning
    // (07:00, 2h) rather than Midday (3h), and the quota following it goes along.
    const morning = slotId('Morning')
    deleteTimeSlot({ ...base, slotId: morning })
    expect(slotOf(follower.id)).toBe('Early morning')
    const readDefault = () =>
      (
        getDb()
          .prepare('SELECT quota_prompt_slot_id AS id FROM users WHERE id = ?')
          .get(TEST_USER_ID) as { id: number | null }
      ).id
    expect(readDefault()).toBe(slotId('Early morning'))

    // Each undo brings its slot back under its old id, and the placement with it.
    executeUndo(TEST_USER_ID)
    expect(readDefault()).toBe(morning)
    expect(slotOf(follower.id)).toBe('Morning')
    executeUndo(TEST_USER_ID)
    expect(getTaskById(q.id)!.quota_prompt_config).toEqual({ slot_id: afternoon })
    expect(slotOf(q.id)).toBe('Afternoon')

    // Redo repeats the move.
    executeRedo(TEST_USER_ID)
    expect(slotOf(q.id)).toBe('Midday')
  })

  test('QP-012: a daily quota spreads its numbers, one row per period, showing progress', () => {
    setUserDefault(slotId('Morning'))
    const q = quota('Daily Stretch', 'FREQ=DAILY', 2)
    const rows = prompts()
    expect(rows.map((p) => [p.slot, p.number, p.prompt_key])).toEqual([
      ['Morning', 1, promptKey(q.id, 1, TODAY)],
      ['Midday', 2, promptKey(q.id, 2, TODAY)],
    ])

    incrementProgress({ userId: TEST_USER_ID, taskId: q.id })
    const after = prompts()
    expect(after.map((p) => [p.number, p.current, p.done])).toEqual([
      [1, 1, true],
      [2, 1, false],
    ])
  })

  test('QP-013: numbers past the last period clamp there, never wrapping to the morning — a row each', () => {
    setUserDefault(slotId('Midday'))
    quota('Water', 'FREQ=DAILY', 7)
    // Rows never merge (2026-11-04): the five clamped into Evening are five rows.
    expect(prompts().map((p) => [p.slot, p.number])).toEqual([
      ['Midday', 1],
      ['Afternoon', 2],
      ['Evening', 3],
      ['Evening', 4],
      ['Evening', 5],
      ['Evening', 6],
      ['Evening', 7],
    ])
  })

  test('QP-014: per-number overrides win; an override to a deleted slot moves to the nearest slot', () => {
    const q = quota('Daily Stretch', 'FREQ=DAILY', 2)
    configure(q.id, { numbers: { '1': slotId('Evening'), '2': slotId('Evening') } })
    expect(prompts().map((p) => [p.slot, p.number])).toEqual([
      ['Evening', 1],
      ['Evening', 2],
    ])

    // #2 alone in Afternoon, and then Afternoon is deleted: the override is
    // repointed to Midday (nearest 16:00), as a boundary reminder would be.
    // #1 was never placed by hand, so it stays derived (the first period).
    configure(q.id, { numbers: { '2': slotId('Afternoon') } })
    deleteTimeSlot({
      userId: TEST_USER_ID,
      userTimezone: TEST_TIMEZONE,
      slotId: slotId('Afternoon'),
    })
    expect(prompts().map((p) => [p.slot, p.number])).toEqual([
      ['Early morning', 1],
      ['Midday', 2],
    ])
    expect(getTaskById(q.id)!.quota_prompt_config).toEqual({
      numbers: { '2': slotId('Midday') },
    })
  })

  test('QP-015: a weekly prompt is done for today once progress is logged from anywhere', () => {
    const q = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    incrementProgress({ userId: TEST_USER_ID, taskId: q.id })
    expect(prompts()[0]).toMatchObject({ current: 1, done: true })

    // Tomorrow it asks again.
    const fri = new Date('2026-01-16T16:00:00Z')
    vi.setSystemTime(fri)
    expect(prompts(fri)[0]).toMatchObject({
      prompt_key: promptKey(q.id, 0, '2026-01-16'),
      current: 1,
      done: false,
    })
  })

  test('QP-016: once met, a weekly prompt is gone until the period resets', () => {
    const q = quota('Date night', 'FREQ=WEEKLY', 1)
    incrementProgress({ userId: TEST_USER_ID, taskId: q.id })
    expect(prompts()).toHaveLength(1) // met today: still today's, handled

    const fri = new Date('2026-01-16T16:00:00Z')
    vi.setSystemTime(fri)
    expect(prompts(fri)).toHaveLength(0)
  })
})

describe('Quota prompts — which quotas prompt', () => {
  freshDay()

  test('QP-017: yearly and period-less quotas are off by default; the switch overrides', () => {
    const yearly = quota('Physical', 'FREQ=YEARLY', 1)
    // Period-less quotas can no longer be created (QUOTA_PERIOD_MESSAGE); a
    // legacy row is still read harmlessly, so one is made the way it arose.
    const loose = quota('Loose count', 'FREQ=WEEKLY', 3)
    getDb().prepare('UPDATE tasks SET rrule = NULL WHERE id = ?').run(loose.id)
    const weekly = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    expect(prompts().map((p) => p.task_id)).toEqual([weekly.id])

    configure(yearly.id, { enabled: true })
    configure(weekly.id, { enabled: false })
    expect(prompts().map((p) => p.task_id)).toEqual([yearly.id])
  })

  test('QP-018: daily with INTERVAL=2 prompts once a day, like a non-daily quota', () => {
    const q = quota('Stretch', 'FREQ=DAILY;INTERVAL=2', 3)
    expect(prompts()).toEqual([
      expect.objectContaining({ prompt_key: promptKey(q.id, 0, TODAY), number: null }),
    ])
  })

  test("QP-019: another user's quota in a shared project never prompts", () => {
    seedTestUser(2, 'casey@example.com', TEST_TIMEZONE)
    seedTestProject(2, 'Family', 2, true)
    createTask({
      userId: 2,
      userTimezone: TEST_TIMEZONE,
      input: { title: "Casey's walks", rrule: 'FREQ=WEEKLY', progress_target: 3, project_id: 2 },
    })
    expect(prompts()).toEqual([])
  })

  test('QP-020: the user switch and the server kill switch each hide every prompt', () => {
    quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    expect(prompts()).toHaveLength(1)

    getDb().prepare('UPDATE users SET quota_prompts_enabled = 0 WHERE id = ?').run(TEST_USER_ID)
    expect(prompts()).toEqual([])
    getDb().prepare('UPDATE users SET quota_prompts_enabled = 1 WHERE id = ?').run(TEST_USER_ID)

    process.env.OPENTASK_QUOTA_PROMPTS = 'off'
    expect(prompts()).toEqual([])
    process.env.OPENTASK_QUOTA_PROMPTS = 'on'
    expect(prompts()).toHaveLength(1)
  })

  test('QP-021: the stripe is the label colour, and green is never spent', () => {
    seedTestLabels(['kids', 'health'])
    getDb()
      .prepare('UPDATE users SET label_config = ? WHERE id = ?')
      .run(
        JSON.stringify([
          { name: 'kids', color: 'blue' },
          { name: 'health', color: 'green' },
        ]),
        TEST_USER_ID,
      )
    quota('Read to kids', 'FREQ=WEEKLY', 3, { labels: ['kids'] })
    quota('Run', 'FREQ=WEEKLY', 3, { labels: ['health'] })
    quota('Plain', 'FREQ=WEEKLY', 3)
    const colors = Object.fromEntries(prompts().map((p) => [p.title, p.stripe_color]))
    expect(colors).toEqual({ 'Read to kids': 'blue', Run: null, Plain: null })
  })

  test('QP-076: has_notes marks a quota with notes; blank notes are no notes', () => {
    quota('Cook', 'FREQ=WEEKLY', 3, { notes: 'The good pan' })
    quota('Stretch', 'FREQ=WEEKLY', 3, { notes: '  \n ' })
    quota('Read', 'FREQ=WEEKLY', 3)
    const flags = Object.fromEntries(prompts().map((p) => [p.title, p.has_notes]))
    expect(flags).toEqual({ Cook: true, Stretch: false, Read: false })
  })

  test('QP-085: a period lists its prompts Urgent→None, alphabetical within a priority, and acting on one never reorders the rest', () => {
    // Titles chosen so alphabetical order is the reverse of priority order.
    quota('Apple', 'FREQ=WEEKLY', 3) // None
    quota('Zebra', 'FREQ=WEEKLY', 3, { priority: 4 }) // Urgent
    quota('Mango', 'FREQ=WEEKLY', 3, { priority: 3 }) // High
    quota('Banana', 'FREQ=WEEKLY', 3, { priority: 4 }) // Urgent, before Zebra
    const order = () => prompts().map((p) => [p.slot, p.title, p.priority])
    const expected = [
      ['Early morning', 'Banana', 4],
      ['Early morning', 'Zebra', 4],
      ['Early morning', 'Mango', 3],
      ['Early morning', 'Apple', 0],
    ]
    expect(order()).toEqual(expected)

    // Considering one, a did-it on another and a +1 on a third leave every
    // row where it was: none of them touches priority, title or id.
    const byTitle = (title: string) => prompts().find((p) => p.title === title)!
    act(byTitle('Zebra').prompt_key, false)
    expect(byTitle('Zebra').considered).toBe(true)
    expect(order()).toEqual(expected)
    act(byTitle('Apple').prompt_key, true)
    expect(byTitle('Apple').done).toBe(true)
    expect(order()).toEqual(expected)
    incrementProgress({ userId: TEST_USER_ID, taskId: byTitle('Mango').task_id })
    expect(order()).toEqual(expected)
  })

  test("QP-022: at 00:02, before the cron, yesterday's met daily reads 0 and is not done", () => {
    const q = quota('Daily Stretch', 'FREQ=DAILY', 1)
    incrementProgress({ userId: TEST_USER_ID, taskId: q.id }) // anchors + met Thursday
    const fri0002 = new Date('2026-01-16T06:02:00Z')
    vi.setSystemTime(fri0002)
    expect(prompts(fri0002)).toEqual([
      expect.objectContaining({ current: 0, done: false, considered: false }),
    ])
  })
})

describe('Quota prompts — actions', () => {
  freshDay()

  test('QP-030: consider hides the prompt for today without logging progress; undo restores it', () => {
    const q = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    const key = promptKey(q.id, 0, TODAY)
    act(key, false)
    expect(prompts()[0]).toMatchObject({ considered: true, done: false, current: 0 })
    expect(getTaskById(q.id)!.progress_current).toBe(0)

    executeUndo(TEST_USER_ID)
    expect(prompts()[0]).toMatchObject({ considered: false, done: false })
    executeRedo(TEST_USER_ID)
    expect(prompts()[0].considered).toBe(true)
  })

  test('QP-031: did-it on a weekly prompt is +1, considered, and idempotent', () => {
    const q = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    const key = promptKey(q.id, 0, TODAY)
    act(key, true)
    act(key, true)
    expect(getTaskById(q.id)!.progress_current).toBe(1)
    expect(prompts()[0]).toMatchObject({ considered: true, done: true, current: 1 })

    // Progress events record what was applied: one +1.
    const events = getDb()
      .prepare('SELECT delta FROM progress_events WHERE task_id = ?')
      .all(q.id) as { delta: number }[]
    expect(events).toEqual([{ delta: 1 }])
  })

  test('QP-032: did-it on a daily row logs +1 and ticks that row only — once per row (Trent, 2026-11-04)', () => {
    setUserDefault(slotId('Morning'))
    const q = quota('Daily Stretch', 'FREQ=DAILY', 3)
    // The 2nd at 0: one, not two — and the 1st still waits.
    act(promptKey(q.id, 2, TODAY), true)
    expect(getTaskById(q.id)!.progress_current).toBe(1)
    expect(prompts().map((p) => [p.number, p.done])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ])
    act(promptKey(q.id, 1, TODAY), true)
    expect(getTaskById(q.id)!.progress_current).toBe(2)
    // The same row again (a double tap, a retry, a second device): nothing.
    act(promptKey(q.id, 2, TODAY), true)
    expect(getTaskById(q.id)!.progress_current).toBe(2)
    expect(prompts().map((p) => [p.number, p.done])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ])
  })

  test('QP-033: undo of a did-it restores the count AND the prompt', () => {
    const q = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    act(promptKey(q.id, 0, TODAY), true)
    executeUndo(TEST_USER_ID)
    expect(getTaskById(q.id)!.progress_current).toBe(0)
    expect(prompts()[0]).toMatchObject({ considered: false, done: false, current: 0 })
  })
})

describe('Quota prompts — batches and refusals', () => {
  freshDay()

  test('QP-034: stale, foreign and malformed keys refuse the whole batch', () => {
    const q = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    const good = promptKey(q.id, 0, TODAY)
    const yesterday = promptKey(q.id, 0, '2026-01-14')
    expect(() =>
      actOnPrompts({
        ...base,
        actions: [
          { key: good, did: true },
          { key: yesterday, did: true },
        ],
      }),
    ).toThrow(/stale/)
    expect(getTaskById(q.id)!.progress_current).toBe(0)

    expect(() => act('nonsense', false)).toThrow()
    expect(() => act(promptKey(q.id, 3, TODAY), false)).toThrow() // weekly has no numbers
    const daily = quota('Walks', 'FREQ=DAILY', 2)
    expect(() => act(promptKey(daily.id, 3, TODAY), true)).toThrow() // only 1..2

    seedTestUser(2, 'casey@example.com', TEST_TIMEZONE)
    seedTestProject(2, 'Family', 2, true)
    const theirs = createTask({
      userId: 2,
      userTimezone: TEST_TIMEZONE,
      input: { title: 'Theirs', rrule: 'FREQ=WEEKLY', progress_target: 3, project_id: 2 },
    })
    expect(() => act(promptKey(theirs.id, 0, TODAY), true)).toThrow()
  })

  test('QP-035: a mixed bulk commit is one transaction and one undo entry', () => {
    const reminder = createTask({
      ...base,
      input: { title: 'Breathe', is_reminder: true, rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' },
    })
    const weekly = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    const daily = quota('Daily Stretch', 'FREQ=DAILY', 2)
    const before = (getDb().prepare('SELECT COUNT(*) AS n FROM undo_log').get() as { n: number }).n

    const result = bulkDone({
      ...base,
      taskIds: [reminder.id],
      prompts: [
        { key: promptKey(weekly.id, 0, TODAY), did: false },
        { key: promptKey(daily.id, 1, TODAY), did: true },
      ],
    })
    expect(result).toMatchObject({ tasksAffected: 1, promptsConsidered: 1, promptsDid: 1 })
    expect(getTaskById(daily.id)!.progress_current).toBe(1)
    const after = (getDb().prepare('SELECT COUNT(*) AS n FROM undo_log').get() as { n: number }).n
    expect(after).toBe(before + 1)

    // One undo takes all three back.
    executeUndo(TEST_USER_ID)
    expect(getTaskById(daily.id)!.progress_current).toBe(0)
    expect(getTaskById(reminder.id)!.completion_count).toBe(0)
    expect(prompts().every((p) => !p.considered && !p.done)).toBe(true)
  })

  test('QP-036: bulk complete with prompts only, and bare quota ids still refused', () => {
    const weekly = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    const result = bulkDone({
      ...base,
      taskIds: [],
      prompts: [{ key: promptKey(weekly.id, 0, TODAY), did: false }],
    })
    expect(result).toMatchObject({ tasksAffected: 0, promptsConsidered: 1 })
    expect(() => bulkDone({ ...base, taskIds: [weekly.id] })).toThrow(/quota/i)
  })

  test('QP-038: a did-it taken back with a −1 brings the weekly prompt back WAITING, and can be done again', () => {
    const q = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    const key = promptKey(q.id, 0, TODAY)
    act(key, true)
    incrementProgress({ userId: TEST_USER_ID, taskId: q.id, delta: -1 })
    // Waiting, not just not-done: the −1 took back what the did-it logged,
    // so its implied "considered" goes too (Trent, 2026-09-25).
    expect(prompts()[0]).toMatchObject({ done: false, considered: false, current: 0 })
    act(key, true)
    expect(getTaskById(q.id)!.progress_current).toBe(1)
  })

  test('QP-039: a +1 from a chip ticks the earliest open row; a daily did-it after it adds one, never a gap', () => {
    setUserDefault(slotId('Morning'))
    const q = quota('Daily Stretch', 'FREQ=DAILY', 3)
    incrementProgress({ userId: TEST_USER_ID, taskId: q.id })
    expect(prompts().map((p) => [p.number, p.done])).toEqual([
      [1, true],
      [2, false],
      [3, false],
    ])
    act(promptKey(q.id, 3, TODAY), true)
    expect(getTaskById(q.id)!.progress_current).toBe(2)
    expect(prompts().map((p) => [p.number, p.done])).toEqual([
      [1, true],
      [2, false],
      [3, true],
    ])
    const deltas = getDb()
      .prepare('SELECT delta FROM progress_events WHERE task_id = ? ORDER BY id')
      .all(q.id) as { delta: number }[]
    expect(deltas.map((d) => d.delta)).toEqual([1, 1])
  })

  test('QP-040: a stale prompt key refuses a mixed bulk commit, reminders included', () => {
    const reminder = createTask({
      ...base,
      input: { title: 'Breathe', is_reminder: true, rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' },
    })
    const q = quota('Cook vegetables', 'FREQ=WEEKLY', 5)
    expect(() =>
      bulkDone({
        ...base,
        taskIds: [reminder.id],
        prompts: [{ key: promptKey(q.id, 0, '2026-01-14'), did: false }],
      }),
    ).toThrow(/stale/)
    expect(getTaskById(reminder.id)!.completion_count).toBe(0)
  })

  test("QP-037: undo and redo of a did-it after the period rolled over leave the new day's count alone", () => {
    const q = quota('Daily Stretch', 'FREQ=DAILY', 3)
    rolloverTrackedPeriods(THU) // anchored to Thursday
    // Thursday: +1 from the chip, then the did-it, so the did-it's "before" count is 1, not
    // the 0 a fresh period also has (with a 0 before, undo restoring it is invisible).
    incrementProgress({ userId: TEST_USER_ID, taskId: q.id })
    act(promptKey(q.id, 1, TODAY), true)
    expect(getTaskById(q.id)!.progress_current).toBe(2)

    // Friday: the rollover only, nothing logged yet.
    const fri = new Date('2026-01-16T16:00:00Z')
    vi.setSystemTime(fri)
    rolloverTrackedPeriods(fri)
    expect(getTaskById(q.id)!.progress_current).toBe(0)

    // The did-it belongs to Thursday's closed period: undo and redo are no-ops on Friday.
    expect(executeUndo(TEST_USER_ID)).not.toBeNull()
    expect(getTaskById(q.id)!.progress_current).toBe(0)
    expect(executeRedo(TEST_USER_ID)).not.toBeNull()
    expect(getTaskById(q.id)!.progress_current).toBe(0)
    // Friday's prompts are all waiting.
    expect(prompts(fri).every((p) => !p.considered && !p.done && p.current === 0)).toBe(true)
  })
})
