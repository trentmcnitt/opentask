/**
 * KEYBOARD UNDO AND REDO (2026-12-07, the E2E audit's G-4): Cmd/Ctrl-Z and
 * Cmd/Ctrl-Shift-Z (`useUndoRedoShortcuts`), which only quota-panel.spec's Cmd-Z on
 * a quota log touched before.
 *
 * - The dashboard: tick a task done, Cmd-Z brings it back, Cmd-Shift-Z does
 *   it again.
 * - /reminders: consider a reminder, the same two keys.
 *
 * Every step is read back from the SERVER (`done`), not only from the page.
 * The keys go to the page with nothing focused that takes text: the hook
 * leaves a text field's own undo alone, so the click that acted leaves focus
 * on a button, never a field.
 *
 * The dashboard test signs in as a user of its own (`makeUser`, as
 * trash-archive.spec.ts): Undo takes the user's newest entry, and on its own
 * user that is only ever this test's. The /reminders test needs the seeded
 * periods, so it uses the shared user like rm-undo-instant.spec.ts, with its
 * own reminders and cleanup.
 */
import path from 'path'
import bcrypt from 'bcrypt'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'
import type { Page } from '@playwright/test'
import { test, expect, backdateCreated, uniqueTitle } from './fixtures'

const PASSWORD = 'keyboard-undo-pass'
const TZ = process.env.E2E_TZ || 'America/Chicago'

/** A new user with an Inbox; returns its login name. */
async function makeUser(): Promise<string> {
  const name = `ku${Date.now()}${Math.floor(Math.random() * 1e6)}`
  const hash = await bcrypt.hash(PASSWORD, 4)
  const db = new Database(path.join(process.cwd(), 'data', 'test-e2e.db'))
  try {
    const userId = db
      .prepare(`INSERT INTO users (email, name, password_hash, timezone) VALUES (?, ?, ?, ?)`)
      .run(`${name}@opentask.local`, name, hash, TZ).lastInsertRowid
    db.prepare(
      `INSERT INTO projects (name, owner_id, shared, sort_order) VALUES ('Inbox', ?, 0, 0)`,
    ).run(userId)
  } finally {
    db.close()
  }
  return name
}

async function isDone(page: Page, id: number): Promise<boolean> {
  const res = await page.request.get(`/api/tasks/${id}`)
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.done as boolean
}

/** A moment a few minutes ago, today: a reminder there is in a slot that has started. */
function inStartedSlot(): string {
  const now = DateTime.now().setZone(TZ)
  const passed = now.minus({ minutes: 5 })
  const safe = passed.hasSame(now, 'day') ? passed : now.startOf('day').plus({ minutes: 1 })
  return safe.toUTC().toISO() as string
}

test('the dashboard: done, Cmd-Z brings it back, Cmd-Shift-Z does it again', async ({ page }) => {
  const name = await makeUser()
  await page.goto('/login')
  await page.getByLabel('Username').fill(name)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL('/')
  // Newest: every open task in one list.
  const pref = await page.request.patch('/api/user/preferences', {
    data: { default_grouping: 'new' },
  })
  expect(pref.ok()).toBeTruthy()
  const title = uniqueTitle('KU dashboard')
  const res = await page.request.post('/api/tasks', { data: { title } })
  expect(res.ok()).toBeTruthy()
  const id = (await res.json()).data.id as number
  backdateCreated([id])

  await page.goto('/')
  const row = page.locator(`#task-row-${id}`)
  await expect(row).toBeVisible()
  await page.getByRole('button', { name: `Mark "${title}" as done` }).click()
  await expect.poll(() => isDone(page, id)).toBe(true)
  await expect(row).toHaveCount(0)

  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => isDone(page, id)).toBe(false)
  await expect(row).toBeVisible()

  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(() => isDone(page, id)).toBe(true)
  await expect(row).toHaveCount(0)
})

test('/reminders: considered, Cmd-Z brings it back, Cmd-Shift-Z considers it again', async ({
  authenticatedPage: page,
}) => {
  const title = uniqueTitle('KU reminder')
  const res = await page.request.post('/api/tasks', {
    data: { is_reminder: true, title, due_at: inStartedSlot() },
  })
  expect(res.ok()).toBeTruthy()
  const id = (await res.json()).data.id as number
  const row = page.locator(`li[data-reminder-id="${id}"]`)
  try {
    await page.goto('/reminders')
    await expect(row).toBeVisible()
    await page.getByRole('button', { name: `Mark "${title}" as considered` }).click()
    await expect(row).toHaveCount(0)
    await expect.poll(() => isDone(page, id)).toBe(true)

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => isDone(page, id)).toBe(false)
    await expect(row).toBeVisible()

    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(() => isDone(page, id)).toBe(true)
    await expect(row).toHaveCount(0)
  } finally {
    await page.request.post('/api/tasks/bulk/delete', { data: { ids: [id] } })
  }
})
