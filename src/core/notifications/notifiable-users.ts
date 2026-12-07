/**
 * WHO THE CRON SENDERS NOTIFY — one rule for every minute-cron sender
 * (overdue, slot opens, the slot nag, the deadlines nag; nag-map fix #10,
 * 2026-10-22): notifications switched on AND not the demo user.
 *
 * Before this, the event-driven pushes (sweep and cap feedback, "AI
 * finished", widget push) left the demo account out while the cron senders
 * checked `notifications_enabled` alone, so a demo account with notifications
 * switched on (a reset that seeded it so, or a visitor's toggle) would have
 * been nagged. The demo seeds with notifications off, so nothing reached it in
 * practice; this makes the rule the same everywhere instead of relying on that.
 */

import { getDb } from '@/core/db'

// (restates RULE NOTIFIABLE-USERS, home: src/core/notifications/notifiable-users.ts)
/**
 * The condition on `users` (aliased `alias`) for a query that joins its own
 * user columns — the overdue checker's task JOIN.
 */
export function notifiableUserSql(alias = 'users'): string {
  return `${alias}.notifications_enabled = 1 AND ${alias}.is_demo = 0`
}

export interface NotifiableUser {
  id: number
  timezone: string
}

/**
 * RULE NOTIFIABLE-USERS: Cron senders notify only users with notifications_enabled = 1 and is_demo
 *   = 0.
 * Why: One rule for every cron sender, instead of relying on the demo seeding notifications off.
 * Ruling: Nag-map fix #10, 2026-10-22.
 * Restated at: src/core/notifications/notifiable-users.ts (notifiableUserSql).
 */
/** Every user the cron senders may notify, by id. */
export function notifiableUsers(): NotifiableUser[] {
  return getDb()
    .prepare(`SELECT id, timezone FROM users WHERE ${notifiableUserSql()} ORDER BY id`)
    .all() as NotifiableUser[]
}

// (restates RULE NOTIFIABLE-USERS, home: src/core/notifications/notifiable-users.ts)
/**
 * The same rule on a user row already read — the event-driven pushes ("AI
 * finished", "AI failed", the sweep and deadline-cap feedback), which then
 * add their own switch. Before CORE-10 each wrote the check out by hand.
 */
export function isNotifiableUser<T extends { is_demo: number; notifications_enabled: number }>(
  user: T | undefined,
): user is T {
  return !!user && !user.is_demo && !!user.notifications_enabled
}
