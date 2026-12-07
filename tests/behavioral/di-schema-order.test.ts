/**
 * DI-S01: schema.sql never indexes a column that runMigrations adds.
 *
 * getDb() runs schema.sql BEFORE runMigrations(). On a fresh database every
 * column is in the CREATE TABLE, so an index on it works. On an EXISTING
 * database the CREATE TABLE IF NOT EXISTS is skipped: a column that only
 * runMigrations' ALTER TABLE adds does not exist yet, so a CREATE INDEX on it
 * in schema.sql fails with "no such column" and the migration never runs.
 * Every test database is built fresh, so nothing else catches it — it took
 * prod down for one deploy on 2026-10-24 (`idx_tasks_target_slot`, rolled
 * back in seconds). Such an index belongs in runMigrations, after its ALTER.
 *
 * Static, by design: it reads runMigrations' source, so it runs in the
 * behavioral suite without an old database. `npm run test:upgrade` (its own
 * CI job) is the runtime check: it opens real older schemas with this code.
 */

import { describe, expect, test } from 'vitest'
import fs from 'fs'
import path from 'path'

const root = process.cwd()
const schema = fs.readFileSync(path.join(root, 'src/core/db/schema.sql'), 'utf8')
// runMigrations and the data steps it calls (CORE-18: moved out of index.ts).
const migrations = ['src/core/db/migrations.ts', 'src/core/db/data-steps.ts']
  .map((f) => fs.readFileSync(path.join(root, f), 'utf8'))
  .join('\n')

/**
 * The values of the `for (const <name> of [ ... ])` loop that ENCLOSES `at`:
 * the nearest such loop whose body (its braces counted, `${…}` left out)
 * has not closed by `at`. A loop of the same name that closed before it is
 * another statement's. A value's first word is the column
 * (`'day_start_time TEXT'` → `day_start_time`). Null when none encloses it.
 */
function loopValues(name: string, at: number): string[] | null {
  const header = new RegExp(`for \\(const ${name} of \\[([^\\]]*)\\]\\)\\s*\\{`, 'g')
  const loops = [...migrations.slice(0, at).matchAll(header)].reverse()
  for (const loop of loops) {
    const body = migrations.slice(loop.index + loop[0].length, at).replace(/\$\{\w+\}/g, '')
    // Still open at `at`: the depth never drops below the loop's own brace.
    let depth = 0
    let closed = false
    for (const ch of body) {
      if (ch === '{') depth++
      else if (ch === '}' && --depth < 0) {
        closed = true
        break
      }
    }
    if (!closed) return [...loop[1].matchAll(/'([^']*)'/g)].map((m) => m[1].split(' ')[0])
  }
  return null
}

/**
 * `table.column` for every column an ALTER TABLE … ADD COLUMN adds in
 * runMigrations — the literal ones, and the ones a loop builds
 * (`ADD COLUMN ${col}`, 2026-12-06, cleanup audit TEST-3: eight of them,
 * on_deck_day, queued_at, day_start_time, client and token_name among them,
 * were invisible to the literal match). A loop-built ALTER this can't read
 * (its names not in an array literal of an enclosing `for (const x of [...])`)
 * is a failure of its own, in `unreadable`.
 */
function addedColumns(): { added: Set<string>; unreadable: string[] } {
  const added = new Set<string>()
  const unreadable: string[] = []
  const re = /ALTER TABLE\s+(\w+|\$\{(\w+)\})\s+ADD COLUMN\s+(\w+|\$\{(\w+)\})/g
  for (const m of migrations.matchAll(re)) {
    const tables = m[2] ? loopValues(m[2], m.index) : [m[1]]
    const columns = m[4] ? loopValues(m[4], m.index) : [m[3]]
    if (!tables?.length || !columns?.length) {
      unreadable.push(m[0])
      continue
    }
    for (const t of tables) for (const c of columns) added.add(`${t}.${c}`)
  }
  return { added, unreadable }
}

/** Each CREATE INDEX in schema.sql (comments stripped): its table and the columns it names. */
function schemaIndexes(): { name: string; table: string; columns: string[] }[] {
  const sql = schema.replace(/--[^\n]*/g, '')
  const out: { name: string; table: string; columns: string[] }[] = []
  const re =
    /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF NOT EXISTS\s+)?(\w+)\s+ON\s+(\w+)\s*\(([^)]*)\)([^;]*);/gi
  for (const m of sql.matchAll(re)) {
    const words = `${m[3]} ${m[4]}`.match(/[A-Za-z_]\w*/g) ?? []
    out.push({ name: m[1], table: m[2], columns: words })
  }
  return out
}

describe('DI-S01: schema.sql never indexes a column runMigrations adds', () => {
  test('the scan finds the migrations and the indexes', () => {
    expect(addedColumns().added.size).toBeGreaterThan(10)
    expect(schemaIndexes().length).toBeGreaterThan(10)
  })

  test('every loop-built ALTER resolves to its table and columns', () => {
    const { added, unreadable } = addedColumns()
    expect(unreadable).toEqual([])
    // One from each loop shape: a column loop, a split 'name TYPE' loop, and a
    // table × column loop.
    for (const col of [
      'tasks.on_deck_day',
      'tasks.queued_at',
      'users.morning_slot_id',
      'users.day_start_time',
      'activity_log.client',
      'undo_log.token_name',
    ]) {
      expect(added, col).toContain(col)
    }
  })

  test('no index in schema.sql names a migration-added column of its table', () => {
    const { added } = addedColumns()
    const offenders = schemaIndexes().flatMap((ix) =>
      ix.columns
        .filter((c) => added.has(`${ix.table}.${c}`))
        .map((c) => `${ix.name} on ${ix.table}.${c}`),
    )
    expect(offenders).toEqual([])
  })
})
