/**
 * TRASH AND ARCHIVE (2026-12-07, the E2E audit's G-1 and G-2): the pages a
 * deleted or finished task goes to, which no spec walked through before.
 *
 * - Delete a task from the selection bar, find it in Trash, Restore it: it is
 *   back on the dashboard with its target (a soft delete all the way through).
 * - Empty Trash asks first; Cancel keeps everything; Delete All removes the
 *   rows for good (the API no longer knows them).
 * - A finished task is in the Archive, and the search narrows the list.
 *
 * EACH TEST HAS ITS OWN USER (`makeUser`), made straight in the E2E database
 * like the seeded queue user (globalSetup.ts). Empty Trash deletes EVERY row in
 * the user's trash, and the shared test user's trash holds what other specs
 * trashed; on a user of its own it can only ever reach this test's rows — and
 * the test still checks the list is exactly its own before it confirms. A user
 * with no periods is left alone by the periods' safety net (fixtures.ts).
 */
import path from 'path'
import bcrypt from 'bcrypt'
import Database from 'better-sqlite3'
import type { Page } from '@playwright/test'
import { test, expect, backdateCreated, cmdClickRow, uniqueTitle } from './fixtures'

const PASSWORD = 'trash-archive-pass'
const TZ = process.env.E2E_TZ || 'America/Chicago'

/** A new user with an Inbox; returns its login name. */
async function makeUser(): Promise<string> {
  const name = `ta${Date.now()}${Math.floor(Math.random() * 1e6)}`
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

async function signIn(page: Page, name: string) {
  await page.goto('/login')
  await page.getByLabel('Username').fill(name)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL('/')
}

async function create(page: Page, data: Record<string, unknown>): Promise<number> {
  const res = await page.request.post('/api/tasks', { data })
  expect(res.ok(), `create ${JSON.stringify(data)}`).toBeTruthy()
  const id = (await res.json()).data.id as number
  // Out of the dashboard's just-added preview and today's task segments.
  backdateCreated([id])
  return id
}

async function trashIds(page: Page): Promise<number[]> {
  const res = await page.request.get('/api/trash')
  expect(res.ok()).toBeTruthy()
  return ((await res.json()).data.tasks as { id: number }[]).map((t) => t.id)
}

/** Three days ahead, whole seconds: a target that is neither past nor today. */
function inThreeDays(): string {
  const at = new Date(Date.now() + 3 * 864e5)
  at.setUTCMilliseconds(0)
  return at.toISOString()
}

test('delete from the selection bar, find it in Trash, Restore it: back with its target', async ({
  page,
}) => {
  await signIn(page, await makeUser())
  // Newest: every open task in one list, so the row is on the page whatever it is.
  const pref = await page.request.patch('/api/user/preferences', {
    data: { default_grouping: 'new' },
  })
  expect(pref.ok()).toBeTruthy()
  const title = uniqueTitle('TA restore me')
  const id = await create(page, { title, target_at: inThreeDays() })
  const target = (await (await page.request.get(`/api/tasks/${id}`)).json()).data.target_at
  expect(target).toBeTruthy()

  await page.goto('/')
  const row = page.locator(`#task-row-${id}`)
  await expect(row).toBeVisible()
  await cmdClickRow(row)
  await page
    .locator('[data-selection-sheet]')
    .getByRole('button', { name: 'Delete 1 task' })
    .click()
  await expect(row).toHaveCount(0)
  // A soft delete: the row is in the trash, not gone.
  await expect.poll(() => trashIds(page)).toEqual([id])

  await page.goto('/trash')
  await expect(page.getByText(title, { exact: true })).toBeVisible()
  // Any POST on the task answers this, so a Restore wired to the wrong
  // endpoint fails here by name, not by a timeout.
  const restored = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' && new URL(r.url()).pathname.startsWith(`/api/tasks/${id}/`),
  )
  await page.getByRole('button', { name: `Restore ${title}` }).click()
  const answer = await restored
  expect(new URL(answer.url()).pathname).toBe(`/api/tasks/${id}/restore`)
  expect(answer.ok()).toBeTruthy()
  await expect(page.getByText(title, { exact: true })).toHaveCount(0)
  await expect(page.getByText('Trash is empty')).toBeVisible()

  // Back, open, with the target it had.
  expect(await trashIds(page)).toEqual([])
  const after = (await (await page.request.get(`/api/tasks/${id}`)).json()).data
  expect(after.deleted_at).toBeNull()
  expect(after.done).toBe(false)
  expect(after.target_at).toBe(target)
  await page.goto('/')
  await expect(page.locator(`#task-row-${id}`)).toBeVisible()
})

test('Empty Trash asks first; Delete All removes the rows for good', async ({ page }) => {
  await signIn(page, await makeUser())
  const titles = [uniqueTitle('TA empty one'), uniqueTitle('TA empty two')]
  const ids = [await create(page, { title: titles[0] }), await create(page, { title: titles[1] })]
  const del = await page.request.post('/api/tasks/bulk/delete', { data: { ids } })
  expect(del.ok()).toBeTruthy()
  // This user's trash is exactly this test's two rows — nothing else to lose.
  expect((await trashIds(page)).sort()).toEqual([...ids].sort())

  await page.goto('/trash')
  for (const t of titles) await expect(page.getByText(t, { exact: true })).toBeVisible()

  // Asks first, and Cancel keeps everything.
  await page.getByRole('button', { name: 'Empty Trash' }).click()
  await expect(page.getByText('Permanently delete all 2 items?')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('Permanently delete all 2 items?')).toHaveCount(0)
  for (const t of titles) await expect(page.getByText(t, { exact: true })).toBeVisible()
  expect((await trashIds(page)).sort()).toEqual([...ids].sort())

  // Confirmed: gone from the page and from the server.
  await page.getByRole('button', { name: 'Empty Trash' }).click()
  const emptied = page.waitForResponse(
    (r) => r.request().method() === 'DELETE' && new URL(r.url()).pathname === '/api/trash',
  )
  await page.getByRole('button', { name: 'Delete All' }).click()
  const res = await emptied
  expect(res.ok()).toBeTruthy()
  expect((await res.json()).data.deleted_count).toBe(2)
  await expect(page.getByText('Trash is empty')).toBeVisible()
  expect(await trashIds(page)).toEqual([])
  for (const id of ids) {
    expect((await page.request.get(`/api/tasks/${id}`)).status()).toBe(404)
  }
})

test('a finished task is in the Archive, and the search narrows the list', async ({ page }) => {
  await signIn(page, await makeUser())
  const plum = uniqueTitle('TA archive plum')
  const quince = uniqueTitle('TA archive quince')
  const open = uniqueTitle('TA archive still open')
  for (const t of [plum, quince]) {
    const id = await create(page, { title: t })
    const done = await page.request.post(`/api/tasks/${id}/done`)
    expect(done.ok()).toBeTruthy()
  }
  await create(page, { title: open })

  await page.goto('/archive')
  await expect(page.getByText(plum, { exact: true })).toBeVisible()
  await expect(page.getByText(quince, { exact: true })).toBeVisible()
  // An open task is not archived.
  await expect(page.getByText(open, { exact: true })).toHaveCount(0)

  // The search asks the server, and only the match stays.
  const searched = page.waitForResponse((r) => {
    const url = new URL(r.url())
    return url.pathname === '/api/tasks' && url.searchParams.get('search') === 'plum'
  })
  await page.getByLabel('Search archived tasks').fill('plum')
  expect((await searched).ok()).toBeTruthy()
  await expect(page.getByText(quince, { exact: true })).toHaveCount(0)
  await expect(page.getByText(plum, { exact: true })).toBeVisible()

  await page.getByLabel('Search archived tasks').fill('no such fruit')
  await expect(page.getByText('No matching archived tasks')).toBeVisible()
})
