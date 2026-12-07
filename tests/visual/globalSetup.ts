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

import Database from 'better-sqlite3'
import bcrypt from 'bcrypt'
import fs from 'fs'
import path from 'path'
import { VISUAL_DB, VISUAL_DIR, VISUAL_PASSWORD, VISUAL_TZ, VISUAL_USER } from './visual-at'

const DB_PATH = VISUAL_DB
const SCHEMA_PATH = path.join(process.cwd(), 'src', 'core', 'db', 'schema.sql')

export default async function globalSetup() {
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
