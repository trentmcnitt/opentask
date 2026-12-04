import {
  CARD_COLORS,
  CARD_WIDTH,
  SCALE,
  layoutShareCard,
  type CardPage,
  type ShareItem,
} from '@/lib/share-card'

/**
 * The shared-task card, drawn (`share-card.ts` lays it out). Drawn on the tap
 * itself, synchronously — a canvas, read back with `toDataURL` — because the
 * share sheet must be called inside the gesture: a card made after an await
 * (a fetch, `toBlob`) can find Safari refusing the share.
 */

/** The app's mark for the footer, loaded once ahead of the first share. */
let mark: HTMLImageElement | null = null
function loadMark() {
  if (mark || typeof window === 'undefined') return
  const img = new Image()
  img.src = '/icon-192.png'
  img.onload = () => (mark = img)
}
loadMark()

/** Whether this browser's share sheet takes image files (Web Share Level 2). */
export function canShareImages(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') return false
  try {
    const probe = new File([new Uint8Array([137, 80, 78, 71])], 'card.png', { type: 'image/png' })
    return navigator.canShare({ files: [probe] })
  } catch {
    return false
  }
}

/** The page's own font (Inter, through next/font), for the card's words. */
function family(): string {
  return getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif'
}

/** Lucide's flag, the deadline chip's icon (24-unit box). */
const FLAG =
  'M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528'

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

function drawPage(page: CardPage): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = CARD_WIDTH * SCALE
  canvas.height = Math.ceil(page.height * SCALE)
  const ctx = canvas.getContext('2d')!
  ctx.scale(SCALE, SCALE)
  ctx.fillStyle = CARD_COLORS.page
  ctx.fillRect(0, 0, CARD_WIDTH, page.height)
  ctx.textBaseline = 'top'
  for (const op of page.ops) {
    if (op.t === 'card') {
      roundRect(ctx, op.x + 0.5, op.y + 0.5, op.w - 1, op.h - 1, 16)
      ctx.fillStyle = CARD_COLORS.card
      ctx.fill()
      ctx.strokeStyle = CARD_COLORS.border
      ctx.lineWidth = 1
      ctx.stroke()
    } else if (op.t === 'rule') {
      ctx.fillStyle = CARD_COLORS.border
      ctx.fillRect(op.x, op.y, op.w, 1)
    } else if (op.t === 'text') {
      if (op.text === '') continue
      ctx.font = op.font
      ctx.fillStyle = op.color
      // `top` baseline sits the glyphs high; a fifth of the size centres them in the line.
      const size = parseFloat(op.font.split(' ')[1])
      ctx.fillText(op.text, op.x, op.y + size * 0.18)
    } else if (op.t === 'chip') {
      const tone = CARD_COLORS[op.kind]
      roundRect(ctx, op.x, op.y, op.w, op.h, 4)
      ctx.fillStyle = tone.fill
      ctx.fill()
      let x = op.x + 4
      if (op.kind === 'deadline') {
        ctx.save()
        ctx.translate(x, op.y + (op.h - 12) / 2)
        ctx.scale(12 / 24, 12 / 24)
        ctx.strokeStyle = tone.text
        ctx.lineWidth = 2.2
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.stroke(new Path2D(FLAG))
        ctx.restore()
        x += 16
      }
      ctx.font = op.font
      ctx.fillStyle = tone.text
      ctx.fillText(op.text, x, op.y + (op.h - 13) / 2 + 13 * 0.12)
    } else if (op.t === 'mark') {
      if (mark) {
        ctx.save()
        roundRect(ctx, op.x, op.y, op.size, op.size, 4)
        ctx.clip()
        ctx.drawImage(mark, op.x, op.y, op.size, op.size)
        ctx.restore()
      }
    }
  }
  return canvas
}

/** A data URL's bytes, as a PNG file — synchronous, unlike `toBlob`. */
function pngFile(dataUrl: string, name: string): File {
  const bytes = atob(dataUrl.slice(dataUrl.indexOf(',') + 1))
  const buf = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) buf[i] = bytes.charCodeAt(i)
  return new File([buf], name, { type: 'image/png' })
}

/** The card for `items` as PNG files, one per page (`MAX_PAGE_PX`); null if it can't be drawn. */
export function drawShareCardFiles(items: readonly ShareItem[]): File[] | null {
  if (items.length === 0) return null
  try {
    const measureCtx = document.createElement('canvas').getContext('2d')!
    const measure = (text: string, font: string) => {
      measureCtx.font = font
      return measureCtx.measureText(text).width
    }
    const pages = layoutShareCard(items, measure, family())
    return pages.map((page, i) =>
      pngFile(
        drawPage(page).toDataURL('image/png'),
        pages.length === 1 ? 'OpenTask.png' : `OpenTask-${i + 1}.png`,
      ),
    )
  } catch {
    return null
  }
}

/**
 * The card for a Share, or null where the share sheet takes no images — the
 * share is then the text alone.
 */
export function shareCardFiles(items: readonly ShareItem[]): File[] | null {
  return canShareImages() ? drawShareCardFiles(items) : null
}

/** Whether the clipboard takes a PNG (⋯ → Copy image is left out where not). */
export function canCopyImage(): boolean {
  if (typeof window === 'undefined' || typeof ClipboardItem === 'undefined') return false
  if (typeof navigator.clipboard?.write !== 'function') return false
  const supports = (ClipboardItem as unknown as { supports?: (type: string) => boolean }).supports
  return typeof supports === 'function' ? supports('image/png') : true
}
