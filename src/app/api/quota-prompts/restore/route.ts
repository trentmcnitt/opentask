/**
 * Quota reminders — put back (2026-09-25)
 *
 * POST /api/quota-prompts/restore — the filled dashed circle on a handled
 * prompt in a "considered" list (the web's "Show N considered", the
 * Reminders widget's DONE section). The prompt waits for today again; if it
 * was "did it", exactly the progress that did-it added is taken back. Body:
 * { keys: [prompt_key, ...] }. One transaction, one undo entry; a key that is
 * already waiting changes nothing. Keys from another day, or for a quota that
 * is not the caller's own, refuse the whole request (400). Never /undone —
 * a quota refuses it. See src/core/tasks/quota-prompt-actions.ts.
 */

import { NextRequest } from 'next/server'
import { requireAuth } from '@/core/auth'
import { success, routeError } from '@/lib/api-response'
import { restorePrompts } from '@/core/tasks/quota-prompt-actions'
import { validatePromptKeys } from '@/core/validation'
import { formatTaskResponse } from '@/lib/format-task'
import { withLogging } from '@/lib/with-logging'
import { requestUndoId } from '@/core/request-context'

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    const { keys, source } = validatePromptKeys(await request.json())
    const result = restorePrompts({ userId: user.id, userTimezone: user.timezone, keys, source })
    return success({
      restored: result.restored,
      tasks: result.tasks.map((t) => formatTaskResponse(t, user.timezone)),
      undo_id: requestUndoId(),
    })
  } catch (err) {
    return routeError(err, 'POST /api/quota-prompts/restore', { zod: true })
  }
})
