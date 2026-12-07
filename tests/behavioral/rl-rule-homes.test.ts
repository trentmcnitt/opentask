/**
 * RL-G: THE RULES MAP'S DRIFT GUARD (2026-10-30; src/lib/rule-registry.ts).
 *
 * Every task-state rule has ONE home in the code: a comment block that starts
 * `RULE <ID>:` (a colon right after the id — a pointer, `(restates RULE <ID>,
 * home: <path>)`, never has one). This guard reads the source as text (no
 * database, no app import but the registry) and fails when the code and the
 * registry disagree, in the exact-allowlist style of NF-G02
 * (tm-no-fake-targets.test.ts): each test names what is wrong, so a failure
 * says which block to fix.
 *
 * Changing a rule on purpose: change the code and its block together, and the
 * registry entry (home, symbol, pins) when they moved.
 *
 * Tightened 2026-12-06 (cleanup audit TEST-4): a whole-line comment no longer
 * satisfies a check — a block's symbol must be on a code line (RL-G04; six
 * blocks whose symbol is their own words are listed, with why, in
 * COMMENT_SYMBOLS), a pin's own title must be a plain test/it/describe on a
 * code line (RL-G07: not a commented-out line, not .skip/.todo/.fails/.only)
 * — and a rule with no pin says why (RL-G09). Known gaps, not closed here: a
 * pin inside an enclosing `describe.skip(` / `describe.todo(` still passes,
 * and so does one inside a `/* … *\/` block whose inner lines don't start
 * with `*` (only whole lines starting with a comment marker are skipped).
 */

import { describe, expect, test } from 'vitest'
import fs from 'fs'
import path from 'path'
import { RULE_REGISTRY, type RuleEntry } from '@/lib/rule-registry'

const ROOT = path.resolve(__dirname, '../..')
const REGISTRY_FILE = 'src/lib/rule-registry.ts'
/** How far after its block a home's symbol may sit. */
const SYMBOL_WINDOW = 40
/** How far after the marker the block's Why and Ruling lines must start. */
const FIELD_WINDOW = 12

const HOME_MARKER = /\bRULE ([A-Z][A-Z0-9-]*):/g
const POINTER = /\(restates RULE ([A-Z][A-Z0-9-]*), home: ([^)\s]+)\)/g
/** A cite in the docs: `(RULE X)`, or `RULE X` inside a longer parenthesis. */
const DOC_CITE = /\bRULE ([A-Z][A-Z0-9-]*[A-Z0-9])/g

const registry: Record<string, RuleEntry> = RULE_REGISTRY

/**
 * A comment line, which the checks below skip (2026-12-06, TEST-4): a RULE
 * block that names its own symbol, or a commented-out test that names a pin,
 * would otherwise pass forever. Whole lines only, by their first characters:
 * `//`, `/*` and a doc block's `*` lines, and `--` in SQL — not the inside of
 * a `/* … *\/` block whose lines start otherwise.
 */
function isCommentLine(file: string, line: string): boolean {
  const t = line.trim()
  if (file.endsWith('.sql')) return t.startsWith('--')
  return t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')
}

/**
 * RULE blocks whose `symbol` is the block's own words, not code: a file-level
 * rule (its symbol a heading at the top of the file) or a rule that lives in
 * many write paths and is homed in a shared comment. RL-G04 finds their symbol
 * on any line; every other block's must be on a code line. Exact: RL-G04 fails
 * an entry here whose symbol is on a code line after all (it no longer needs
 * the exception) — and a new block can't join without a reason here.
 */
const COMMENT_SYMBOLS: Record<string, string> = {
  'NO-QUIET-HOURS': 'file-level: the nag ladder module, its heading',
  'DAY-BOUNDARY-SWITCH': 'file-level: the day boundary module, its heading',
  'SEG-NEVER-NOTIFIED': 'file-level: the task segments module, its heading',
  'DAY-GUARD': 'file-level: names the guard test that enforces it',
  'NEW-ENDS': 'written in every horizon-change path; homed in the shared New comment',
  'NEW-COUNT': 'written wherever the considered stamp is; homed in the shared New comment',
}

/**
 * Every file a RULE block may live in: src/ (TypeScript, SQL) and, since
 * 2026-11-22, the native apps' Swift under ios/ and macos/ (the notification
 * checklists' TNC and NCL rules). Xcode's generated project bundles hold no
 * Swift, so the walk skips nothing.
 */
function sources(): string[] {
  const walk = (dir: string, ext: RegExp): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) return walk(p, ext)
      return ext.test(e.name) ? [p] : []
    })
  return [
    ...walk(path.join(ROOT, 'src'), /\.(tsx?|sql)$/),
    ...walk(path.join(ROOT, 'ios'), /\.swift$/),
    ...walk(path.join(ROOT, 'macos'), /\.swift$/),
  ]
    .map((p) => path.relative(ROOT, p))
    .filter((rel) => rel !== REGISTRY_FILE)
}

interface Found {
  id: string
  file: string
  /** 0-based line index of the marker. */
  line: number
}

const lines = new Map<string, string[]>()
const homes: Found[] = []
const pointers: { id: string; home: string; file: string; line: number }[] = []
for (const file of sources()) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n')
  lines.set(file, text)
  text.forEach((l, i) => {
    for (const m of l.matchAll(HOME_MARKER)) homes.push({ id: m[1], file, line: i })
    for (const m of l.matchAll(POINTER)) pointers.push({ id: m[1], home: m[2], file, line: i })
  })
}
const where = (f: Found) => `${f.file}:${f.line + 1}`
const ids = Object.keys(registry)

describe('RL-G: every task-state rule has one commented home (src/lib/rule-registry.ts)', () => {
  test('RL-G01: every registered id has exactly one RULE block', () => {
    const wrong = ids
      .map((id) => ({ id, found: homes.filter((h) => h.id === id) }))
      .filter((x) => x.found.length !== 1)
      .map((x) => `${x.id}: found ${x.found.length} (${x.found.map(where).join(', ')})`)
    expect(wrong).toEqual([])
  })

  test('RL-G02: each block is in its registered home file, which exists', () => {
    const wrong: string[] = []
    for (const id of ids) {
      const { home } = registry[id]
      if (!fs.existsSync(path.join(ROOT, home))) wrong.push(`${id}: no file ${home}`)
      for (const h of homes.filter((x) => x.id === id)) {
        if (h.file !== home) wrong.push(`${id}: block at ${where(h)}, registered home ${home}`)
      }
    }
    expect(wrong).toEqual([])
  })

  test('RL-G03: every RULE block in src/, ios/ and macos/ is registered (no orphans)', () => {
    const orphans = homes.filter((h) => !(h.id in registry)).map((h) => `${h.id} at ${where(h)}`)
    expect(orphans).toEqual([])
  })

  test(`RL-G04: each home's symbol appears on a code line within ${SYMBOL_WINDOW} lines after its block`, () => {
    const wrong = homes
      .filter((h) => h.id in registry)
      .flatMap((h) => {
        const file = lines.get(h.file)!
        const after = file.slice(h.line + 1, h.line + 1 + SYMBOL_WINDOW)
        const { symbol } = registry[h.id]
        const onCode = after.some((l) => !isCommentLine(h.file, l) && l.includes(symbol))
        if (h.id in COMMENT_SYMBOLS) {
          if (onCode) return [`${h.id} at ${where(h)}: "${symbol}" is on a code line now`]
          if (!after.some((l) => l.includes(symbol)))
            return [`${h.id} at ${where(h)}: no "${symbol}"`]
          return []
        }
        return onCode ? [] : [`${h.id} at ${where(h)}: no "${symbol}" on a code line`]
      })
    expect(wrong).toEqual([])
  })

  test('RL-G04b: every comment-symbol exception names a registered rule', () => {
    expect(Object.keys(COMMENT_SYMBOLS).filter((id) => !(id in registry))).toEqual([])
  })

  test(`RL-G05: each block has its Why and Ruling lines within ${FIELD_WINDOW} lines`, () => {
    const wrong = homes
      .filter((h) => {
        const next = lines
          .get(h.file)!
          .slice(h.line, h.line + 1 + FIELD_WINDOW)
          .join('\n')
        return !next.includes('Why:') || !next.includes('Ruling:')
      })
      .map(where)
    expect(wrong).toEqual([])
  })

  test('RL-G06: every pointer names a registered id and that id’s home', () => {
    const wrong = pointers
      .filter((p) => !(p.id in registry) || registry[p.id].home !== p.home)
      .map((p) => `${p.file}:${p.line + 1}: ${p.id} → ${p.home}`)
    expect(wrong).toEqual([])
  })

  // A Swift pin (ios/Tests/Logic/*.swift) names a `// MARK:` line that names
  // the id: XCTest method names can't start with "TNC-1". A TypeScript pin
  // names a plain `test(`, `it(` or `describe(` on a code line: not a
  // commented-out line, and not `.skip`, `.todo`, `.fails` or `.only` on the
  // pin itself (a pin that doesn't run, or runs alone, pins nothing). An
  // enclosing `describe.skip(` is not seen (see the header's known gaps).
  test('RL-G07: every pin names a file that holds a plain test or describe, on a code line, titled with its id', () => {
    const wrong: string[] = []
    for (const [id, { pins }] of Object.entries(registry)) {
      for (const pin of pins) {
        const [file, testId] = pin.split('#')
        const abs = path.join(ROOT, file)
        if (!testId || !fs.existsSync(abs)) {
          wrong.push(`${id}: ${pin} (no file)`)
          continue
        }
        const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const text = fs.readFileSync(abs, 'utf8')
        const found = file.endsWith('.swift')
          ? new RegExp(`//\\s*MARK:[^\\n]*\\b${escaped}(?![\\w-])`).test(text)
          : new RegExp(`(?<![\\w.$])(?:test|it|describe)\\(\\s*['"\`]${escaped}(?![\\w-])`).test(
              text
                .split('\n')
                .map((l) => (isCommentLine(file, l) ? '' : l))
                .join('\n'),
            )
        if (!found) wrong.push(`${id}: ${pin} (no such running title)`)
      }
    }
    expect(wrong).toEqual([])
  })

  test('RL-G09: every rule is pinned, or says why not (`unpinned`)', () => {
    const wrong = Object.entries(registry).flatMap(([id, { pins, unpinned }]) => {
      if (pins.length > 0 && unpinned !== undefined) return [`${id}: pinned AND unpinned`]
      if (pins.length === 0 && !unpinned?.trim()) return [`${id}: no pin and no unpinned reason`]
      return []
    })
    expect(wrong).toEqual([])
  })

  test('RL-G08: every RULE X cited in docs/TASK-MODEL.md is registered', () => {
    const doc = fs.readFileSync(path.join(ROOT, 'docs/TASK-MODEL.md'), 'utf8')
    const cited = [...doc.matchAll(DOC_CITE)].map((m) => m[1])
    expect(cited.length).toBeGreaterThan(0)
    expect(cited.filter((id) => !(id in registry))).toEqual([])
  })
})
