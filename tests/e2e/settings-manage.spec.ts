/**
 * SETTINGS: THE MANAGEMENT FLOWS (2026-12-07, the E2E audit's G-3), which no
 * spec walked through before — projects, labels, API tokens and Sign Out. Each
 * asserts what the SERVER holds after the UI action, not only what the page
 * shows.
 *
 * - Projects: add two, reorder them by keyboard (the drag handle's own
 *   keyboard sensor), delete one holding a task — confirmed, and its task
 *   moves to Inbox. (Settings has no rename: a project's name is set when it
 *   is made. Its description has its own spec, settings-task-model.)
 * - Labels: add one with a color, recolor it, remove it.
 * - API tokens: create one — shown once, and a Bearer call with it works —
 *   then revoke it, confirmed, and the same call answers 401.
 * - Sign Out lands on /login, and a protected page then sends you back there.
 *
 * EACH TEST HAS ITS OWN USER (`makeUser`), made straight in the E2E database
 * like the seeded queue user (globalSetup.ts): the projects and labels it
 * makes never show on another spec's pages, its token revoke can never reach
 * the seeded E2E token other specs use, and its Sign Out ends only its own
 * session. A user with no periods is left alone by the periods' safety net.
 */
import path from 'path'
import bcrypt from 'bcrypt'
import Database from 'better-sqlite3'
import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures'

const PASSWORD = 'settings-manage-pass'
const TZ = process.env.E2E_TZ || 'America/Chicago'

/** A new user with an Inbox; returns its login name. */
async function makeUser(): Promise<string> {
  const name = `sm${Date.now()}${Math.floor(Math.random() * 1e6)}`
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

function section(page: Page, title: string): Locator {
  return page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) })
}

type ProjectRow = { id: number; name: string; color: string | null }
async function projects(page: Page): Promise<ProjectRow[]> {
  const res = await page.request.get('/api/projects')
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.projects as ProjectRow[]
}

async function labelConfig(page: Page): Promise<{ name: string; color: string }[]> {
  const res = await page.request.get('/api/user/preferences')
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.label_config
}

test('projects: add two, reorder by keyboard, delete one and its task moves to Inbox', async ({
  page,
}) => {
  await signIn(page, await makeUser())
  await page.goto('/settings')
  const box = section(page, 'Projects')

  for (const [name, color] of [
    ['Alder', 'Green'],
    ['Birch', 'Purple'],
  ]) {
    await box.getByPlaceholder('New project').fill(name)
    await box.getByRole('button', { name: `${color} color` }).click()
    const made = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/projects',
    )
    await box.getByRole('button', { name: 'Add', exact: true }).click()
    expect((await made).ok()).toBeTruthy()
    await expect(box.getByText(name, { exact: true })).toBeVisible()
  }
  let list = await projects(page)
  expect(list.map((p) => p.name)).toEqual(['Inbox', 'Alder', 'Birch'])
  expect(list.find((p) => p.name === 'Alder')?.color).toBe('green')
  expect(list.find((p) => p.name === 'Birch')?.color).toBe('purple')
  const alder = list.find((p) => p.name === 'Alder')!
  const inbox = list.find((p) => p.name === 'Inbox')!

  // Birch above Alder, by keyboard (dnd-kit's keyboard sensor): Space picks
  // it up, ArrowUp moves it over Alder, Space drops it. Each step waits for
  // the state it makes — the handle pressed, the live region's "moved over"
  // — before the next key, as a keyboard user hears them.
  const birch = list.find((p) => p.name === 'Birch')!
  const handle = box
    .locator(`[data-project-row="${birch.id}"]`)
    .getByRole('button', { name: 'Drag to reorder' })
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/projects/reorder',
  )
  await handle.focus()
  await page.keyboard.press('Space')
  await expect(handle).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('[id^="DndLiveRegion"]')).toContainText(
    `moved over droppable area ${alder.id}`,
  )
  await page.keyboard.press('Space')
  expect((await saved).ok()).toBeTruthy()
  list = await projects(page)
  expect(list.map((p) => p.name)).toEqual(['Inbox', 'Birch', 'Alder'])

  // Alder holds a task; deleting it asks, and the task goes to Inbox.
  const task = await page.request.post('/api/tasks', {
    data: { title: 'Sharpen the saw', project_id: alder.id },
  })
  expect(task.ok()).toBeTruthy()
  const taskId = (await task.json()).data.id as number
  await page.reload()
  await box.getByRole('button', { name: 'Delete Alder' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('1 active task will be moved to Inbox.')
  const deleted = page.waitForResponse(
    (r) =>
      r.request().method() === 'DELETE' &&
      new URL(r.url()).pathname === `/api/projects/${alder.id}`,
  )
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  expect((await deleted).ok()).toBeTruthy()
  await expect(box.getByText('Alder', { exact: true })).toHaveCount(0)
  expect((await projects(page)).map((p) => p.name)).toEqual(['Inbox', 'Birch'])
  const moved = (await (await page.request.get(`/api/tasks/${taskId}`)).json()).data
  expect(moved.project_id).toBe(inbox.id)
})

test('labels: add one with a color, recolor it, remove it', async ({ page }) => {
  await signIn(page, await makeUser())
  await page.goto('/settings')
  const box = section(page, 'Labels')
  const name = 'errand-run'

  const saved = () =>
    page.waitForResponse(
      (r) =>
        r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/user/preferences',
    )
  await box.getByPlaceholder('New label').fill(name)
  await box.getByRole('button', { name: 'Green color' }).click()
  let save = saved()
  await box.getByRole('button', { name: 'Add', exact: true }).click()
  expect((await save).ok()).toBeTruthy()
  expect(await labelConfig(page)).toContainEqual({ name, color: 'green' })

  save = saved()
  await box.getByRole('button', { name: `Set ${name} to Red` }).click()
  expect((await save).ok()).toBeTruthy()
  expect(await labelConfig(page)).toContainEqual({ name, color: 'red' })

  save = saved()
  await box.getByRole('button', { name: `Remove ${name}` }).click()
  expect((await save).ok()).toBeTruthy()
  await expect(box.getByRole('button', { name: `Remove ${name}` })).toHaveCount(0)
  expect((await labelConfig(page)).map((l) => l.name)).not.toContain(name)
})

test('API tokens: create one (shown once, it works), revoke it (confirmed, it stops)', async ({
  page,
  playwright,
}) => {
  await signIn(page, await makeUser())
  await page.goto('/settings')
  const tokenName = 'Garden sensor'

  await page.getByPlaceholder('Token name').fill(tokenName)
  const made = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/tokens',
  )
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  expect((await made).ok()).toBeTruthy()
  const shown = page.getByText("Copy this token now. You won't be able to see it again.")
  await expect(shown).toBeVisible()
  const raw = (await shown.locator('..').locator('code').textContent())?.trim() ?? ''
  expect(raw.length).toBeGreaterThan(20)

  // A Bearer call with it works — in a context with no session cookie.
  const bearer = await playwright.request.newContext({
    baseURL: new URL(page.url()).origin,
    extraHTTPHeaders: { Authorization: `Bearer ${raw}` },
  })
  try {
    expect((await bearer.get('/api/tasks')).status()).toBe(200)

    // Shown once: Done hides it, and a reload never shows it again.
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(shown).toHaveCount(0)
    await page.reload()
    await expect(page.getByText(tokenName, { exact: true })).toBeVisible()
    await expect(page.getByText(raw)).toHaveCount(0)

    // Revoke asks first.
    await page.getByRole('button', { name: `Revoke ${tokenName}` }).click()
    const revoked = page.waitForResponse(
      (r) => r.request().method() === 'DELETE' && /\/api\/tokens\/\d+$/.test(r.url()),
    )
    await page.getByRole('button', { name: 'Revoke', exact: true }).click()
    expect((await revoked).ok()).toBeTruthy()
    await expect(page.getByText(tokenName, { exact: true })).toHaveCount(0)
    expect((await bearer.get('/api/tasks')).status()).toBe(401)
  } finally {
    await bearer.dispose()
  }
})

test('Sign Out lands on /login, and a protected page sends you back there', async ({ page }) => {
  await signIn(page, await makeUser())
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Sign Out' }).click()
  await page.waitForURL('**/login')
  // The session is gone on the server too.
  expect((await page.request.get('/api/user/preferences')).status()).toBe(401)
  await page.goto('/settings')
  await page.waitForURL('**/login**')
})
