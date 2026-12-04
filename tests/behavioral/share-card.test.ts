import { describe, expect, test } from 'vitest'
import {
  CARD_WIDTH,
  MAX_PAGE_PX,
  SCALE,
  cardText,
  layoutShareCard,
  wrapText,
  type CardOp,
  type Measure,
} from '@/lib/share-card'
import { shareItem, shareItemsBody, type ShareableTask } from '@/lib/share-task'

/**
 * The shared-task card's layout (`src/lib/share-card.ts`), tested on its
 * model, not its pixels: the words the card draws are the words the text
 * sends, nothing cut, and a card that would be too tall goes on to another.
 * A fake `measure`: each character half the font size wide. Every string is
 * invented.
 */
const measure: Measure = (text, font) => text.length * parseFloat(font.split(' ')[1]) * 0.5
const TZ = 'America/Chicago'
const NOW = new Date('2026-12-04T15:00:00Z')

const task = (over: Partial<ShareableTask> = {}): ShareableTask => ({
  title: 'Synthetic boiler service',
  notes: null,
  due_at: null,
  deadline_at: null,
  rrule: null,
  progress_target: 1,
  ...over,
})

const LONG_NOTE = Array.from(
  { length: 14 },
  (_, i) =>
    `Line ${i + 1}: the spare key is under the third flowerpot from the gate, the blue one.`,
).join('\n')

function itemsOf(tasks: ShareableTask[]) {
  return tasks.map((t) => shareItem(t, TZ, NOW))
}

function texts(ops: CardOp[]) {
  return ops.flatMap((op) => (op.t === 'text' ? [op.text] : []))
}

describe('the card draws exactly what the text says', () => {
  test('SC-01: one task with a deadline, a target and a long note: every word, no cut', () => {
    const items = itemsOf([
      task({
        id: 36363,
        title: 'Synthetic boiler service, the yearly one, before the cold snap',
        deadline_at: '2026-12-08T23:00:00Z',
        due_at: '2026-12-05T16:00:00Z',
        notes: `${LONG_NOTE}\n\nSecond paragraph after a blank line.`,
      }),
    ])
    const pages = layoutShareCard(items, measure, 'Inter')
    expect(pages).toHaveLength(1)
    expect(cardText(pages)).toBe(shareItemsBody(items))
    // The note wraps: more drawn lines than source lines, none of them past the card.
    const noteLines = pages[0].ops.filter((op) => op.t === 'text' && op.font.includes('14px'))
    expect(noteLines.length).toBeGreaterThan(16)
  })

  test('SC-02: three items — a task, a reminder with notes, a quota — one card, blocks in order', () => {
    const items = itemsOf([
      task({ id: 1, title: 'Synthetic gutter quote', deadline_at: '2026-12-08T23:00:00Z' }),
      task({
        id: 2,
        title: 'Synthetic lantern wick',
        is_reminder: true,
        period: 'Evening',
        notes: 'First thought.\n\nSecond thought.\nrelay-key: ref=abc123',
      }),
      task({
        id: 3,
        title: 'Synthetic scales',
        is_tracked: true,
        progress_target: 3,
        rrule: 'FREQ=WEEKLY',
      }),
    ])
    const pages = layoutShareCard(items, measure, 'Inter')
    expect(pages).toHaveLength(1)
    expect(cardText(pages)).toBe(shareItemsBody(items))
    expect(shareItemsBody(items)).toBe(
      'Synthetic gutter quote (Task #1)\nDeadline Tue Dec 8, 5:00 PM\n\n\u2014\n\n' +
        'Synthetic lantern wick (Reminder #2)\nEvening\n> First thought.\n>\n> Second thought.\n\n\u2014\n\n' +
        'Synthetic scales (Quota #3) [0 of 3 this week]',
    )
    // A hairline between items: two, plus the footer's.
    expect(pages[0].ops.filter((op) => op.t === 'rule')).toHaveLength(3)
    expect(texts(pages[0].ops).at(-1)).toBe('OpenTask')
  })

  test('SC-03: a word wider than the card breaks between characters, and comes back whole', () => {
    const word = 'https://example.test/' + 'a'.repeat(120)
    const items = itemsOf([task({ id: 5, notes: `See ${word} for the form.` })])
    const pages = layoutShareCard(items, measure, 'Inter')
    expect(cardText(pages)).toBe(shareItemsBody(items))
    const widest = Math.max(
      ...pages[0].ops.flatMap((op) => (op.t === 'text' ? [measure(op.text, op.font)] : [])),
    )
    expect(widest).toBeLessThanOrEqual(CARD_WIDTH)
  })
})

describe('too tall for one image', () => {
  test('SC-04: the items go on to another card; nothing is cut, each card under the limit', () => {
    const tasks = Array.from({ length: 12 }, (_, i) =>
      task({ id: 100 + i, title: `Synthetic chore ${i + 1}`, notes: LONG_NOTE }),
    )
    const items = itemsOf(tasks)
    const pages = layoutShareCard(items, measure, 'Inter')
    expect(pages.length).toBeGreaterThan(1)
    for (const page of pages) expect(page.height * SCALE).toBeLessThanOrEqual(MAX_PAGE_PX)
    expect(cardText(pages)).toBe(shareItemsBody(items))
    // Every card has its own footer.
    for (const page of pages) expect(texts(page.ops).at(-1)).toBe('OpenTask')
  })
})

describe('wrapText', () => {
  test('SC-05: wraps at spaces, keeps blank lines, says how each line joins', () => {
    const lines = wrapText('one two three\n\nfour', 6 * 5, '400 10px X', measure)
    expect(lines).toEqual([
      { text: 'one', join: '\n' },
      { text: 'two', join: ' ' },
      { text: 'three', join: ' ' },
      { text: '', join: '\n' },
      { text: 'four', join: '\n' },
    ])
  })
})
