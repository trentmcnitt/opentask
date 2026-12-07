import { describe, test, expect } from 'vitest'
import { safeCallbackUrl, loginUrlFor } from '@/lib/login-redirect'

describe('safeCallbackUrl', () => {
  test('accepts relative paths', () => {
    expect(safeCallbackUrl('/tasks/123')).toBe('/tasks/123')
    expect(safeCallbackUrl('/?task=123')).toBe('/?task=123')
    expect(safeCallbackUrl('/history?tab=undo')).toBe('/history?tab=undo')
  })

  test('rejects protocol-relative and absolute URLs (open redirect)', () => {
    expect(safeCallbackUrl('//evil.example.com')).toBe('/')
    expect(safeCallbackUrl('/\\evil.example.com')).toBe('/')
    expect(safeCallbackUrl('https://evil.example.com')).toBe('/')
    expect(safeCallbackUrl('javascript:alert(1)')).toBe('/')
  })

  // Browsers strip ASCII tab and newline from a URL before parsing it (WHATWG URL), so
  // '/\t/evil.example.com' becomes '//evil.example.com': protocol-relative, another origin.
  // The login page reads callbackUrl with searchParams.get(), which decodes %09 to a real tab.
  test('rejects paths that a browser turns protocol-relative (tab, newline, CR)', () => {
    expect(safeCallbackUrl('/\t/evil.example.com')).toBe('/')
    expect(safeCallbackUrl('/\n/evil.example.com')).toBe('/')
    expect(safeCallbackUrl('/\r/evil.example.com')).toBe('/')
    expect(safeCallbackUrl('/\t\\evil.example.com')).toBe('/')
    expect(safeCallbackUrl('/\r\n\t/evil.example.com/x?y=1')).toBe('/')
  })

  test('keeps a percent-encoded tab, which stays a same-origin path', () => {
    // '%09' is never stripped by the URL parser: it is a path segment on this origin.
    expect(safeCallbackUrl('/%09/evil.example.com')).toBe('/%09/evil.example.com')
  })

  test('returns accepted paths unchanged, query and hash included', () => {
    expect(safeCallbackUrl('/')).toBe('/')
    expect(safeCallbackUrl('/tasks/123?from=widget#notes')).toBe('/tasks/123?from=widget#notes')
    expect(safeCallbackUrl('/reminders')).toBe('/reminders')
    expect(safeCallbackUrl('/a/../tasks/5')).toBe('/a/../tasks/5')
  })

  test('falls back to / for missing or non-string input', () => {
    expect(safeCallbackUrl(null)).toBe('/')
    expect(safeCallbackUrl(undefined)).toBe('/')
    expect(safeCallbackUrl('')).toBe('/')
  })
})

describe('loginUrlFor', () => {
  test('encodes the destination as a callbackUrl query param', () => {
    expect(loginUrlFor('/tasks/123')).toBe('/login?callbackUrl=%2Ftasks%2F123')
    expect(loginUrlFor('/?task=123')).toBe('/login?callbackUrl=%2F%3Ftask%3D123')
  })

  test('omits the param for the default destination', () => {
    expect(loginUrlFor('/')).toBe('/login')
  })

  test('drops unsafe destinations instead of forwarding them', () => {
    expect(loginUrlFor('//evil.example.com')).toBe('/login')
    expect(loginUrlFor('https://evil.example.com/x')).toBe('/login')
    expect(loginUrlFor('/\t/evil.example.com')).toBe('/login')
    expect(loginUrlFor('/\n/evil.example.com')).toBe('/login')
  })
})
