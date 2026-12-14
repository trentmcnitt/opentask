/**
 * RR-LAST-GATE (RULE NAMED-PUSH-LAST, review of #601): the last-period twins
 * (`REMINDER_NAG_LAST`, `QUOTA_NAG_LAST`) go only to a device whose build
 * registered them — `apns_devices.supports_last_category`, set from the
 * register request's `capabilities`. Every other device gets the plain
 * `REMINDER_NAG` / `QUOTA_NAG`: an older build has no twin registered and
 * would show the banner with no buttons at all.
 *
 * The APNs client is faked to record each notification's device and
 * category; the senders and `sendToAllDevices` are the real ones.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'

const sent: { token: string; category: string | undefined }[] = []

vi.mock('fs', async (orig) => ({
  ...(await orig<typeof import('fs')>()),
  readFileSync: vi.fn(() => 'fake-key'),
}))

vi.mock('apns2', async (orig) => {
  const real = await orig<typeof import('apns2')>()
  class FakeClient {
    async send(n: { deviceToken: string; buildApnsOptions: () => unknown }) {
      const options = JSON.parse(JSON.stringify(n.buildApnsOptions())) as {
        aps: { category?: string }
      }
      sent.push({ token: n.deviceToken, category: options.aps.category })
    }
  }
  return { ...real, ApnsClient: FakeClient }
})

process.env.APNS_KEY_ID = 'K'
process.env.APNS_TEAM_ID = 'T'
process.env.APNS_KEY_PATH = '/fake.p8'
process.env.APNS_BUNDLE_ID = 'io.mcnitt.opentask'

const { getDb, resetDb } = await import('@/core/db')
const { sendApnsReminderNag, sendApnsPromptNag } = await import('@/core/notifications/apns')
const { setupTestDb, TEST_USER_ID } = await import('../helpers/setup')

function addDevice(token: string, supportsLastCategory: 0 | 1) {
  getDb()
    .prepare(
      `INSERT INTO apns_devices (user_id, device_token, bundle_id, environment, supports_last_category)
       VALUES (?, ?, 'io.mcnitt.opentask', 'production', ?)`,
    )
    .run(TEST_USER_ID, token, supportsLastCategory)
}

const byToken = () => Object.fromEntries(sent.map((s) => [s.token, s.category]))

const reminder = {
  taskId: 41,
  title: 'Synthetic reminder',
  body: 'Evening · High reminder',
  reminderDay: '2026-01-15',
  sound: true,
}
const prompt = {
  taskId: 42,
  promptKey: 'q:42:0:2026-01-15',
  title: 'Synthetic quota',
  body: 'Evening · 0/3 this week',
  sound: true,
}

describe('RR-LAST-GATE the twin goes only to a device that registered it (RULE NAMED-PUSH-LAST)', () => {
  beforeEach(() => {
    setupTestDb()
    sent.length = 0
    addDevice('new-build', 1)
    addDevice('old-build', 0)
  })
  afterEach(() => resetDb())

  test('a reminder in the last period: the new build gets REMINDER_NAG_LAST, the old one REMINDER_NAG', async () => {
    await sendApnsReminderNag(TEST_USER_ID, { ...reminder, lastPeriod: true })
    expect(byToken()).toEqual({ 'new-build': 'REMINDER_NAG_LAST', 'old-build': 'REMINDER_NAG' })
  })

  test('a prompt in the last period: the new build gets QUOTA_NAG_LAST, the old one QUOTA_NAG', async () => {
    await sendApnsPromptNag(TEST_USER_ID, { ...prompt, lastPeriod: true })
    expect(byToken()).toEqual({ 'new-build': 'QUOTA_NAG_LAST', 'old-build': 'QUOTA_NAG' })
  })

  test('an earlier period: every device gets the plain category', async () => {
    await sendApnsReminderNag(TEST_USER_ID, { ...reminder, lastPeriod: false })
    await sendApnsPromptNag(TEST_USER_ID, prompt)
    expect(sent).toEqual([
      { token: 'new-build', category: 'REMINDER_NAG' },
      { token: 'old-build', category: 'REMINDER_NAG' },
      { token: 'new-build', category: 'QUOTA_NAG' },
      { token: 'old-build', category: 'QUOTA_NAG' },
    ])
  })

  test('a device registered before the column existed reads as an older build', () => {
    getDb()
      .prepare(
        `INSERT INTO apns_devices (user_id, device_token, bundle_id) VALUES (?, 'legacy', 'io.mcnitt.opentask')`,
      )
      .run(TEST_USER_ID)
    const row = getDb()
      .prepare('SELECT supports_last_category FROM apns_devices WHERE device_token = ?')
      .get('legacy') as { supports_last_category: number }
    expect(row.supports_last_category).toBe(0)
  })
})
