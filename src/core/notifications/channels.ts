/**
 * ONE PUSH ON EVERY CHANNEL THAT IS ON (CORE-10, 2026-12-07). Every sender
 * — the tick's overdue, reminder, prompt and deadlines pushes, and the
 * event-driven "AI finished", "AI failed", sweep and deadline-cap feedback —
 * sends one push on Web Push and on APNs, each only when that channel is on,
 * and waits for both to settle. That block was written out nine times, and
 * its error handling had drifted: five logged a rejected send, four dropped
 * it silently. Here it is once, and a rejected send is always logged.
 *
 * Web Push is sent first, then APNs, as every copy did.
 */

import { log } from '@/lib/logger'
import { isApnsConfigured } from '@/core/notifications/apns'
import { isWebPushConfigured } from '@/core/notifications/web-push'
import type { Channels } from '@/core/notifications/tick'

/**
 * The channels this server can send on, or null when neither is configured.
 * The event-driven pushes ask it; the tick hands its senders its own
 * `Channels`.
 */
export function configuredChannels(): Channels | null {
  const channels: Channels = { webPush: isWebPushConfigured(), apns: isApnsConfigured() }
  return channels.webPush || channels.apns ? channels : null
}

/**
 * Send on each channel that is on (Web Push, then APNs) and wait for both to
 * settle. A rejected send is logged under `errorLabel` and never thrown; the
 * settled results go back to the caller (the tick merges them into a
 * `DeliveryResult`).
 */
export async function sendOnChannels<T>(
  channels: Channels,
  send: { webPush: () => Promise<T>; apns: () => Promise<T> },
  errorLabel: string,
): Promise<PromiseSettledResult<T>[]> {
  const sends: Promise<T>[] = []
  if (channels.webPush) sends.push(send.webPush())
  if (channels.apns) sends.push(send.apns())
  const settled = await Promise.allSettled(sends)
  for (const r of settled) {
    if (r.status === 'rejected') log.error('notifications', errorLabel, r.reason)
  }
  return settled
}
