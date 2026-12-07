/**
 * The overdue checker and the badge agree on what is overdue (CORE-2).
 *
 * `currently-due.ts` is "the one place that answers it"; the overdue checker
 * (overdue-checker.ts) feeds the same question to every notifiable user each
 * minute and hands each user's count to the badge-only push. Its count must
 * be exactly `countCurrentlyDue` — the number the badge path and the sweep use
 * — on every kind of row that is in or out: a deck with a target and one
 * without, a quota (one with a target of 1 too), a reminder, an undated repeat (today's occurrence from
 * its rule), an archived task, a task not due yet; and the checker never
 * reaches a user with notifications off, whatever they have overdue.
 *
 * THE CLOCK, frozen at Thu 2026-01-15 10:07 America/Chicago, a minute that is
 * no notification minute for any row here (their first pushes were before
 * it, their first repeats come at 10:30 — the 30-minute P0 rung's marks), so
 * the checker sends nothing visible and its counts go out as badge-only
 * pushes, which this test reads. The test asserts that premise first.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('@/core/notifications/apns', async (orig) => ({
  ...(await orig<typeof import('@/core/notifications/apns')>()),
  isApnsConfigured: vi.fn(() => true),
  sendApnsBadgeUpdate: vi.fn(async () => undefined),
}))

import { getDb } from '@/core/db'
import { sendApnsBadgeUpdate } from '@/core/notifications/apns'
import { planOverdueSends } from '@/core/notifications/overdue-checker'
import { resetBadgeState } from '@/core/notifications/badge-state'
import { countCurrentlyDue, getCurrentlyDueTaskIds } from '@/core/tasks/currently-due'
import { setupTestDb, teardownTestDb, seedTestUser, TEST_USER_ID } from '../helpers/setup'

const FROZEN = new Date('2026-01-15T16:07:00.000Z')
const OFF_USER = 2
const ago = (minutes: number) => new Date(FROZEN.getTime() - minutes * 60_000).toISOString()

let nextId = 1
function row(userId: number, fields: Record<string, unknown>): number {
  const id = nextId++
  const cols = { id, title: `Synthetic ${id}`, user_id: userId, project_id: userId, ...fields }
  const names = Object.keys(cols)
  getDb()
    .prepare(`INSERT INTO tasks (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(cols))
  return id
}

describe('the overdue checker counts what currently-due counts', () => {
  beforeEach(() => {
    vi.setSystemTime(FROZEN)
    setupTestDb()
    seedTestUser(OFF_USER, 'off@example.com')
    const db = getDb()
    db.prepare(`UPDATE users SET notifications_enabled = 1 WHERE id = ?`).run(TEST_USER_ID)
    db.prepare(`UPDATE users SET notifications_enabled = 0 WHERE id = ?`).run(OFF_USER)
    db.prepare(
      `INSERT OR IGNORE INTO projects (id, name, owner_id, shared, sort_order) VALUES (?, 'Inbox', ?, 0, 0)`,
    ).run(OFF_USER, OFF_USER)
    resetBadgeState()
    vi.mocked(sendApnsBadgeUpdate).mockClear()
    nextId = 1
  })

  afterEach(() => {
    vi.useRealTimers()
    teardownTestDb()
  })

  test('one badge count per notifiable user, equal to countCurrentlyDue; none for a user with notifications off', async () => {
    const u = TEST_USER_ID
    const oneOff = row(u, { due_at: ago(10.5) })
    const older = row(u, { due_at: ago(20.5) })
    const deckWithTarget = row(u, { due_at: ago(5.5), on_deck_day: '2026-01-15' })
    row(u, { due_at: null, on_deck_day: '2026-01-15' }) // a deck with no target
    row(u, { due_at: ago(30.5), is_tracked: 1, progress_target: 3 }) // a quota
    row(u, { due_at: ago(30.5), is_tracked: 1, progress_target: 1 }) // a quota of 1: is_tracked alone keeps it out
    row(u, { due_at: ago(30.5), is_reminder: 1 }) // a reminder
    const undatedRepeat = row(u, {
      due_at: null,
      rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=13',
      anchor_time: '08:13',
    })
    row(u, { due_at: ago(30.5), archived_at: ago(1) }) // archived
    row(u, { due_at: new Date(FROZEN.getTime() + 3 * 3_600_000).toISOString() }) // not yet
    row(OFF_USER, { due_at: ago(10.5) }) // notifications off

    const due = getCurrentlyDueTaskIds(u, FROZEN)
    expect(due.sort((a, b) => a - b)).toEqual(
      [oneOff, older, deckWithTarget, undatedRepeat].sort((a, b) => a - b),
    )
    expect(countCurrentlyDue(OFF_USER, FROZEN)).toBe(1)

    const plan = planOverdueSends(FROZEN, { apns: true, webPush: false })
    // The premise: nothing visible this minute, so every count is a badge-only push.
    expect(plan.sends).toEqual([])
    await plan.after!()

    expect(vi.mocked(sendApnsBadgeUpdate).mock.calls).toEqual([[u, countCurrentlyDue(u, FROZEN)]])
    expect(countCurrentlyDue(u, FROZEN)).toBe(4)
  })
})
