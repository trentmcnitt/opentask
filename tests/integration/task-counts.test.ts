import { describe, test, expect, beforeAll } from 'vitest'
import { DateTime } from 'luxon'
import { apiFetch, resetTestData } from './helpers'

const TZ = 'America/Chicago'

/** Noon in User A's zone on the latest day whose noon has passed (pin at or before real now). */
function pinnedNoon(): DateTime {
  const now = DateTime.now().setZone(TZ)
  const noon = now.set({ hour: 12, minute: 0, second: 0, millisecond: 0 })
  return noon > now ? noon.minus({ days: 1 }) : noon
}

describe('Task counts', () => {
  beforeAll(async () => {
    await resetTestData()
  })

  test('GET /api/tasks/counts agrees with the task list', async () => {
    // The Tasks page counts everything but reminders (§6), and so do the counts.
    const all = (await (await apiFetch('/api/tasks?limit=500')).json()).data.tasks
    const list = all.filter((t: { is_reminder: boolean }) => !t.is_reminder)
    const res = await apiFetch('/api/tasks/counts')
    expect(res.status).toBe(200)
    const counts = (await res.json()).data
    expect(counts.total).toBe(list.length)
    const now = Date.now()
    const overdue = list.filter(
      (t: { due_at: string | null }) => t.due_at && Date.parse(t.due_at) < now,
    )
    expect(counts.overdue).toBe(overdue.length)
    expect(counts.today).toBeLessThanOrEqual(counts.total)
  })

  /**
   * Exact numbers on a pinned clock (the server's, `/api/test/clock`): noon,
   * with one task due later that day, one an hour late, and one late since
   * the day before. Today counts what is due in the day, late or not; overdue
   * counts what is late, whatever its day. The seeded tasks are due on the
   * real clock's tomorrow, after the pinned day, so they add to the total
   * only.
   */
  test('GET /api/tasks/counts: exact overdue and today on a pinned noon', async () => {
    const noon = pinnedNoon()
    const pin = await apiFetch('/api/test/clock', {
      method: 'POST',
      body: { now: noon.toUTC().toISO() },
    })
    expect(pin.status).toBe(200)
    try {
      for (const due of [
        noon.plus({ hours: 3 }),
        noon.minus({ hours: 1 }),
        noon.minus({ days: 1 }),
      ]) {
        const res = await apiFetch('/api/tasks', {
          method: 'POST',
          body: { title: `Counted ${due.toISO()}`, due_at: due.toUTC().toISO(), enrich: false },
        })
        expect(res.status).toBe(201)
      }
      const counts = (await (await apiFetch('/api/tasks/counts')).json()).data
      // Seven seeded tasks of User A (none a reminder or quota), plus these three.
      expect(counts).toEqual({ total: 10, overdue: 2, today: 2 })
    } finally {
      await apiFetch('/api/test/clock', { method: 'POST', body: { now: null } })
    }
  })
})
