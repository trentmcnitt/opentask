/**
 * Projects API routes
 *
 * GET /api/projects - List user's projects + shared projects
 * POST /api/projects - Create a project
 */

import { NextRequest } from 'next/server'
import { getAuthUser } from '@/core/auth'
import { success, unauthorized, routeError } from '@/lib/api-response'
import { validateProjectCreate } from '@/core/validation'
import { createProject, getProjects } from '@/core/projects'
import { withLogging } from '@/lib/with-logging'

export const GET = withLogging(async function GET(request: NextRequest) {
  try {
    const user = await getAuthUser(request)
    if (!user) {
      return unauthorized()
    }

    const projects = getProjects(user.id)

    return success({
      projects,
      count: projects.length,
    })
  } catch (err) {
    return routeError(err, 'GET /api/projects')
  }
})

export const POST = withLogging(async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser(request)
    if (!user) {
      return unauthorized()
    }

    const input = validateProjectCreate(await request.json())
    return success(createProject(user.id, input), 201)
  } catch (err) {
    return routeError(err, 'POST /api/projects', { zod: true })
  }
})
