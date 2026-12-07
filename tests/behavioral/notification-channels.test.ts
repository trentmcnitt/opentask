/**
 * The channel helpers every push goes through (`src/core/notifications/channels.ts`).
 *
 * `sendOnChannels`: Web Push is started first, then APNs, each only when its
 * channel is on, and the settled results come back in that order (the tick
 * merges them into a `DeliveryResult`). `configuredChannels` reports both
 * flags; `sendableChannels` is null when neither is on.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'

const flags = vi.hoisted(() => ({ apns: true, webPush: true }))

vi.mock('@/core/notifications/apns', async (orig) => ({
  ...(await orig<typeof import('@/core/notifications/apns')>()),
  isApnsConfigured: vi.fn(() => flags.apns),
}))
vi.mock('@/core/notifications/web-push', async (orig) => ({
  ...(await orig<typeof import('@/core/notifications/web-push')>()),
  isWebPushConfigured: vi.fn(() => flags.webPush),
}))

import { configuredChannels, sendableChannels, sendOnChannels } from '@/core/notifications/channels'

function recorder() {
  const started: string[] = []
  return {
    started,
    send: {
      webPush: async () => {
        started.push('webPush')
        return 'web'
      },
      apns: async () => {
        started.push('apns')
        return 'apns'
      },
    },
  }
}

describe('sendOnChannels', () => {
  test('Web Push first, then APNs; results in that order', async () => {
    const { started, send } = recorder()
    const settled = await sendOnChannels({ webPush: true, apns: true }, send, 'test:')
    expect(started).toEqual(['webPush', 'apns'])
    expect(settled.map((r) => (r.status === 'fulfilled' ? r.value : null))).toEqual(['web', 'apns'])
  })

  test('a channel that is off is never started', async () => {
    const a = recorder()
    await sendOnChannels({ webPush: false, apns: true }, a.send, 'test:')
    expect(a.started).toEqual(['apns'])
    const b = recorder()
    await sendOnChannels({ webPush: true, apns: false }, b.send, 'test:')
    expect(b.started).toEqual(['webPush'])
  })
})

describe('configuredChannels / sendableChannels', () => {
  beforeEach(() => {
    flags.apns = true
    flags.webPush = true
  })

  test('both flags as configured; sendable only when one is on', () => {
    flags.webPush = false
    expect(configuredChannels()).toEqual({ webPush: false, apns: true })
    expect(sendableChannels()).toEqual({ webPush: false, apns: true })
    flags.apns = false
    expect(configuredChannels()).toEqual({ webPush: false, apns: false })
    expect(sendableChannels()).toBeNull()
  })
})
