/**
 * API response utilities for consistent error handling
 */

import { NextResponse } from 'next/server'
import { ZodError } from 'zod'
import { AppError } from '@/core/errors'
import { log } from '@/lib/logger'
import type { ErrorCode } from '@/types'
import { AI_SHELVED_MESSAGE } from '@/core/ai/shelved'

/**
 * Create a successful JSON response
 */
export function success<T>(data: T, status: number = 200): NextResponse {
  return NextResponse.json({ data }, { status })
}

/**
 * Create an error JSON response
 */
export function error(
  message: string,
  code: ErrorCode,
  status: number,
  details?: Record<string, unknown>,
): NextResponse {
  return NextResponse.json(
    {
      error: message,
      code,
      details,
    },
    { status },
  )
}

/**
 * 400 Bad Request - validation errors, invalid input
 */
export function badRequest(message: string, details?: Record<string, unknown>): NextResponse {
  return error(message, 'VALIDATION_ERROR', 400, details)
}

/**
 * The 400 for a JSON `null` body. `null` is valid JSON, so `request.json()` returns it
 * without throwing, and a hand-validated route that then reads a field from it
 * (`body.x`, `const { x } = body`) threw a TypeError: a 500. Such a route checks
 * `if (body === null) return nullBody()` before reading anything. Zod-validated routes
 * need nothing: their schema rejects null.
 */
export function nullBody(): NextResponse {
  return badRequest('Request body must be a JSON object')
}

/**
 * 401 Unauthorized - authentication required
 */
export function unauthorized(message: string = 'Authentication required'): NextResponse {
  return error(message, 'UNAUTHORIZED', 401)
}

/**
 * 403 Forbidden - authenticated but not allowed
 */
export function forbidden(message: string = 'Access denied'): NextResponse {
  return error(message, 'FORBIDDEN', 403)
}

/**
 * 404 Not Found
 */
export function notFound(message: string, details?: Record<string, unknown>): NextResponse {
  return error(message, 'NOT_FOUND', 404, details)
}

/**
 * 409 Conflict - e.g., stale review session
 */
export function conflict(message: string, details?: Record<string, unknown>): NextResponse {
  return error(message, 'CONFLICT', 409, details)
}

/**
 * 503 Service Unavailable - feature disabled or temporarily unavailable
 */
export function serviceUnavailable(message: string = 'Service unavailable'): NextResponse {
  return error(message, 'SERVICE_UNAVAILABLE', 503)
}

/**
 * 410 Gone - a shelved feature (2026-10-22: What's Next, Insights and Quick
 * Take, behind `OPENTASK_AI_UNSHELVE`; see src/core/ai/shelved.ts). The one
 * response every shelved endpoint gives, body exactly
 * `{ "error": "What's Next, Insights and Quick Take are shelved", "code": "FEATURE_SHELVED" }`.
 * 410, not 503: the feature is gone on purpose, not briefly unavailable, so a
 * client should stop asking rather than retry.
 */
export function featureShelved(): NextResponse {
  return error(AI_SHELVED_MESSAGE, 'FEATURE_SHELVED', 410)
}

/**
 * 500 Internal Server Error
 */
export function internalError(message: string = 'Internal server error'): NextResponse {
  return error(message, 'INTERNAL_ERROR', 500)
}

/**
 * Parse a numeric `[id]` route segment strictly: digits only, else null.
 *
 * `parseInt('12abc')` reads 12, so a typo'd URL would act on task 12. Every
 * `[id]` route calls this and answers null with `badRequest()` (400), the
 * same response for a malformed id on every route.
 */
export function parseRouteId(raw: string): number | null {
  return /^\d+$/.test(raw) ? parseInt(raw, 10) : null
}

/**
 * Handle Zod validation errors
 */
export function handleZodError(err: unknown): NextResponse {
  if (err && typeof err === 'object' && 'issues' in err) {
    const zodError = err as { issues: Array<{ path: (string | number)[]; message: string }> }
    const details: Record<string, string> = {}
    for (const issue of zodError.issues) {
      const path = issue.path.join('.')
      details[path] = issue.message
    }
    return badRequest('Validation failed', details)
  }
  return badRequest(String(err))
}

/**
 * Handle general errors from core operations.
 *
 * Typed errors (AppError subclasses) produce deterministic status codes.
 * Plain Error instances return 500 with a generic message to avoid leaking internals.
 */
export function handleError(err: unknown): NextResponse {
  if (err instanceof AppError) {
    return error(err.message, err.code, err.statusCode)
  }
  if (err instanceof SyntaxError) {
    return badRequest('Invalid JSON in request body')
  }
  if (err instanceof Error) {
    return internalError('Internal server error')
  }
  return internalError('Unknown error')
}

/**
 * THE ONE CATCH SHAPE FOR A ROUTE HANDLER (cleanup CORE-14, 2026-12-07):
 *
 *   } catch (err) {
 *     return routeError(err, 'POST /api/tasks/bulk/done', { zod: true })
 *   }
 *
 * - `zod: true`: a ZodError answers 400 through `handleZodError`. Opt-in, and only for
 *   a route that validates with Zod: in a route without that branch, a ZodError thrown
 *   from core answers 500, and adding the branch would change that response.
 * - Anything that is not an AppError is logged at error level (`<label> error:`). An
 *   AppError (AuthError, NotFoundError, ValidationError, ForbiddenError, …) is an expected
 *   4xx: `withLogging` already logs it as a warning, so it is not logged again.
 * - Then `handleError`, which maps an AuthError to the same `{ error, code: 'UNAUTHORIZED' }`
 *   401 that `unauthorized(err.message)` gives, so routes that used to branch on it answer
 *   byte-for-byte as before.
 */
export function routeError(
  err: unknown,
  label: string,
  options: { zod?: boolean } = {},
): NextResponse {
  if (options.zod && err instanceof ZodError) return handleZodError(err)
  if (!(err instanceof AppError)) log.error('api', `${label} error:`, err)
  return handleError(err)
}
