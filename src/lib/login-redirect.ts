/**
 * Login redirect helpers — preserve the user's destination across a login bounce.
 *
 * Auth guards (server and client) send unauthenticated users to `/login`. Without a
 * callbackUrl the destination is lost, which matters most in the iOS app: a widget tap
 * opens `/?task=123` and a notification opens `/tasks/123`, and an expired session would
 * otherwise dump the user on a bare dashboard. Guards call `loginUrlFor()` (server) or
 * `loginUrlFromLocation()` (client); the login page reads the value back through
 * `safeCallbackUrl()`, which is the open-redirect guard.
 */

/**
 * A fixed origin to resolve a callbackUrl against. Any origin works: the check below only
 * asks whether the value stays on whatever origin it is resolved from, and it runs on the
 * server (`loginUrlFor`) as well as in the browser, so it can't read `window.location`.
 */
const CHECK_ORIGIN = 'https://opentask.invalid'

/**
 * Validate a callbackUrl coming from untrusted input (the query string).
 *
 * Only same-origin relative paths are allowed: the value must start with `/` and must
 * resolve, by the browser's own URL algorithm, to this origin. Prefix checks alone are not
 * enough: browsers strip ASCII tab, newline and carriage return from a URL before parsing
 * it, so `/<tab>/evil.example.com` (`callbackUrl=%2F%09%2F…`, which `searchParams.get()`
 * decodes to a real tab) becomes the protocol-relative `//evil.example.com` and sends a
 * freshly-authenticated user to another origin. `//…` and `/\…` are refused the same way.
 * Parsing with `new URL()` (WHATWG, the algorithm `router.push` uses) catches the spellings
 * that change the origin.
 *
 * A second check covers the ones that don't: dot segments and backslashes can resolve to a
 * same-origin URL whose PATH starts with `//` (`/..//evil.example.com`, `/.\/…`,
 * `/%2e%2e//…`). Today Next collapses those slashes, but the path itself is protocol-
 * relative, and anything that re-reads it as a URL (a redirect header, `location.assign`)
 * would leave the site, so it is refused too. A value the parser rejects (`/<tab>/`, which
 * strips to a host-less `//`) is refused. An accepted value is returned exactly as given;
 * anything else → `/`.
 */
export function safeCallbackUrl(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) return '/'
  if (!raw.startsWith('/')) return '/'
  let resolved: URL
  try {
    resolved = new URL(raw, CHECK_ORIGIN)
  } catch {
    return '/'
  }
  if (resolved.origin !== CHECK_ORIGIN) return '/'
  if (resolved.pathname.startsWith('//')) return '/'
  return raw
}

/**
 * Build the login URL for a relative in-app destination (path + optional query string).
 *
 * `/` is the login page's own default destination, so it is left off to keep the URL clean.
 */
export function loginUrlFor(destination: string): string {
  const safe = safeCallbackUrl(destination)
  if (safe === '/') return '/login'
  return `/login?callbackUrl=${encodeURIComponent(safe)}`
}

/**
 * Build the login URL for the page the browser is currently on (client components only).
 */
export function loginUrlFromLocation(): string {
  if (typeof window === 'undefined') return '/login'
  return loginUrlFor(window.location.pathname + window.location.search)
}
