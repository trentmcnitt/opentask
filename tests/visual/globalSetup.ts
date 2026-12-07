/**
 * Global setup for the visual-parity harness (tests/visual/parity.spec.ts).
 *
 * A fresh database of its own (`data/test-visual.db`, the visual config's
 * `OPENTASK_DB_PATH`) holding ONE user and their projects — nothing dated.
 * Every task, quota and reminder is made by `seed.setup.ts` after the server's
 * clock is pinned, with each instant worked out from the pinned one.
 *
 * The user is made here, not in the seed step, because the server gives a user
 * its default periods (`backfillTimeSlots`) when it first opens the database —
 * which is after this runs, as for the E2E users (tests/e2e/globalSetup.ts).
 */

import { execFileSync } from 'child_process'
import crypto from 'crypto'
import Database from 'better-sqlite3'
import bcrypt from 'bcrypt'
import fs from 'fs'
import path from 'path'
import { VISUAL_DB, VISUAL_DIR, VISUAL_PASSWORD, VISUAL_TZ, VISUAL_USER } from './visual-at'

const DB_PATH = VISUAL_DB
const SCHEMA_PATH = path.join(process.cwd(), 'src', 'core', 'db', 'schema.sql')

/**
 * The source tree as it stands: HEAD, the uncommitted diff, and every
 * untracked file. Recorded next to the build a harness run makes, so a run on
 * that build (`E2E_PREBUILT=1`) can tell whether the tree has moved since — a
 * checkout or an edit after the build would otherwise compare the old code
 * with its own baseline and pass.
 */
function treeFingerprint(): string {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'buffer' })
  const hash = crypto.createHash('sha256')
  hash.update(git('rev-parse', 'HEAD'))
  hash.update(git('diff', 'HEAD', '--binary'))
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z')
    .toString()
    .split('\0')
    .filter(Boolean)
    .sort()
  for (const file of untracked) {
    hash.update(file)
    hash.update(fs.readFileSync(file))
  }
  return hash.digest('hex')
}

const BUILT_FROM = path.join(process.cwd(), '.next', 'visual-tree.txt')

export default async function globalSetup() {
  // The web server (and its build, unless E2E_PREBUILT=1) starts before this.
  const tree = treeFingerprint()
  if (process.env.E2E_PREBUILT === '1') {
    const built = fs.existsSync(BUILT_FROM) ? fs.readFileSync(BUILT_FROM, 'utf-8') : null
    if (built !== tree) {
      throw new Error(
        'E2E_PREBUILT=1, but the .next on disk was not built by the visual harness from this ' +
          'tree (a checkout, an edit or another build since): run without E2E_PREBUILT.',
      )
    }
  } else {
    fs.writeFileSync(BUILT_FROM, tree)
  }

  fs.mkdirSync(VISUAL_DIR, { recursive: true })
  for (const suffix of ['', '-wal', '-shm']) {
    const f = DB_PATH + suffix
    if (fs.existsSync(f)) fs.unlinkSync(f)
  }
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true })

  const db = new Database(DB_PATH)
  try {
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    db.exec(fs.readFileSync(SCHEMA_PATH, 'utf-8'))
    const hash = await bcrypt.hash(VISUAL_PASSWORD, 4)
    db.prepare(
      'INSERT INTO users (id, email, name, password_hash, timezone) VALUES (?, ?, ?, ?, ?)',
    ).run(1, 'visual@opentask.local', VISUAL_USER, hash, VISUAL_TZ)
    const project = db.prepare(
      'INSERT INTO projects (id, name, owner_id, shared, sort_order) VALUES (?, ?, 1, 0, ?)',
    )
    project.run(1, 'Inbox', 0)
    project.run(2, 'Garden', 1)
    project.run(3, 'Studio', 2)
  } finally {
    db.close()
  }
}
