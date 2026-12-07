import { describe, test, expect, beforeAll } from 'vitest'
import { apiFetch, apiFetchB, apiAnon, resetTestData } from './helpers'

describe('Export API integration', () => {
  beforeAll(async () => {
    await resetTestData()
  })

  describe('authentication', () => {
    test('returns 401 without token', async () => {
      const res = await apiAnon('/api/export?format=json')
      expect(res.status).toBe(401)
    })

    test('returns 401 with invalid token', async () => {
      const res = await apiAnon('/api/export?format=json', {
        headers: { Authorization: 'Bearer invalid-token' },
      })
      expect(res.status).toBe(401)
    })
  })

  describe('JSON export', () => {
    test('returns all data with correct structure', async () => {
      const res = await apiFetch('/api/export?format=json')
      expect(res.status).toBe(200)

      const body = await res.json()
      expect(body.data).toHaveProperty('tasks')
      expect(body.data).toHaveProperty('projects')
      expect(body.data).toHaveProperty('completions')
      expect(body.data).toHaveProperty('exported_at')
      expect(Array.isArray(body.data.tasks)).toBe(true)
      expect(Array.isArray(body.data.projects)).toBe(true)
      expect(Array.isArray(body.data.completions)).toBe(true)
    })

    test('defaults to JSON when format is omitted', async () => {
      const res = await apiFetch('/api/export')
      expect(res.status).toBe(200)

      const body = await res.json()
      expect(body.data).toHaveProperty('tasks')
      expect(body.data).toHaveProperty('exported_at')
    })

    test('user isolation — each export holds exactly its own user’s tasks', async () => {
      const resA = await apiFetch('/api/export?format=json')
      const idsA = (await resA.json()).data.tasks.map((t: { id: number }) => t.id)

      const resB = await apiFetchB('/api/export?format=json')
      const idsB = (await resB.json()).data.tasks.map((t: { id: number }) => t.id)

      // The seed (scripts/seed-test.ts): A owns tasks 1, 2 and 4–8; B owns 3.
      expect([...idsA].sort((a: number, b: number) => a - b)).toEqual([1, 2, 4, 5, 6, 7, 8])
      expect(idsB).toEqual([3])
    })
  })

  describe('CSV export', () => {
    test('returns correct content-type and content-disposition for tasks', async () => {
      const res = await apiFetch('/api/export?format=csv&type=tasks')
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('text/csv')
      expect(res.headers.get('content-disposition')).toMatch(
        /^attachment; filename="opentask-tasks-\d{4}-\d{2}-\d{2}\.csv"$/,
      )
    })

    test('returns correct content-type and content-disposition for projects', async () => {
      const res = await apiFetch('/api/export?format=csv&type=projects')
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('text/csv')
      expect(res.headers.get('content-disposition')).toMatch(
        /^attachment; filename="opentask-projects-\d{4}-\d{2}-\d{2}\.csv"$/,
      )
    })

    test('CSV without type returns 400', async () => {
      const res = await apiFetch('/api/export?format=csv')
      expect(res.status).toBe(400)
    })

    test('CSV with invalid type returns 400', async () => {
      const res = await apiFetch('/api/export?format=csv&type=invalid')
      expect(res.status).toBe(400)
    })

    test('tasks CSV contains header and data rows', async () => {
      const res = await apiFetch('/api/export?format=csv&type=tasks')
      const text = await res.text()
      const lines = text.split('\n')

      // At least header + one data row (seeded tasks exist)
      expect(lines.length).toBeGreaterThanOrEqual(2)
      expect(lines[0]).toContain('"id"')
      expect(lines[0]).toContain('"title"')
    })
  })

  describe('validation', () => {
    test('invalid format returns 400', async () => {
      const res = await apiFetch('/api/export?format=xml')
      expect(res.status).toBe(400)
    })
  })
})
