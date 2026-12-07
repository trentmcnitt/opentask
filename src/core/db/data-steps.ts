/**
 * The startup DATA steps `runMigrations` calls (moved verbatim from
 * index.ts, CORE-18, 2026-12-07): each is idempotent — its WHERE or existence
 * check makes a second run a no-op — and runs on every start, in the order
 * `runMigrations` gives (migrations.ts). `hasColumn` lives here because both
 * files use it.
 */

import Database from 'better-sqlite3'
import { PROVENANCE_LABELS, SYSTEM_LABELS } from '@/lib/label-vocabulary'
import { log } from '@/lib/logger'
import { openTaskDayOf } from '@/lib/opentask-day'
import { dayStartTimeOf } from '@/lib/anchor-times'

/**
 * Quota reminders (2026-09-24) — see src/core/tasks/quota-prompts.ts. Its own
 * function only to keep `runMigrations` from growing further.
 *
 * NULL config means "the defaults for this quota's period", which is ON for
 * every existing daily/weekly/monthly quota — the same default for all users.
 */
export function migrateQuotaPrompts(database: Database.Database): void {
  if (!hasColumn(database, 'tasks', 'quota_prompt_config')) {
    database.exec('ALTER TABLE tasks ADD COLUMN quota_prompt_config TEXT DEFAULT NULL')
  }
  if (!hasColumn(database, 'tasks', 'quota_day_state')) {
    database.exec('ALTER TABLE tasks ADD COLUMN quota_day_state TEXT DEFAULT NULL')
  }
  // A reminder's one-day move to a later period (2026-11-21, RM-MOVE-STORE).
  if (!hasColumn(database, 'tasks', 'day_move')) {
    database.exec('ALTER TABLE tasks ADD COLUMN day_move TEXT DEFAULT NULL')
  }
  if (!hasColumn(database, 'users', 'quota_prompt_slot_id')) {
    database.exec('ALTER TABLE users ADD COLUMN quota_prompt_slot_id INTEGER DEFAULT NULL')
  }
  if (!hasColumn(database, 'users', 'quota_prompts_enabled')) {
    database.exec('ALTER TABLE users ADD COLUMN quota_prompts_enabled INTEGER NOT NULL DEFAULT 1')
  }
}

/**
 * The user's switches for the quiet notifications: the "AI finished" push for
 * a just-added task (2026-09-29, src/core/notifications/enrichment-notify.ts)
 * and the bulk snooze feedback push (sweep-feedback.ts). Both on by default. A
 * function only to keep `runMigrations` from growing further.
 */
export function migrateEnrichmentNotifications(database: Database.Database): void {
  if (!hasColumn(database, 'users', 'enrichment_notifications_enabled')) {
    database.exec(
      'ALTER TABLE users ADD COLUMN enrichment_notifications_enabled INTEGER NOT NULL DEFAULT 1',
    )
  }
  // The bulk snooze feedback push (2026-10-04,
  // src/core/notifications/sweep-feedback.ts). On by default too.
  if (!hasColumn(database, 'users', 'sweep_feedback_notifications_enabled')) {
    database.exec(
      'ALTER TABLE users ADD COLUMN sweep_feedback_notifications_enabled INTEGER NOT NULL DEFAULT 1',
    )
  }
}

/**
 * Anchor times (2026-10-21, `src/lib/anchor-times.ts`): Morning, Wake and
 * Sleep may each link to a reminder period (`*_slot_id`, NULL = custom), and
 * the number pad's four buttons are a setting (`pad_presets`, NULL = the four
 * it always had). No backfill: NULL everywhere reads exactly as before.
 */
export function migrateAnchorTimes(database: Database.Database): void {
  for (const column of ['morning_slot_id', 'wake_slot_id', 'sleep_slot_id']) {
    if (!hasColumn(database, 'users', column)) {
      database.exec(`ALTER TABLE users ADD COLUMN ${column} INTEGER DEFAULT NULL`)
    }
  }
  if (!hasColumn(database, 'users', 'pad_presets')) {
    database.exec('ALTER TABLE users ADD COLUMN pad_presets TEXT DEFAULT NULL')
  }
  // "Day starts at" (2026-10-23): both NULL = the first period's start, the
  // rollover every user had before, so no backfill.
  for (const column of ['day_start_time TEXT', 'day_start_slot_id INTEGER']) {
    const [name] = column.split(' ')
    if (!hasColumn(database, 'users', name)) {
      database.exec(`ALTER TABLE users ADD COLUMN ${column} DEFAULT NULL`)
    }
  }
}

export function hasColumn(database: Database.Database, table: string, column: string): boolean {
  const cols = database.pragma(`table_info(${table})`) as { name: string }[]
  return cols.some((c) => c.name === column)
}

/**
 * REPEAT ENDS (2026-10-22, docs/TASK-MODEL.md § Repeat ends): a stored rule
 * is END-FREE — the end lives in `repeat_count` / `repeat_until`. A row
 * whose rule still carries COUNT or UNTIL (validation refused them until
 * now; another install may have some by hand or by an old import) has the
 * end LIFTED into the columns and stripped from the rule: COUNT=n →
 * `repeat_count` n (counting from now: `repeat_count_used` 0, A3), UNTIL's
 * YYYYMMDD → `repeat_until`, taken literally as the local last day. A column
 * already set wins; COUNT wins over UNTIL when a rule has both (they are
 * exclusive); a value out of range (COUNT outside 1..999, a malformed
 * UNTIL) is dropped with the rest of the end. A REMINDER or a QUOTA can't
 * have an end (`ends_kind`), so its rule's end is STRIPPED and not lifted —
 * lifted, every later edit of the row would be refused — and its id logged.
 * Idempotent: a stripped rule no longer matches. Returns the rows lifted, and
 * the ids only stripped.
 */
export function liftRuleEnds(database: Database.Database): { lifted: number; stripped: number[] } {
  const rows = database
    .prepare(
      `SELECT id, rrule, repeat_count, repeat_until, is_reminder, is_tracked, progress_target
         FROM tasks
        WHERE rrule IS NOT NULL AND (rrule LIKE '%COUNT=%' OR rrule LIKE '%UNTIL=%')`,
    )
    .all() as {
    id: number
    rrule: string
    repeat_count: number | null
    repeat_until: string | null
    is_reminder: number
    is_tracked: number
    progress_target: number
  }[]
  const write = database.prepare(
    `UPDATE tasks
        SET rrule = ?, repeat_count = ?, repeat_until = ?,
            repeat_count_used = CASE WHEN ? THEN 0 ELSE repeat_count_used END
      WHERE id = ?`,
  )
  let lifted = 0
  const stripped: number[] = []
  database.transaction(() => {
    for (const row of rows) {
      let count: number | null = null
      let until: string | null = null
      const kept: string[] = []
      for (const part of row.rrule.split(';')) {
        const [key, value = ''] = part.split('=')
        const name = key.trim().toUpperCase()
        if (name === 'COUNT') {
          const n = /^\d+$/.test(value.trim()) ? parseInt(value, 10) : NaN
          if (n >= 1 && n <= 999) count = n
        } else if (name === 'UNTIL') {
          const m = value.trim().match(/^(\d{4})(\d{2})(\d{2})/)
          if (m) until = `${m[1]}-${m[2]}-${m[3]}`
        } else kept.push(part)
      }
      // A reminder or a quota (`isTracked`'s rule): the end goes, nothing lifted.
      if (row.is_reminder === 1 || row.is_tracked === 1 || row.progress_target > 1) {
        database.prepare('UPDATE tasks SET rrule = ? WHERE id = ?').run(kept.join(';'), row.id)
        stripped.push(row.id)
        continue
      }
      if (row.repeat_count !== null || row.repeat_until !== null) {
        count = row.repeat_count
        until = row.repeat_until
      } else if (count !== null) {
        until = null
      }
      const changedEnd = count !== row.repeat_count || until !== row.repeat_until
      write.run(kept.join(';'), count, until, changedEnd ? 1 : 0, row.id)
      lifted++
    }
  })()
  return { lifted, stripped }
}

/**
 * THE ROLLOVER'S DEPLOY STAMP (task queue PR 2, 2026-10-19). Every user whose
 * `last_rollover_date` is NULL gets their CURRENT OpenTask day — so the first
 * deploy strips nothing, and the first strip is the next real rollover.
 * Runs on every startup, switch on or off; the `IS NULL` makes a second run a
 * no-op. The rollover job itself also treats a NULL as "stamp, don't strip"
 * (a user created after this ran), so NULL never means "never ran".
 */
export function stampRolloverDates(database: Database.Database, now: Date = new Date()): number {
  // The day start through `dayStartTimeOf` (the resolver's rule over bare
  // rows): this runs at startup, below the layer `getDayStart` lives in.
  const users = database
    .prepare(
      'SELECT id, timezone, day_start_time, day_start_slot_id FROM users WHERE last_rollover_date IS NULL',
    )
    .all() as {
    id: number
    timezone: string
    day_start_time: string | null
    day_start_slot_id: number | null
  }[]
  if (users.length === 0) return 0
  const slots = database.prepare('SELECT id, start_time FROM time_slots WHERE user_id = ?')
  const stamp = database.prepare('UPDATE users SET last_rollover_date = ? WHERE id = ?')
  let stamped = 0
  for (const u of users) {
    try {
      const time = dayStartTimeOf(u, slots.all(u.id) as { id: number; start_time: string }[])
      stamp.run(openTaskDayOf(now, u.timezone, time), u.id)
      stamped++
    } catch (err) {
      // A malformed zone or day start: left NULL, and the job stamps it
      // (or skips it) on its own. Never block startup.
      log.warn('db', `Rollover stamp skipped for user ${u.id}:`, err)
    }
  }
  return stamped
}

/**
 * Rewrite a stored retired `default_grouping` to `'project'` (Now):
 *
 * - `'time'` — the due-date grouping. The dashboard's "All" chip became the
 *   by-project grouping again on 2026-09-30; this reversed
 *   `retireProjectGrouping`, the 2026-09-29 step that rewrote every 'project'
 *   to 'time' when the Projects view was retired by mistake.
 * - `'slot'` — the Today view (§7.3), dropped on 2026-10-14 when All became
 *   Now (`src/lib/grouping.ts`).
 *
 * Every reader already coerces both to 'project' (`coerceGrouping`), so this
 * is not what makes those users land on Now; it makes the column say what
 * they see, so nothing downstream has to keep remembering the old values. It
 * also covers users created on a database whose `users` table was made while
 * the column's default was 'time': SQLite keeps that old `DEFAULT 'time'`
 * (only a fresh `schema.sql` has `DEFAULT 'project'`), so such a user holds
 * 'time' until the next start runs this again.
 *
 * Data-only and idempotent by construction — the WHERE clause matches nothing
 * once it has run — so, like `clearQuotaDueDates`, it runs on every start.
 * Exported so a behavioral test can call it directly.
 */
export function restoreProjectGrouping(database: Database.Database): void {
  database.exec(
    `UPDATE users SET default_grouping = 'project' WHERE default_grouping IN ('time', 'slot')`,
  )
}

/**
 * §5: a quota has no due date — drop the ones already stored (2026-09-08).
 *
 * Every quota in the corpus carries a `due_at` left over from the life it had
 * before it became one, and the §9 migration that rewrote quota rules to the
 * bare period ("FREQ=WEEKLY") did not touch it. It was never the period
 * boundary and was never true: on the dev corpus, 15 of 19 quotas held the
 * same date in the past while their real period anchor
 * (`progress_period_start`) sat days later. That stale date is what made a
 * quota show up as overdue debt in counts and offer a snooze grid.
 *
 * `original_due_at` goes with it: it is the occurrence origin of a due date
 * that no longer exists, and left behind it makes `is_snoozed` true in the API
 * response for a row that cannot be snoozed.
 *
 * Data-only, so there is no new column to hang a `hasColumn` guard on and no
 * migrations table in this app to record a version in. It is instead
 * idempotent by construction — the WHERE clause matches nothing once it has
 * run — and left to run on every start, where it also repairs any quota that
 * somehow acquires a date again.
 *
 * Exported so a behavioral test can call it directly.
 */
/** How recent an unset task must be, at the seed, to start out New. */
export const NEW_SEED_RECENT_DAYS = 7

/**
 * RULE NEW-SEED: At the one startup that adds the New columns, every task
 *   that already exists has New ended (new_ended_at = that moment), except a
 *   task with no horizon created in the 7 days before it, which starts New
 *   with a count of 0. An OPEN one-off (not done, trashed or archived) with
 *   no horizon created earlier also gets horizon = weeks, with horizon_set_at left NULL: a horizon set by hand or
 *   by enrichment always has that stamp, so a seeded one stays tellable
 *   apart, and Process's growth clock for it (from created_at, as Weeks) is
 *   what it was.
 * Why: Unset reads as Days from this build on. Without the seed every old
 *   task would read as never considered and sit under New, and every old
 *   unset task would come round daily.
 * Ruling: Trent 2026-11-17: "Just make all 108 weeks unless they were
 *   created over the past 5 to 7 days… I just want to make sure they would
 *   show up in new."
 */
export function seedNewEnded(database: Database.Database, now: Date): void {
  const stamp = now.toISOString()
  const line = new Date(now.getTime() - NEW_SEED_RECENT_DAYS * 86_400_000).toISOString()
  // created_at is 'YYYY-MM-DD HH:MM:SS' (SQL default) or ISO: compare as instants.
  const recentUnset = `horizon IS NULL AND julianday(created_at) >= julianday(@line)`
  database
    .prepare(`UPDATE tasks SET new_ended_at = @stamp WHERE NOT (${recentUnset})`)
    .run({ stamp, line })
  database
    .prepare(
      `UPDATE tasks SET horizon = 'weeks'
        WHERE horizon IS NULL AND julianday(created_at) < julianday(@line)
          AND rrule IS NULL AND is_reminder = 0 AND is_tracked = 0
          AND done = 0 AND deleted_at IS NULL AND archived_at IS NULL`,
    )
    .run({ line })
}

export function clearQuotaDueDates(database: Database.Database): void {
  database.exec(
    `UPDATE tasks
        SET due_at = NULL, original_due_at = NULL
      WHERE (is_tracked = 1 OR progress_target > 1)
        AND (due_at IS NOT NULL OR original_due_at IS NOT NULL)`,
  )
}

/**
 * Give every existing user the default time slots (REDESIGN-V03 §6.0).
 *
 * `seedDefaultTimeSlots` runs at user creation, but users who existed before
 * this shipped would otherwise have none — and a user with no slots gets a
 * dashboard where every item falls into the un-slotted group, which looks
 * broken rather than empty.
 *
 * Only touches users who have zero slots, so customised boundaries are never
 * clobbered.
 */
export function backfillTimeSlots(database: Database.Database): void {
  // Kept in sync with DEFAULT_TIME_SLOTS in src/core/time-slots. Duplicated
  // rather than imported because that module imports getDb from the db index
  // (index.ts), which runs these steps at startup: importing it here would
  // close a cycle at module-init time, exactly where it would break.
  const defaults: [string, string][] = [
    ['Early morning', '07:00'],
    // Was "Before work" — the spec's guess at the 09:00 cluster. Trent
    // (2026-09-05): "10 am is not before work… it's just morning."
    ['Morning', '09:00'],
    ['Midday', '12:00'],
    ['Afternoon', '16:00'],
    ['Evening', '20:30'],
  ]

  const insert = database.prepare(
    'INSERT INTO time_slots (user_id, label, start_time, sort_order) VALUES (?, ?, ?, ?)',
  )

  const run = database.transaction(() => {
    const users = database
      .prepare(
        `SELECT u.id FROM users u
          WHERE NOT EXISTS (SELECT 1 FROM time_slots s WHERE s.user_id = u.id)`,
      )
      .all() as { id: number }[]

    for (const user of users) {
      defaults.forEach(([label, startTime], index) => {
        insert.run(user.id, label, startTime, index)
      })
    }
  })

  run()
}

/**
 * `ai-locked` RETIRED (2026-10-28, Trent: "let's just get rid of AI locked as
 * a concept"). It only made enrichment skip a task, and no task carried it.
 * The backfill seeded it into every user's registry as system vocabulary;
 * this deletes it there (Trent approved all four accounts) and strips it from
 * any task that still has it, so the label is simply gone. Runs BEFORE the
 * backfill, which would otherwise re-register a task's copy as a domain label.
 * Idempotent: a second run finds nothing.
 */
export function retireAiLockedLabel(database: Database.Database): {
  registry: number
  tasks: number
} {
  const run = database.transaction(() => {
    const rows = database
      .prepare(
        `SELECT id, labels FROM tasks
         WHERE EXISTS (SELECT 1 FROM json_each(labels) WHERE value = 'ai-locked')`,
      )
      .all() as { id: number; labels: string }[]
    const update = database.prepare('UPDATE tasks SET labels = ? WHERE id = ?')
    for (const row of rows) {
      const labels = (JSON.parse(row.labels) as string[]).filter((l) => l !== 'ai-locked')
      update.run(JSON.stringify(labels), row.id)
    }
    const registry = database.prepare("DELETE FROM labels WHERE name = 'ai-locked'").run().changes
    return { registry, tasks: rows.length }
  })
  return run()
}

/**
 * `ai-proposed` RENAMED `ai-auto` (2026-10-28, Trent approved every account).
 * Each user's registry row is renamed in place (its id, facet and colour
 * kept; dropped instead where an `ai-auto` row already exists), each task's
 * label is renamed where it stands in the list (once, if both were there),
 * and the undo log's snapshots are rewritten, so an undo never puts the old
 * name back. Input still accepts the old name (`LABEL_ALIASES`). Runs BEFORE
 * the backfill, which would otherwise re-register a leftover copy.
 * Idempotent: a second run finds nothing.
 */
export function renameAiProposedLabel(database: Database.Database): {
  registry: number
  tasks: number
  undo: number
} {
  const OLD = 'ai-proposed'
  const NEW = PROVENANCE_LABELS.auto
  const run = database.transaction(() => {
    const dropped = database
      .prepare(
        `DELETE FROM labels WHERE name = ? AND user_id IN
           (SELECT user_id FROM labels WHERE name = ?)`,
      )
      .run(OLD, NEW).changes
    const renamedRows = database
      .prepare('UPDATE labels SET name = ? WHERE name = ?')
      .run(NEW, OLD).changes
    const rows = database
      .prepare(
        `SELECT id, labels FROM tasks
         WHERE EXISTS (SELECT 1 FROM json_each(labels) WHERE value = ?)`,
      )
      .all(OLD) as { id: number; labels: string }[]
    const update = database.prepare('UPDATE tasks SET labels = ? WHERE id = ?')
    for (const row of rows) {
      const labels = (JSON.parse(row.labels) as string[]).map((l) => (l === OLD ? NEW : l))
      update.run(JSON.stringify([...new Set(labels)]), row.id)
    }
    // Snapshots are JSON: the old name only ever appears as a quoted string.
    const undo = database
      .prepare(
        `UPDATE undo_log SET snapshot = REPLACE(snapshot, '"${OLD}"', '"${NEW}"')
         WHERE snapshot LIKE '%"${OLD}"%'`,
      )
      .run().changes
    return { registry: dropped + renamedRows, tasks: rows.length, undo }
  })
  return run()
}

/**
 * Seed the label registry from labels already in use (REDESIGN-V03 §7.2).
 *
 * Enforcement rejects unknown labels, so the registry MUST be populated before
 * validation turns on — otherwise every existing task fails the moment anyone
 * edits it. This runs on startup, ahead of any request.
 *
 * Sources both `tasks.labels` (the labels actually on tasks) and each user's
 * `label_config` (labels they styled but may have since removed from every
 * task) so nothing already known to the app is treated as a typo.
 *
 * Idempotent: INSERT OR IGNORE against the unique (user_id, name) index, so
 * re-running adds only genuinely new values. Labels created after this point
 * come through the API's explicit create path, not from here.
 */
export function backfillLabelRegistry(database: Database.Database): void {
  const insert = database.prepare(
    'INSERT OR IGNORE INTO labels (user_id, name, facet) VALUES (?, ?, ?)',
  )

  // Operational labels carry behavior rather than domain meaning. Recording the
  // facet here keeps the chip bar's AND-across-facets grouping correct without
  // a second pass to classify them later.
  const OPERATIONAL = SYSTEM_LABELS

  const backfill = database.transaction(() => {
    // Seed the operational labels for every user regardless of current use.
    // These are system vocabulary, not user taxonomy: `ai-added` in particular
    // must already exist or the first `confirm` on a task would be rejected as
    // an unknown label by the very validation this registry adds.
    const allUsers = database.prepare('SELECT id FROM users').all() as { id: number }[]
    for (const user of allUsers) {
      for (const name of OPERATIONAL) {
        insert.run(user.id, name, 'operational')
      }
    }

    const taskRows = database.prepare('SELECT user_id, labels FROM tasks').all() as {
      user_id: number
      labels: string
    }[]
    for (const row of taskRows) {
      let parsed: unknown
      try {
        parsed = JSON.parse(row.labels || '[]')
      } catch {
        continue
      }
      if (!Array.isArray(parsed)) continue
      for (const name of parsed) {
        if (typeof name !== 'string' || name.length === 0) continue
        insert.run(row.user_id, name, OPERATIONAL.has(name) ? 'operational' : 'domain')
      }
    }

    const userRows = database.prepare('SELECT id, label_config FROM users').all() as {
      id: number
      label_config: string
    }[]
    for (const row of userRows) {
      let parsed: unknown
      try {
        parsed = JSON.parse(row.label_config || '[]')
      } catch {
        continue
      }
      if (!Array.isArray(parsed)) continue
      for (const entry of parsed) {
        const name = (entry as { name?: unknown })?.name
        if (typeof name !== 'string' || name.length === 0) continue
        insert.run(row.id, name, OPERATIONAL.has(name) ? 'operational' : 'domain')
      }
    }
  })

  backfill()
}
