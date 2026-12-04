/**
 * THE SHARED-TASK CARD (Trent, 2026-12-04: plain text "is going to be no
 * context when I share… make sure that the task is presented in a way that
 * looks like I'm sharing a task"; mockups `.tmp/share-card/card-1.png`,
 * `card-3.png`, approved the same day). A Share hands the share sheet an
 * IMAGE of the items alongside their text, so in Messages it reads as a
 * shared task: a light, opaque, rounded card on its own pale margin — each
 * item's kind and number, small and quiet ("Task #36363"), its title, its
 * when as the app's chips (the target blue, the deadline teal with its flag,
 * a reminder's period and a quota's count grey), its notes — then the app's
 * mark and "OpenTask". The card shows what the text says (`share-task.ts`),
 * the notes as written rather than quoted.
 *
 * NOTHING IS CUT (Trent: "whatever notes are on there, you send over all the
 * notes. We can't have truncation. Nothing is truncated when you're sharing
 * something."): every line wraps and the image grows. An image taller than
 * `MAX_PAGE_PX` is split into further cards rather than cut.
 *
 * This file is pure — the layout takes a `measure` function — so the drawn
 * words are tested against the text (`cardText`) without a canvas. The
 * drawing is `share-card-draw.ts`.
 */

/** One shared item, as both the text and the card show it. */
export interface ShareItem {
  kind: 'Task' | 'Reminder' | 'Quota'
  /** Its number in the one `tasks` table; null where the caller has none. */
  id: number | null
  title: string
  /** A task's picked target, then its deadline ("Tue Dec 8, 5:00 PM"). */
  whens: { kind: 'target' | 'deadline' | 'repeat'; words: string }[]
  /** A reminder's period today ("Morning"), where known. */
  period: string | null
  /** A quota's count: "3 a week". */
  count: string | null
  /** The notes, machine lines already stripped; '' for none. */
  notes: string
}

/** The tag after the title in the text, under it on the card: "(Task #36363)". */
function tag(item: Pick<ShareItem, 'kind' | 'id'>): string {
  return item.id === null ? `(${item.kind})` : `(${item.kind} #${item.id})`
}

/** The words before a when in the text ("Deadline Tue Dec 8, 5:00 PM"). */
export const WHEN_LABEL = {
  target: 'Planned for',
  deadline: 'Deadline',
  repeat: 'Repeats',
} as const

/** The card's width in CSS px; drawn at `SCALE` (1080 px). */
export const CARD_WIDTH = 360
export const SCALE = 3
/** The tallest image, in pixels: beyond it the items go on to another card. */
export const MAX_PAGE_PX = 8000

/** The app's light tokens, as the mockup drew them (`globals.css`). */
export const CARD_COLORS = {
  page: '#f1f2f4',
  card: '#ffffff',
  border: '#e5e5e5',
  foreground: '#0a0a0a',
  muted: '#737373',
  target: { text: '#155dfc', fill: 'rgba(21, 93, 252, 0.1)' },
  deadline: { text: '#0f766e', fill: 'rgba(13, 148, 136, 0.1)' },
  count: { text: '#525252', fill: 'rgba(115, 115, 115, 0.1)' },
  period: { text: '#525252', fill: 'rgba(115, 115, 115, 0.1)' },
  repeat: { text: '#525252', fill: 'rgba(115, 115, 115, 0.1)' },
} as const

type ChipKind = 'target' | 'deadline' | 'repeat' | 'period' | 'count'

const MARGIN = 14
const PAD_X = 18
const PAD_TOP = 16
const PAD_BOTTOM = 12
const INNER = CARD_WIDTH - 2 * MARGIN - 2 * PAD_X
const CHIP = { size: 13, line: 20, padX: 4, gap: 6, flag: 12, flagGap: 4 }
const FOOTER = { gap: 14, pad: 10, mark: 16, markGap: 6, size: 12 }

/** One item alone reads larger than one of several (the mockups). */
function typeScale(single: boolean) {
  return single
    ? { title: 19, titleLine: 1.3, note: 14, noteLine: 1.4, gap: 8, between: 12, tag: 12 }
    : { title: 16, titleLine: 1.3, note: 13.5, noteLine: 1.35, gap: 6, between: 12, tag: 11.5 }
}

export type Measure = (text: string, font: string) => number

export type CardOp =
  | { t: 'card'; x: number; y: number; w: number; h: number }
  | {
      t: 'text'
      text: string
      x: number
      /** The line's top; drawn with `textBaseline = 'top'`. */
      y: number
      font: string
      color: string
      /** What the line is: an item's kind and number, its title, its notes, or the footer. */
      role: 'tag' | 'title' | 'note' | 'footer'
      /** What joins this line to the one before it in the text: a paragraph break, a wrap at a space, or a word broken. */
      join: '\n' | ' ' | ''
    }
  | {
      t: 'chip'
      kind: ChipKind
      text: string
      x: number
      y: number
      w: number
      h: number
      font: string
    }
  | { t: 'rule'; x: number; y: number; w: number }
  | { t: 'mark'; x: number; y: number; size: number }
  /** The start of an item (the text's block boundary); draws nothing. */
  | { t: 'item' }

export interface CardPage {
  /** CSS px; the image is `CARD_WIDTH × height` at `SCALE`. */
  height: number
  ops: CardOp[]
}

const font = (weight: number, size: number, family: string) => `${weight} ${size}px ${family}`

/**
 * Wrap `text` to `width`: each source line is a paragraph, broken at spaces,
 * and a word wider than the whole width is broken between characters. Blank
 * lines are kept (an empty line). Every line says what joins it to the one
 * before it, so the words can be put back exactly (`cardText`).
 */
export function wrapText(
  text: string,
  width: number,
  fontSpec: string,
  measure: Measure,
): { text: string; join: '\n' | ' ' | '' }[] {
  const out: { text: string; join: '\n' | ' ' | '' }[] = []
  for (const para of text.split('\n')) {
    let line = ''
    let join: '\n' | ' ' | '' = '\n'
    const push = (next: ' ' | '') => {
      out.push({ text: line, join })
      line = ''
      join = next
    }
    const words = para.split(' ')
    if (para === '') {
      out.push({ text: '', join: '\n' })
      continue
    }
    for (const word of words) {
      const candidate = line === '' ? word : `${line} ${word}`
      if (measure(candidate, fontSpec) <= width) {
        line = candidate
        continue
      }
      if (line !== '') push(' ')
      // The word alone on its line; broken by characters while too wide.
      let rest = word
      while (measure(rest, fontSpec) > width && rest.length > 1) {
        let cut = rest.length - 1
        while (cut > 1 && measure(rest.slice(0, cut), fontSpec) > width) cut--
        line = rest.slice(0, cut)
        push('')
        rest = rest.slice(cut)
      }
      line = rest
    }
    out.push({ text: line, join })
  }
  return out
}

/** A slice of the card: its height, the gap above it, and its ops once placed. */
type Row = { h: number; place: (y: number, x0: number) => CardOp[]; gapBefore: number }

/**
 * The chips of an item: a task's "Planned for …" (blue), "Deadline …" (teal,
 * its flag) and "Repeats …" (grey), a reminder's period (grey) — the text's
 * line 2 — and a quota's standing, "1 of 3 this week" (grey; the text's
 * "[…]" on line 1). In rows that wrap.
 */
function chipRows(item: ShareItem, chipFont: string, gap: number, measure: Measure): Row[] {
  const plain = (kind: 'period' | 'count', text: string | null) =>
    text ? [{ kind, text, w: measure(text, chipFont) + 2 * CHIP.padX }] : []
  const chips: { kind: ChipKind; text: string; w: number }[] = [
    ...item.whens.map((w) => {
      const text = `${WHEN_LABEL[w.kind]} ${w.words}`
      return {
        kind: w.kind,
        text,
        w:
          measure(text, chipFont) +
          2 * CHIP.padX +
          (w.kind === 'deadline' ? CHIP.flag + CHIP.flagGap : 0),
      }
    }),
    ...plain('period', item.kind === 'Reminder' ? item.period : null),
    ...plain('count', item.kind === 'Quota' ? item.count : null),
  ]
  const lines: (typeof chips)[] = []
  let used = 0
  for (const chip of chips) {
    const line = lines.at(-1)
    if (line && used + CHIP.gap + chip.w <= INNER) {
      line.push(chip)
      used += CHIP.gap + chip.w
    } else {
      lines.push([chip])
      used = chip.w
    }
  }
  return lines.map((line, n) => ({
    h: CHIP.line,
    gapBefore: n === 0 ? gap : CHIP.gap,
    place: (y, x0) => {
      let x = x0
      return line.map((c) => {
        const op: CardOp = {
          t: 'chip',
          kind: c.kind,
          text: c.text,
          x,
          y,
          w: c.w,
          h: CHIP.line,
          font: chipFont,
        }
        x += c.w + CHIP.gap
        return op
      })
    },
  }))
}

/** Every item as rows, in order: a hairline between items, title, its tag, chips, notes. */
function itemRows(items: readonly ShareItem[], measure: Measure, family: string): Row[] {
  const s = typeScale(items.length === 1)
  const titleFont = font(600, s.title, family)
  const noteFont = font(400, s.note, family)
  const chipFont = font(600, CHIP.size, family)
  const tagFont = font(500, s.tag, family)
  const line =
    (
      text: { text: string; join: '\n' | ' ' | '' },
      f: string,
      color: string,
      role: 'tag' | 'title' | 'note',
    ) =>
    (y: number, x0: number): CardOp[] => [
      { t: 'text', text: text.text, x: x0, y, font: f, color, role, join: text.join },
    ]
  const rows: Row[] = []
  items.forEach((item, i) => {
    rows.push({
      h: i === 0 ? 0 : s.between * 2 + 1,
      gapBefore: 0,
      place: (y, x0) =>
        i === 0
          ? [{ t: 'item' }]
          : [{ t: 'item' }, { t: 'rule', x: x0, y: y + s.between, w: INNER }],
    })
    for (const t of wrapText(item.title, INNER, titleFont, measure)) {
      rows.push({
        h: s.title * s.titleLine,
        gapBefore: 0,
        place: line(t, titleFont, CARD_COLORS.foreground, 'title'),
      })
    }
    // Its kind and number, small and quiet, under the title: "(Task #36363)".
    rows.push({
      h: s.tag * 1.4,
      gapBefore: 2,
      place: line({ text: tag(item), join: '\n' }, tagFont, CARD_COLORS.muted, 'tag'),
    })
    rows.push(...chipRows(item, chipFont, s.gap, measure))
    // The notes, whole.
    if (item.notes) {
      wrapText(item.notes, INNER, noteFont, measure).forEach((t, n) => {
        rows.push({
          h: s.note * s.noteLine,
          gapBefore: n === 0 ? s.gap : 0,
          place: line(t, noteFont, CARD_COLORS.muted, 'note'),
        })
      })
    }
  })
  return rows
}

/**
 * The card's pages: every item, in order, nothing cut. Items are separated by
 * a hairline; a page that would pass `MAX_PAGE_PX` ends at the last whole line
 * that fits and the rest goes on the next card, each card with its footer.
 */
export function layoutShareCard(
  items: readonly ShareItem[],
  measure: Measure,
  family: string,
): CardPage[] {
  const rows = itemRows(items, measure, family)
  const footerH = FOOTER.gap + 1 + FOOTER.pad + FOOTER.mark
  const chrome = 2 * MARGIN + PAD_TOP + PAD_BOTTOM + footerH
  const maxBody = Math.floor(MAX_PAGE_PX / SCALE) - chrome

  const pages: CardPage[] = []
  const x0 = MARGIN + PAD_X
  let ops: CardOp[] = []
  let body = 0
  const close = () => {
    const cardH = PAD_TOP + body + footerH + PAD_BOTTOM
    const footerY = MARGIN + PAD_TOP + body + FOOTER.gap
    pages.push({
      height: cardH + 2 * MARGIN,
      ops: [
        { t: 'card', x: MARGIN, y: MARGIN, w: CARD_WIDTH - 2 * MARGIN, h: cardH },
        ...ops,
        { t: 'rule', x: x0, y: footerY, w: INNER },
        { t: 'mark', x: x0, y: footerY + 1 + FOOTER.pad, size: FOOTER.mark },
        {
          t: 'text',
          text: 'OpenTask',
          x: x0 + FOOTER.mark + FOOTER.markGap,
          y: footerY + 1 + FOOTER.pad + (FOOTER.mark - FOOTER.size * 1.2) / 2,
          font: font(600, FOOTER.size, family),
          color: CARD_COLORS.muted,
          role: 'footer',
          join: '\n',
        },
      ],
    })
    ops = []
    body = 0
  }
  for (const row of rows) {
    const gap = body === 0 ? 0 : row.gapBefore
    if (body > 0 && body + gap + row.h > maxBody) close()
    const top = body === 0 ? 0 : row.gapBefore
    // A hairline row at the top of a new page draws only its item marker.
    const placed = row.place(MARGIN + PAD_TOP + body + top, x0)
    if (body === 0 && placed.some((op) => op.t === 'rule')) {
      ops.push(...placed.filter((op) => op.t !== 'rule'))
      continue
    }
    ops.push(...placed)
    body += top + row.h
  }
  close()
  return pages
}

/**
 * The card's words put back together in the text's own form — the items'
 * part (`shareItemsBody` in `share-task.ts`): the title, its tag and a quota's
 * standing ("[1 of 3 this week]", its grey chip on the card), the other chips
 * as the when line, every note line quoted, "—" between items. What the tests
 * hold against the shared text; the footer is the app's, not the items'.
 */
export function cardText(pages: readonly CardPage[]): string {
  type Back = {
    tag: string
    title: string | null
    chips: string[]
    standing: string | null
    notes: string | null
  }
  const items: Back[] = []
  for (const page of pages) {
    for (const op of page.ops) {
      const item = items.at(-1)
      if (op.t === 'item')
        items.push({ tag: '', title: null, chips: [], standing: null, notes: null })
      else if (!item) continue
      else if (op.t === 'chip' && op.kind === 'count') item.standing = op.text
      else if (op.t === 'chip') item.chips.push(op.text)
      else if (op.t === 'text' && op.role === 'tag') item.tag = op.text
      else if (op.t === 'text' && op.role === 'title')
        item.title = item.title === null ? op.text : item.title + op.join + op.text
      else if (op.t === 'text' && op.role === 'note')
        item.notes = item.notes === null ? op.text : item.notes + op.join + op.text
    }
  }
  return items
    .map((it) =>
      [
        `${it.title ?? ''} ${it.tag}${it.standing ? ` [${it.standing}]` : ''}`,
        ...(it.chips.length > 0 ? [it.chips.join(' \u00b7 ')] : []),
        ...(it.notes === null
          ? []
          : [
              it.notes
                .split('\n')
                .map((l) => (l === '' ? '>' : `> ${l}`))
                .join('\n'),
            ]),
      ].join('\n'),
    )
    .join('\n\n\u2014\n\n')
}
