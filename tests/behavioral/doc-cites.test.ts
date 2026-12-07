/**
 * DOC-C: every named doc citation resolves (2026-12-06).
 *
 * Code, tests and docs point at doc sections by name, `docs/TASK-MODEL.md §
 * The deadlines page`, about 250 times. A heading renamed in a docs edit
 * leaves each of those pointing at nothing, and nothing noticed. This guard
 * reads the files as text (no app import) and fails when a cite names a doc
 * that doesn't exist, or a section that isn't one of the doc's headings or
 * bold paragraph leads (`**Carry-over.** …`, which some rules cite).
 *
 * A cite counts as resolved when one of the doc's headings or bold leads is a
 * prefix of the text after the `§`, ending at a word boundary, or the cite,
 * cut where it visibly ends, is a prefix of one (`§ The slot nag.` for "The
 * slot nag (on the ladder since 2026-10-22)"). A section cited with a lead in
 * it, `§ Widgets "Budget"`, needs the lead too. A cite that wraps onto the
 * next comment line is read with that line joined on.
 *
 * Not checked: numeric cites (`REDESIGN-V03.md §7.3`, `plan §2`), which span
 * several numbering schemes; only their doc is checked to exist. Nor the
 * `ios/AGENTS.md`'s "Heading" form, which has no `§`.
 *
 * Renaming a cited heading: retarget its cites in the same change, or keep the
 * old heading. ALLOWED names the few cites left alone, each with its reason.
 */

import { describe, expect, test } from 'vitest'
import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(__dirname, '../..')
const SELF = path.relative(ROOT, __filename)

/** Where cites are looked for: these trees, and these files at the root. */
const TREES = ['src', 'tests', 'ios', 'macos', 'docs', 'scripts', '.github']
const ROOT_FILES = ['AGENTS.md', 'README.md', 'CONTRIBUTING.md', 'DEV_LOG.md', '.env.example']
const SCANNED = /\.(tsx?|mjs|js|swift|sql|md|ya?ml|sh)$/
/** Build output and local-only folders under the trees (never tracked). */
const SKIP_DIRS = new Set(['node_modules', 'build', 'DerivedData', 'Previews.local'])

/**
 * Cites this guard leaves alone, each with its reason. Matched by file, doc
 * and the start of the cite's text, never by line; an entry that stops
 * matching a broken cite fails DOC-C03, so the list only shrinks.
 */
const ALLOWED: { file: string; doc: string; cite: string; why: string }[] = [
  // Instruction files and their inbound cites: fixed with the ios/AGENTS.md
  // split (cleanup audit DOC-3), which needs Trent's approval.
  {
    file: 'ios/AGENTS.md',
    doc: 'docs/NOTIFICATIONS.md',
    cite: 'Bulk snooze feedback',
    why: 'heading is now "Bulk defer feedback"; instruction file, fixed in DOC-3',
  },
  {
    file: 'ios/Shared/PreviewLocalData.swift',
    doc: 'ios/AGENTS.md',
    cite: 'Previews with local',
    why: 'heading is now "Previews: sample data and local data"; fixed with DOC-3',
  },
  // Gitignored build plans (.tmp/plan-*.md): not in the repo by design.
  // Replacing these pointers is cleanup audit DOC-16.
  ...[
    'src/core/ai/relative-wording.ts',
    'src/core/tasks/relative-target.ts',
    'tests/behavioral/rt-relative-target.test.ts',
    'tests/golden/relative-target.ts',
  ].map((file) => ({
    file,
    doc: 'plan-relative-targets-1024.md',
    cite: '',
    why: 'a gitignored .tmp/ build plan (DOC-16)',
  })),
  {
    file: 'tests/golden/deadlines.ts',
    doc: 'plan-deadlines-page-1022.md',
    cite: '',
    why: 'a gitignored .tmp/ build plan (DOC-16)',
  },
  {
    file: 'src/lib/editor-target-labels.ts',
    doc: 'plan-upcoming-split-1024.md',
    cite: '',
    why: 'a gitignored .tmp/ build plan (DOC-16)',
  },
  // Broken, found by this guard, not in the audit's list: left for a ruling.
  {
    file: 'DEV_LOG.md',
    doc: 'docs/NOTIFICATIONS.md',
    cite: 'Bulk snooze feedback',
    why: 'heading is now "Bulk defer feedback"; a dev-log entry',
  },
  // Not this repo's doc.
  {
    file: 'docs/SCREENSHOTS.md',
    doc: 'AGENTS.md',
    cite: 'Images',
    why: "the opentask-docs repo's AGENTS.md, not this one",
  },
]

function sources(): string[] {
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) {
        return SKIP_DIRS.has(e.name) || e.name.startsWith('.') ? [] : walk(p)
      }
      return SCANNED.test(e.name) ? [p] : []
    })
  return [
    ...TREES.filter((t) => fs.existsSync(path.join(ROOT, t))).flatMap((t) =>
      walk(path.join(ROOT, t)),
    ),
    ...ROOT_FILES.map((f) => path.join(ROOT, f)).filter((p) => fs.existsSync(p)),
  ]
    .map((p) => path.relative(ROOT, p))
    .filter((rel) => rel !== SELF)
}

/**
 * The docs a cited path can mean, existing ones only: against the citing
 * file's folder, then docs/ (a bare name), then the root. A bare
 * `AGENTS.md` cited from ios/ may mean either AGENTS.md, so every candidate
 * is tried.
 */
function resolveDocs(cited: string, fromFile: string): string[] {
  const candidates = [
    path.join(path.dirname(fromFile), cited),
    ...(cited.includes('/') ? [] : [path.join('docs', cited)]),
    cited,
  ]
  return [...new Set(candidates)].filter((c) => fs.existsSync(path.join(ROOT, c)))
}

/** Markdown emphasis and code marks, and quotes, don't count as text. */
const plain = (s: string) =>
  s
    .replace(/[`*"“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

interface Anchors {
  /** The doc's headings. */
  headings: string[]
  /**
   * Its bold paragraph leads: a bold run at the start of a line (or a list
   * item) ending in a full stop or colon, inside or just after it —
   * `**Carry-over.**`, `- **Optimistic (§8)**:`. A bold word in running text
   * (`**On deck** (2026-10-20, …`) is not one, or it would stand in for a
   * renamed heading of the same words.
   */
  paragraphLeads: string[]
  /** Every bold run at the start of a line, for a lead cited inside its section. */
  leads: string[]
}

/** Lower-cased plain text without trailing punctuation: cites differ from headings in case. */
const key = (s: string) =>
  plain(s)
    .replace(/[.:]+$/, '')
    .toLowerCase()

const anchorCache = new Map<string, Anchors>()
function anchorsOf(doc: string): Anchors {
  const cached = anchorCache.get(doc)
  if (cached) return cached
  const text = fs.readFileSync(path.join(ROOT, doc), 'utf8')
  const headings = [...text.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)].map((m) => m[1])
  const leadRe = /^(\s*(?:[-*+]\s+|\d+\.\s+)?)\*\*(.+?)\*\*([.:])?/gm
  const bold = [...text.matchAll(leadRe)].map((m) => ({
    text: m[2],
    listItem: m[1].trim() !== '',
    paragraph: /[.:]$/.test(m[2]) || m[3] !== undefined,
  }))
  const anchors = {
    headings: headings.map(key).filter(Boolean),
    // A list item's lead also answers to its short name: `- **Optimistic (§8)**:`.
    paragraphLeads: bold
      .filter((b) => b.paragraph)
      .flatMap((b) => (b.listItem ? [key(b.text), shortName(key(b.text))] : [key(b.text)]))
      .filter(Boolean),
    leads: bold.map((b) => key(b.text)).filter(Boolean),
  }
  anchorCache.set(doc, anchors)
  return anchors
}

/**
 * A heading's name without its tail: "Tests (`OpenTaskLogicTests`, 2026-09-25)"
 * → "Tests", "The two badges: attempts and age" → "The two badges".
 */
const shortName = (anchor: string) => anchor.replace(/(?:\s+\(|:\s).*$/, '')

/**
 * Where a cite's text visibly ends: a closing mark, a dash, an arrow, an
 * opening parenthesis, a table cell, or the start of another cite
 * (`, § Clock marks`, ` and § Task segments`).
 */
const CITE_END = /[).;:|→]|\s[—–(]|,\s*§|\s(?:and|or)\s+§/

/** Words that start a comma's prose rather than more of a heading: `§ Task segments, the row`. */
const PROSE_AFTER_COMMA = /^\s*(?:the|a|an|see)\s/

/**
 * Words that start prose after a whole heading: `§ Tests has the command`,
 * `§ Configuration for all options`. Anything else after a heading's words
 * is read as more of the name, so `§ Previews with local data` does not
 * resolve to `## Previews`.
 */
const PROSE_AFTER_NAME = /^(?:\d|(?:has|have|for|owns|and|item|is|are|runs|in|to|see|says)\b)/

/**
 * The section a cite names, lower-cased: its text up to where it visibly
 * ends. A comma goes on with the name when only title words follow it
 * (`§ Deadline, target, horizon.`, one heading), and ends it otherwise
 * (`§ Start date, 2026-11-12`, `§ Task segments, the row`).
 */
function citedName(citeText: string): string {
  const cite = citeText.toLowerCase()
  const end = cite.search(CITE_END)
  const [first, ...more] = (end >= 0 ? cite.slice(0, end) : cite).split(',')
  let name = first.trim()
  for (const part of more) {
    if (!/^[\p{L} ]+$/u.test(part) || part.trim() === '' || PROSE_AFTER_COMMA.test(part)) break
    name = `${name},${part}`
  }
  return name.trim()
}

/**
 * Resolved when the cited name is a heading (or its short name) or a bold
 * paragraph lead, whole; or a whole heading followed by prose (`§ Tests has
 * the command`, PROSE_AFTER_NAME); or a heading cut short at a word (`§
 * Quotas` for "Quotas and completion"). Case is ignored. A heading is never
 * rescued by a sibling that shares its first words (`### Deadline` does not
 * answer for `## Deadline, target, horizon`), nor by a bold word in running
 * text: each cite must name one section whole.
 */
function resolves(citeText: string, anchors: Anchors): boolean {
  const name = citedName(citeText)
  if (!name) return false
  const headingNames = anchors.headings.flatMap((h) => [h, shortName(h)])
  return (
    headingNames.includes(name) ||
    anchors.paragraphLeads.includes(name) ||
    headingNames.some(
      (h) => name.startsWith(`${h} `) && PROSE_AFTER_NAME.test(name.slice(h.length + 1)),
    ) ||
    anchors.headings.some((h) => h.startsWith(`${name} `))
  )
}

/**
 * A section and a bold lead inside it, cited together — `§ Widgets "Budget"`
 * or `§ Widgets **Budget**`: when the part before the quote is exactly a
 * heading, the lead must exist too, or renaming the lead would go unnoticed.
 */
const SECTION_AND_LEAD = /^([^"“*).,;:]+?)\s+(?:["“]([^"”]+)["”]|\*\*([^*]+)\*\*)/
function leadResolves(rest: string, anchors: Anchors): boolean {
  const m = SECTION_AND_LEAD.exec(rest)
  if (!m) return true
  const section = key(m[1])
  if (!anchors.headings.some((h) => h === section || shortName(h) === section)) return true
  const lead = key(m[2] ?? m[3])
  return anchors.leads.some((l) => l === lead || shortName(l) === lead)
}

/** A comment line's marker, removed when a cite wraps onto it. */
const COMMENT_LEAD = /^\s*(?:\/\/\/?|\/\*+|\*|--|#)?\s*/

const CITE = /([\w./-]*[\w-]\.md)`?\s*§\s*/g

interface Cite {
  file: string
  line: number
  doc: string
  /** The cite's text after the `§`, the rest of its line. */
  cite: string
  problem: 'no doc' | 'no section'
}

function scan(): { checked: number; broken: Cite[] } {
  let checked = 0
  const broken: Cite[] = []
  for (const file of sources()) {
    const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n')
    lines.forEach((line, i) => {
      for (const m of line.matchAll(CITE)) {
        const rest = line.slice(m.index! + m[0].length)
        const docs = resolveDocs(m[1], file)
        const where = { file, line: i + 1, cite: plain(rest) }
        if (docs.length === 0) {
          broken.push({ ...where, doc: m[1], problem: 'no doc' })
          continue
        }
        if (/^\d/.test(rest) || rest.startsWith('§')) continue
        checked++
        const doc = docs[0]
        const all = docs.map(anchorsOf)
        const anchors: Anchors = {
          headings: all.flatMap((a) => a.headings),
          paragraphLeads: all.flatMap((a) => a.paragraphLeads),
          leads: all.flatMap((a) => a.leads),
        }
        // A cite cut by the line's end reads on into the next line or two.
        // A cite with no visible end on its line wraps: read on into the next
        // line or two before deciding, so `§ The` + `deadlines-page nag` is
        // read as one name, never as a heading that merely starts with "The".
        let text = plain(rest)
        for (let j = 1; text.search(CITE_END) < 0 && j <= 2 && i + j < lines.length; j++) {
          const next = lines[i + j].replace(COMMENT_LEAD, '')
          if (next.trim() === '') break // a paragraph break ends it
          text = plain(`${text} ${next}`)
        }
        // A section cited with a lead in it (`§ Widgets "Budget"`) names the
        // section by the words before the lead; leadResolves checks the lead.
        const withLead = SECTION_AND_LEAD.exec(rest)
        const ok = resolves(text, anchors) || (withLead !== null && resolves(withLead[1], anchors))
        if (!ok || !leadResolves(rest, anchors))
          broken.push({ ...where, doc, problem: 'no section' })
      }
    })
  }
  return { checked, broken }
}

const isKnown = (c: Cite) =>
  ALLOWED.some((k) => k.file === c.file && k.doc === c.doc && c.cite.startsWith(k.cite))

describe('DOC-C: named doc citations resolve', () => {
  const { checked, broken } = scan()

  test('DOC-C01: the scan finds the cites (a broken pattern would find none)', () => {
    expect(checked).toBeGreaterThan(200)
  })

  test('DOC-C02: every cite names an existing doc and one of its headings or bold leads', () => {
    const unexpected = broken
      .filter((c) => !isKnown(c))
      .map((c) => `${c.file}:${c.line} → ${c.doc} § ${c.cite.slice(0, 60)} (${c.problem})`)
    expect(unexpected).toEqual([])
  })

  test('DOC-C03: every ALLOWED entry is still broken (a fixed one leaves the list)', () => {
    const stale = ALLOWED.filter(
      (k) => !broken.some((c) => c.file === k.file && c.doc === k.doc && c.cite.startsWith(k.cite)),
    ).map((k) => `${k.file} → ${k.doc} § ${k.cite}`)
    expect(stale).toEqual([])
  })
})
