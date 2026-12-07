/**
 * The two "what a snooze from outside did" pushes, as SENT (CORE-10
 * characterization, written before the shared helpers): the deadline-cap
 * feedback (`sendDeadlineCapFeedback`, which had no test) and the sweep
 * feedback's sender (`sendSweepFeedback`; sweep-feedback.test.ts covers its
 * decision). Who gets one, what goes to each channel, and that a failed send
 * is logged and never thrown — so a route can call either without awaiting.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('@/core/notifications/web-push', () => ({
  sendPushNotification: vi.fn().mockResolvedValue(undefined),
  isWebPushConfigured: vi.fn().mockReturnValue(true),
  dismissTaskNotifications: vi.fn().mockResolvedValue(undefined),
  dismissAllWebPushNotifications: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/core/notifications/apns', async (orig) => ({
  ...(await orig<typeof import('@/core/notifications/apns')>()),
  isApnsConfigured: vi.fn().mockReturnValue(true),
  sendApnsDeadlineCapNotification: vi.fn().mockResolvedValue(undefined),
  sendApnsSweepResultNotification: vi.fn().mockResolvedValue(undefined),
}))

import { getDb } from '@/core/db'
import { log } from '@/lib/logger'
import { isWebPushConfigured, sendPushNotification } from '@/core/notifications/web-push'
import {
  isApnsConfigured,
  sendApnsDeadlineCapNotification,
  sendApnsSweepResultNotification,
} from '@/core/notifications/apns'
import { sendDeadlineCapFeedback } from '@/core/notifications/deadline-cap-feedback'
import { sendSweepFeedback, type SweepFeedback } from '@/core/notifications/sweep-feedback'
import { APP_URL } from '@/core/notifications/format'
import { setupTestDb, teardownTestDb, TEST_TIMEZONE, TEST_USER_ID } from '../helpers/setup'

// Thu 2026-01-15 10:00 Chicago; the deadline is that day at 18:00.
const NOW = new Date('2026-01-15T16:00:00Z')
const DEADLINE = '2026-01-16T00:00:00.000Z'

function setUser(fields: {
  notifications_enabled?: number
  sweep_feedback_notifications_enabled?: number
  is_demo?: number
}) {
  const f = {
    notifications_enabled: 1,
    sweep_feedback_notifications_enabled: 1,
    is_demo: 0,
    ...fields,
  }
  getDb()
    .prepare(
      `UPDATE users SET notifications_enabled = ?, sweep_feedback_notifications_enabled = ?, is_demo = ?
        WHERE id = ?`,
    )
    .run(f.notifications_enabled, f.sweep_feedback_notifications_enabled, f.is_demo, TEST_USER_ID)
}

const feedback: SweepFeedback = {
  title: 'Deferred 3 to 2:00 PM',
  body: '2 High left',
  priority: 3,
  totalOverdueCount: 2,
}

describe('feedback pushes as sent', () => {
  beforeEach(() => {
    vi.setSystemTime(NOW)
    setupTestDb()
    setUser({})
    vi.mocked(isWebPushConfigured).mockReturnValue(true)
    vi.mocked(isApnsConfigured).mockReturnValue(true)
    vi.mocked(sendPushNotification).mockReset().mockResolvedValue({ attempted: 1, delivered: 1 })
    vi.mocked(sendApnsDeadlineCapNotification).mockReset().mockResolvedValue(undefined)
    vi.mocked(sendApnsSweepResultNotification).mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    teardownTestDb()
  })

  describe('sendDeadlineCapFeedback', () => {
    const send = () => sendDeadlineCapFeedback(TEST_USER_ID, DEADLINE, TEST_TIMEZONE)
    const content = {
      title: 'Deferred to deadline 6:00 PM',
      body: 'A quick defer stops at the deadline',
    }

    test('both channels on: one silent Web Push and one APNs push, with the same words', async () => {
      await send()
      expect(vi.mocked(sendPushNotification).mock.calls).toEqual([
        [
          TEST_USER_ID,
          { ...content, data: { url: `${APP_URL}/` }, tag: 'deadline-cap', silent: true },
          { urgency: 'normal' },
        ],
      ])
      expect(vi.mocked(sendApnsDeadlineCapNotification).mock.calls).toEqual([
        [TEST_USER_ID, content],
      ])
    })

    test('only the channels that are configured', async () => {
      vi.mocked(isApnsConfigured).mockReturnValue(false)
      await send()
      expect(sendPushNotification).toHaveBeenCalledTimes(1)
      expect(sendApnsDeadlineCapNotification).not.toHaveBeenCalled()
      vi.mocked(isApnsConfigured).mockReturnValue(true)
      vi.mocked(sendPushNotification).mockClear()
      vi.mocked(isWebPushConfigured).mockReturnValue(false)
      await send()
      expect(sendPushNotification).not.toHaveBeenCalled()
      expect(sendApnsDeadlineCapNotification).toHaveBeenCalledTimes(1)
      vi.mocked(isApnsConfigured).mockReturnValue(false)
      vi.mocked(sendApnsDeadlineCapNotification).mockClear()
      await send()
      expect(sendApnsDeadlineCapNotification).not.toHaveBeenCalled()
    })

    test.each([
      ['notifications off', { notifications_enabled: 0 }],
      ['the snooze-results switch off', { sweep_feedback_notifications_enabled: 0 }],
      ['the demo user', { is_demo: 1 }],
    ])('nothing for %s', async (_name, fields) => {
      setUser(fields)
      await send()
      expect(sendPushNotification).not.toHaveBeenCalled()
      expect(sendApnsDeadlineCapNotification).not.toHaveBeenCalled()
    })

    test('a failed send is logged, never thrown; the other channel still goes', async () => {
      const error = vi.spyOn(log, 'error').mockImplementation(() => {})
      vi.mocked(sendPushNotification).mockRejectedValue(new Error('push service down'))
      await expect(send()).resolves.toBeUndefined()
      expect(sendApnsDeadlineCapNotification).toHaveBeenCalledTimes(1)
      expect(error).toHaveBeenCalledWith(
        'notifications',
        'Deadline cap feedback error:',
        new Error('push service down'),
      )
    })
  })

  describe('sendSweepFeedback', () => {
    test('both channels on: one silent Web Push and one APNs push', async () => {
      await sendSweepFeedback(TEST_USER_ID, feedback)
      expect(vi.mocked(sendPushNotification).mock.calls).toEqual([
        [
          TEST_USER_ID,
          {
            title: feedback.title,
            body: feedback.body,
            data: { url: `${APP_URL}/` },
            tag: 'sweep-result',
            silent: true,
          },
          { urgency: 'normal' },
        ],
      ])
      expect(vi.mocked(sendApnsSweepResultNotification).mock.calls).toEqual([
        [TEST_USER_ID, feedback],
      ])
    })

    test('a failed send is logged, never thrown', async () => {
      const error = vi.spyOn(log, 'error').mockImplementation(() => {})
      vi.mocked(sendApnsSweepResultNotification).mockRejectedValue(new Error('apns down'))
      await expect(sendSweepFeedback(TEST_USER_ID, feedback)).resolves.toBeUndefined()
      expect(sendPushNotification).toHaveBeenCalledTimes(1)
      expect(error).toHaveBeenCalledWith(
        'notifications',
        'Sweep feedback error:',
        new Error('apns down'),
      )
    })
  })
})
