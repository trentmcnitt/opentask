/**
 * The visual harness's fixed instant X, its fixture user, and the files the
 * seed step hands to the surface projects. See the header of
 * tests/visual/parity.spec.ts.
 */

import fs from 'fs'
import path from 'path'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'
import { expect, type APIRequestContext } from '@playwright/test'

export const VISUAL_TZ = 'America/Chicago'
export const VISUAL_USER = 'visual'
export const VISUAL_PASSWORD = 'visualpass123'
export const VISUAL_DIR = path.join(process.cwd(), '.tmp', 'visual')
export const VISUAL_DB = path.join(process.cwd(), 'data', 'test-visual.db')
/** The signed-in session the seed step saves for the surface projects. */
export const STORAGE_STATE = path.join(VISUAL_DIR, 'auth.json')
const SEEDED_FILE = path.join(VISUAL_DIR, 'seeded.json')

/**
 * X: a Wednesday, mid-Morning (well inside the first period, nowhere near a
 * minute, period or day boundary), in the past of any real run — the server's
 * crons compute on the pinned clock, so it must never be ahead of real time.
 * A constant, never "now": the base run and the branch run must render the
 * same dates, whenever each happens.
 */
export const X = DateTime.fromISO('2026-11-11T10:30:00', { zone: VISUAL_TZ })

export function visualInstant(): DateTime {
  return X
}

/**
 * Pin the server's clock to X. The pin is an offset: the server's clock runs
 * on from X at the real rate, so every test re-pins before it loads a page and
 * the drift stays at a few seconds.
 */
export async function pinServer(request: APIRequestContext): Promise<void> {
  const res = await request.post('/api/test/clock', { data: { now: X.toUTC().toISO() } })
  expect(res.ok(), await res.text()).toBeTruthy()
}

export function writeSeeded(ids: Record<string, number>): void {
  fs.mkdirSync(VISUAL_DIR, { recursive: true })
  fs.writeFileSync(SEEDED_FILE, JSON.stringify(ids, null, 2) + '\n')
}

/** The ids the seed step made, by key. */
export function seeded(): Record<string, number> {
  return JSON.parse(fs.readFileSync(SEEDED_FILE, 'utf-8')) as Record<string, number>
}

/** How many undo entries the visual database holds: every task mutation writes one. */
export function undoEntries(): number {
  const db = new Database(VISUAL_DB, { readonly: true })
  try {
    return (db.prepare('SELECT COUNT(*) AS n FROM undo_log').get() as { n: number }).n
  } finally {
    db.close()
  }
}
