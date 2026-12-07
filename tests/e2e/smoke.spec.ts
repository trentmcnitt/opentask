import { test, expect } from '@playwright/test'

/**
 * Smoke tests for OpenTask
 *
 * These tests verify basic functionality is working.
 */

test.describe('OpenTask Smoke Tests', () => {
  test('home page loads', async ({ page }) => {
    await page.goto('/')

    // Verify page loads without errors
    await expect(page).toHaveTitle(/OpenTask/i)
  })

  test('API health check: the task list refuses a request with no credentials', async ({
    request,
  }) => {
    // This request context carries no session and no token: the API is up and
    // says 401. A 200 here would be an auth bypass, not a healthy API.
    const response = await request.get('/api/tasks')
    expect(response.status()).toBe(401)
  })
})
