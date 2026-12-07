import { describe, test, expect, beforeAll } from 'vitest'
import { parse } from 'yaml'
import { apiAnon, resetTestData } from './helpers'

describe('OpenAPI spec', () => {
  beforeAll(async () => {
    await resetTestData()
  })

  test('returns 200 with YAML content', async () => {
    const res = await apiAnon('/api/openapi')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/yaml')

    const text = await res.text()
    expect(text).toContain('openapi: 3.1.0')
    expect(text).toContain('OpenTask API')
  })

  test('contains expected paths', async () => {
    const res = await apiAnon('/api/openapi')
    const text = await res.text()

    expect(text).toContain('/api/tasks:')
    expect(text).toContain('/api/projects:')
    expect(text).toContain('/api/export:')
    expect(text).toContain('/api/webhooks:')
    expect(text).toContain('/api/tokens:')
    expect(text).toContain('/api/health:')
    expect(text).toContain('/api/undo:')
    expect(text).toContain('/api/redo:')
  })

  test('YAML parses without errors', async () => {
    const res = await apiAnon('/api/openapi')
    const text = await res.text()
    // A real parse: a syntax error anywhere in the spec throws here.
    const spec = parse(text) as {
      openapi: string
      info: { title: string }
      paths: Record<string, unknown>
      components: Record<string, unknown>
    }
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.info.title).toContain('OpenTask API')
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/api/tasks', '/api/projects', '/api/undo', '/api/redo']),
    )
    expect(Object.keys(spec.components)).toContain('schemas')
  })

  test('does not require auth', async () => {
    const res = await apiAnon('/api/openapi')
    expect(res.status).toBe(200)
  })
})

describe('Health endpoint', () => {
  test('GET /api/health returns 200 with status ok (no auth required)', async () => {
    const res = await apiAnon('/api/health')
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.status).toBe('ok')
  })
})
