/**
 * routeError() — the one catch shape for a route handler (cleanup CORE-14,
 * `src/lib/api-response.ts`). No DB, no HTTP: the helper alone.
 *
 * Pins what the integration test (`tests/integration/route-error-shape.test.ts`)
 * can't see from outside:
 *  - the Zod branch is opt-in: with no flag a ZodError is a 500 and is logged,
 *    as it was in a route that had no ZodError branch; `{ zod: true }` is the 400;
 *  - only a non-AppError is logged at error level (an AppError is an expected
 *    4xx, which `withLogging` already logs as a warning);
 *  - an AuthError answers exactly what the old `unauthorized(err.message)` did.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { z, ZodError } from 'zod'
import type { NextResponse } from 'next/server'
import { handleZodError, routeError, unauthorized } from '@/lib/api-response'
import { log } from '@/lib/logger'
import { AuthError, ForbiddenError, NotFoundError, ValidationError } from '@/core/errors'

const LABEL = 'POST /api/example'

function zodError(): ZodError {
  const parsed = z.object({ ids: z.array(z.number()) }).safeParse({})
  if (parsed.success) throw new Error('expected a ZodError')
  return parsed.error
}

/** Status, body text and content type: what a client receives. */
async function bytes(res: NextResponse): Promise<[number, string, string | null]> {
  return [res.status, await res.text(), res.headers.get('content-type')]
}

let errorLog: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  errorLog = vi.spyOn(log, 'error').mockImplementation(() => {})
})

afterEach(() => {
  errorLog.mockRestore()
})

describe('routeError: the Zod branch is opt-in', () => {
  test('RTE-01: no flag — a ZodError is a 500, and is logged', async () => {
    const err = zodError()
    expect(await bytes(routeError(err, LABEL))).toEqual([
      500,
      '{"error":"Internal server error","code":"INTERNAL_ERROR"}',
      'application/json',
    ])
    expect(errorLog).toHaveBeenCalledTimes(1)
    expect(errorLog).toHaveBeenCalledWith('api', `${LABEL} error:`, err)
  })

  test('RTE-02: { zod: true } — the same ZodError is the 400 handleZodError gives, not logged', async () => {
    const err = zodError()
    const res = await bytes(routeError(err, LABEL, { zod: true }))
    expect(res[0]).toBe(400)
    expect(res).toEqual(await bytes(handleZodError(err)))
    expect(JSON.parse(res[1])).toEqual({
      error: 'Validation failed',
      code: 'VALIDATION_ERROR',
      details: { ids: 'Invalid input: expected array, received undefined' },
    })
    expect(errorLog).not.toHaveBeenCalled()
  })

  test('RTE-03: { zod: true } changes nothing for an error that is not a ZodError', async () => {
    const plain = new Error('boom')
    expect(await bytes(routeError(plain, LABEL, { zod: true }))).toEqual(
      await bytes(routeError(plain, LABEL)),
    )
    expect(errorLog).toHaveBeenCalledTimes(2)
  })
})

describe('routeError: only a non-AppError is logged', () => {
  test.each([
    ['NotFoundError', new NotFoundError('Synthetic thing not found'), 404, 'NOT_FOUND'],
    ['ValidationError', new ValidationError('Synthetic field is wrong'), 400, 'VALIDATION_ERROR'],
    ['ForbiddenError', new ForbiddenError('Synthetic access denied'), 403, 'FORBIDDEN'],
    ['AuthError', new AuthError('Synthetic token rejected'), 401, 'UNAUTHORIZED'],
  ])('RTE-10: %s answers its own status and is not logged', async (_name, err, status, code) => {
    for (const options of [{}, { zod: true }]) {
      expect(await bytes(routeError(err, LABEL, options))).toEqual([
        status,
        JSON.stringify({ error: err.message, code }),
        'application/json',
      ])
    }
    expect(errorLog).not.toHaveBeenCalled()
  })

  test('RTE-11: a plain Error is a 500 with no detail, logged with the label', async () => {
    const err = new Error('synthetic internal detail')
    expect(await bytes(routeError(err, LABEL))).toEqual([
      500,
      '{"error":"Internal server error","code":"INTERNAL_ERROR"}',
      'application/json',
    ])
    expect(errorLog).toHaveBeenCalledExactlyOnceWith('api', `${LABEL} error:`, err)
  })

  test('RTE-12: a bad JSON body (SyntaxError) is a 400, and is logged', async () => {
    const err = new SyntaxError('Unexpected token')
    expect(await bytes(routeError(err, LABEL))).toEqual([
      400,
      '{"error":"Invalid JSON in request body","code":"VALIDATION_ERROR"}',
      'application/json',
    ])
    expect(errorLog).toHaveBeenCalledExactlyOnceWith('api', `${LABEL} error:`, err)
  })

  test('RTE-13: a thrown non-Error is a 500 "Unknown error", logged', async () => {
    expect((await bytes(routeError('synthetic string', LABEL)))[1]).toBe(
      '{"error":"Unknown error","code":"INTERNAL_ERROR"}',
    )
    expect(errorLog).toHaveBeenCalledExactlyOnceWith('api', `${LABEL} error:`, 'synthetic string')
  })
})

describe('routeError: 401 parity with the old AuthError branch', () => {
  test.each([['Synthetic token rejected'], [undefined]])(
    'RTE-20: AuthError(%s) answers exactly what unauthorized(err.message) did',
    async (message) => {
      const err = new AuthError(message)
      expect(await bytes(routeError(err, LABEL))).toEqual(await bytes(unauthorized(err.message)))
      expect(errorLog).not.toHaveBeenCalled()
    },
  )
})
