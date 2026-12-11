import { describe, expect, test } from 'vitest'
import {
  bulkSweep,
  bulkTakesReminder,
  checkAllIds,
  checkAllNote,
  leftForYou,
  stayCounts,
  staysForYou,
} from '@/lib/bulk-consider'
import { allChecked, checkAllNext } from '@/lib/check-all'
import { considerAllWords } from '@/lib/consider-all-words'
import type { QuotaPrompt } from '@/lib/quota-prompts'

/** Invented rows: a period's waiting reminders, highest priority first (the server's order). */
const urgent = { id: 1, priority: 4, title: 'Call the vet back' }
const high = { id: 2, priority: 3, title: 'Water the tomatoes' }
const medium = { id: 3, priority: 2, title: 'Stretch for five minutes' }
const low = { id: 4, priority: 1, title: 'Tidy the desk' }
const none = { id: 5, priority: 0, title: 'Refill the bird feeder' }

function prompt(key: string, priority: number, handled = false): QuotaPrompt {
  return {
    prompt_key: key,
    task_id: 90,
    title: 'Read a chapter',
    priority,
    considered: handled,
    done: false,
  } as unknown as QuotaPrompt
}

describe('REM-BULK-SKIPS-HIGH: Consider all and Check all leave High and Urgent reminders', () => {
  test('High and Urgent are left; Medium, Low and None are taken', () => {
    expect([urgent, high, medium, low, none].map(bulkTakesReminder)).toEqual([
      false,
      false,
      true,
      true,
      true,
    ])
    expect(bulkTakesReminder({})).toBe(true)
    expect(bulkTakesReminder({ priority: null })).toBe(true)
  })

  test('a period sweep takes the rest and every waiting prompt, whatever its quota’s priority', () => {
    const sweep = bulkSweep([
      {
        reminders: [high, medium, low],
        prompts: [prompt('q:90:1', 4), prompt('q:91:1', 0), prompt('q:92:1', 1, true)],
      },
    ])
    expect(sweep.reminders.map((r) => r.id)).toEqual([3, 4])
    expect(sweep.prompts.map((p) => p.prompt_key)).toEqual(['q:90:1', 'q:91:1'])
    expect(sweep.stays).toEqual({ urgent: 0, high: 1 })
    expect(sweep.count).toBe(4)
  })

  test('so far: every started period, the stays added up', () => {
    const sweep = bulkSweep([
      { reminders: [urgent, low], prompts: [] },
      { reminders: [high, high, none], prompts: [] },
    ])
    expect(sweep.reminders.map((r) => r.id)).toEqual([4, 5])
    expect(sweep.stays).toEqual({ urgent: 1, high: 2 })
  })

  test('a High picked by hand goes along with the sweep; the rest stay', () => {
    const sweep = bulkSweep(
      [
        { reminders: [urgent, high, low], prompts: [] },
        { reminders: [{ id: 9, priority: 3, title: 'Feed the cat' }], prompts: [] },
      ],
      new Set<number | string>([2, 'q:90:1']),
    )
    expect(sweep.reminders.map((r) => r.id)).toEqual([2, 4])
    expect(sweep.stays).toEqual({ urgent: 1, high: 1 })
    // Nothing picked: the default.
    expect(bulkSweep([{ reminders: [high], prompts: [] }]).count).toBe(0)
  })

  test('only High and Urgent waiting: nothing to sweep', () => {
    const sweep = bulkSweep([{ reminders: [urgent, high], prompts: [] }])
    expect(sweep.count).toBe(0)
    expect(sweep.stays).toEqual({ urgent: 1, high: 1 })
  })

  test('the words: what stays, Urgent first, the verb agreeing', () => {
    expect(staysForYou({ urgent: 0, high: 2 })).toBe('2 High stay for you')
    expect(staysForYou({ urgent: 0, high: 1 })).toBe('1 High stays for you')
    expect(staysForYou({ urgent: 1, high: 0 })).toBe('1 Urgent stays for you')
    expect(staysForYou({ urgent: 1, high: 2 })).toBe('1 Urgent and 2 High stay for you')
    expect(staysForYou({ urgent: 0, high: 0 })).toBeNull()
    expect(leftForYou({ urgent: 0, high: 2 })).toBe('2 High left for you')
    expect(leftForYou({ urgent: 0, high: 0 })).toBeNull()
    expect(stayCounts([urgent, high, high, medium])).toEqual({ urgent: 1, high: 2 })
  })

  test('the confirmation says what stays; with nothing left behind it reads as before', () => {
    const stays = considerAllWords({
      kind: 'slot',
      count: 12,
      stays: { urgent: 0, high: 2 },
      labels: ['Morning'],
    })
    expect(stays.title).toBe('Consider 12 in Morning?')
    expect(stays.stays).toBe('Consider 12 · 2 High stay for you')
    expect(stays.confirm).toBe('Consider 12')

    const mixed = considerAllWords({
      kind: 'so-far',
      count: 5,
      stays: { urgent: 1, high: 2 },
      labels: ['Morning', 'Midday'],
    })
    expect(mixed.title).toBe('Consider 5 waiting so far?')
    expect(mixed.stays).toBe('Consider 5 · 1 Urgent and 2 High stay for you')
    expect(mixed.description).toContain('Morning and Midday')

    const plain = considerAllWords({
      kind: 'slot',
      count: 7,
      stays: { urgent: 0, high: 0 },
      labels: ['Evening'],
    })
    expect(plain.title).toBe('Consider all 7 in Evening?')
    expect(plain.stays).toBeNull()
    expect(plain.confirm).toBe('Consider all 7')
  })

  test('Check all picks the rest; Uncheck all then clears the lot, a High picked by hand too', () => {
    const group = { reminders: [high, medium, low], prompts: [prompt('q:90:1', 3)] }
    const { all, checkable } = checkAllIds(group)
    expect(all).toEqual([2, 3, 4, 'q:90:1'])
    expect(checkable).toEqual([3, 4, 'q:90:1'])

    const checked = checkAllNext(new Set<number | string>(), all, checkable)
    expect([...checked].sort()).toEqual([3, 4, 'q:90:1'].sort())
    expect(allChecked(checked, checkable)).toBe(true)
    expect(checkAllNote(group, checked)).toBe('1 High left for you')

    // The High ticked by hand: still picked, and no note (nothing left).
    const withHigh = new Set([...checked, 2])
    expect(checkAllNote(group, withHigh)).toBeNull()
    expect(checkAllNext(withHigh, all, checkable).size).toBe(0)
  })

  test('no note until Check all has taken every row it takes', () => {
    const group = { reminders: [high, medium, low], prompts: [] }
    expect(checkAllNote(group, new Set([3]))).toBeNull()
    expect(checkAllNote({ reminders: [high], prompts: [] }, new Set())).toBeNull()
  })
})
