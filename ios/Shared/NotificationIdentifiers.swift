import Foundation

/// Shared notification category and action identifiers.
/// Used by AppDelegate (iOS), MacAppDelegate, WatchAppDelegate (watchOS), the
/// content extension and `NotificationActionRunner`. Foundation-only, so
/// `OpenTaskLogicTests` compiles it (the UserNotifications side is in
/// `NotificationConstants.swift`).
/// Must match the `category` field sent by the server in APNs payloads.
enum NotificationCategory {
    static let taskReminder = "TASK_REMINDER"
    static let taskSummary = "TASK_SUMMARY"
    /// REDESIGN-V03 §6: the time SLOT notifies, not the reminder. Long-pressing
    /// one of these expands into the batch checklist (§6.1).
    static let slotReminder = "SLOT_REMINDER"
    /// The "AI finished" notification for a just-added task
    /// (`buildEnrichedNotification` in `src/core/notifications/apns.ts`):
    /// Done and Delete. Not in the content extension's category list, so it
    /// gets the system's expanded view.
    static let taskAdded = "TASK_ADDED"
    /// The named reminder push (2026-10-26, `buildReminderNagNotification` in
    /// `src/core/notifications/apns.ts`): one Medium+ reminder by its own
    /// title, thread `ot-reminders`, collapse id `reminder-<id>`. Its payload
    /// carries `taskId` and `reminder_day` (`ReminderNagKey.day`) and NO
    /// `priority`. One button, "Considered" (the `DONE` identifier, sending
    /// the day). Not in the content extension's category list, so it gets the
    /// system's expanded view.
    static let reminderNag = "REMINDER_NAG"
    /// The named quota-prompt push (Push PR 4, 2026-10-26,
    /// `buildPromptNagNotification` in `src/core/notifications/apns.ts`): one
    /// waiting prompt of a Medium+ quota, titled with the quota's short title,
    /// its body count-first ("Morning · 1/3 this week"); thread
    /// `ot-reminders`, collapse id `prompt-<prompt_key>`. Its payload carries
    /// `taskId` (the quota) and `prompt_key` (`QuotaNagKey.promptKey`) and NO
    /// `priority`. Two buttons, "Considered" and "Did it"
    /// (`NotificationAction.considered` / `.didIt`), both sent by key. Not in
    /// the content extension's category list, so it gets the system's
    /// expanded view.
    static let quotaNag = "QUOTA_NAG"
    /// The twins for an item in the day's LAST period (2026-12-14, RULE
    /// NAMED-PUSH-LAST in `src/core/notifications/apns.ts`): the same push,
    /// sent with a category whose buttons are its twin's minus "→ Next
    /// period" — buttons are per category, so a payload flag couldn't take
    /// one away. Everything that keys on a category reads it through `twin`.
    /// A build from before them shows such a push with no buttons.
    static let reminderNagLast = "REMINDER_NAG_LAST"
    static let quotaNagLast = "QUOTA_NAG_LAST"
    /// The deadlines-page nag (2026-12-15, `buildDeadlinesNagNotification`
    /// in `src/core/notifications/apns.ts`; `kind: "deadlines"`, no
    /// `taskId`): registered with NO actions and listed in the content
    /// extension's `UNNotificationExtensionCategory`, so its long-press is the
    /// read-only list of the Due page (`DeadlinesNagList`, RULE
    /// DUE-LONGPRESS). It had no category until then. Every handler still
    /// routes it by `kind` (`NotificationActionRunner`'s `default` branch),
    /// so a build that doesn't know the category opens the Due page on a
    /// body tap exactly as before, and shows no buttons, as before.
    static let deadlinesNag = "DEADLINES_NAG"

    /// The category a push is HANDLED as: a last-period twin as its twin
    /// (`REMINDER_NAG_LAST` → `REMINDER_NAG`, `QUOTA_NAG_LAST` →
    /// `QUOTA_NAG`), any other as itself. Only registration tells the twins
    /// apart (`NagChecklist.registeredActions`).
    static func twin(_ category: String) -> String {
        switch category {
        case reminderNagLast: return reminderNag
        case quotaNagLast: return quotaNag
        default: return category
        }
    }
}

/// What this build can show, sent as `capabilities` whenever it registers its
/// APNs token (`POST /api/push/apns/register`: the Watch through
/// `APIClient.registerDevice`, the iPhone and Mac through the web page,
/// `WebBridge.deviceInfoJS`). The server stores it per device
/// (`apns_devices.supports_last_category`) and sends the last-period twins
/// only to a device that said so — an older build, which never registered
/// them, keeps getting `REMINDER_NAG` / `QUOTA_NAG` with its buttons.
enum ApnsCapability {
    /// Registers `REMINDER_NAG_LAST` / `QUOTA_NAG_LAST` (2026-12-14).
    static let lastCategory = "last_category"
    static let all = [lastCategory]
}

/// Payload keys of a `REMINDER_NAG` push.
enum ReminderNagKey {
    /// The OpenTask date (yyyy-MM-dd) the reminder was waiting on. Sent back
    /// as `day` by the Considered button, so a stale banner (yesterday's, or
    /// a reminder already considered elsewhere) changes nothing.
    static let day = "reminder_day"
}

/// Payload keys of a `QUOTA_NAG` push, and of the silent `dismiss` push that
/// closes one.
enum QuotaNagKey {
    /// The prompt's key (`q:<taskId>:<k>:<OpenTask date>`): what its buttons
    /// send to `POST /api/quota-prompts/consider` and `/did`, what a body tap
    /// opens (`/?prompt=<key>`, `DeepLinkRouter.notificationPromptPath`). A daily quota's prompts in two
    /// periods share one `taskId`, never a key.
    static let promptKey = "prompt_key"
    /// The `dismiss` push's list of prompt keys (`dismissPromptNotifications`,
    /// `src/core/notifications/dismiss.ts`): with it, a banner carrying a
    /// `prompt_key` closes only when its key is listed (`bannerIdentifiers`).
    static let dismissPromptKeys = "promptKeys"
}

enum NotificationAction {
    static let done = "DONE"
    /// Move the task to the trash (`action: "delete"` on
    /// `/api/notifications/actions` — a soft delete, undoable in the app).
    /// Offered only by `TASK_ADDED`.
    static let delete = "DELETE"
    /// `QUOTA_NAG`'s two buttons (2026-10-26): "Considered" — handled for
    /// today, nothing logged (`POST /api/quota-prompts/consider`) — and "Did
    /// it" — +1 and considered (`/did`). Their own identifiers: one category
    /// can't offer `DONE` twice, and neither is a task's Done.
    static let considered = "CONSIDERED"
    static let didIt = "DID_IT"
    /// Move ONLY this task to the next period (Trent, 2026-11-18: "I have no
    /// way to move a single item to the next period"). The device works the
    /// time out when the button is pressed — `TaskNotificationList.singleTarget`,
    /// the widget's ⏭ rule — so a button registered hours ago still lands on
    /// what is the next period now. `TASK_REMINDER` only; the rows and their
    /// titles are `TaskNotificationList`.
    static let snoozeNextPeriod = "SNOOZE_NEXT_PERIOD"

    /// Move ONLY this task to a named period's next start: `SNOOZE_SLOT:<HH:MM>`
    /// (the period's `start_time`). Offered by the iPhone's long-press in its
    /// "This task" mode (`TaskNotificationList.thisTask`); resolved on the
    /// device when pressed, like `snoozeNextPeriod`. Not `SNOOZE_ALL_SLOT:`,
    /// which sweeps every overdue task.
    static let snoozeSlotPrefix = "SNOOZE_SLOT:"

    static func snoozeSlotIdentifier(startTime: String) -> String {
        snoozeSlotPrefix + startTime
    }

    static func parseSnoozeSlot(_ identifier: String) -> String? {
        guard identifier.hasPrefix(snoozeSlotPrefix) else { return nil }
        let value = String(identifier.dropFirst(snoozeSlotPrefix.count))
        return value.isEmpty ? nil : value
    }
    static let snooze1hr = "SNOOZE_1HR"
    static let snoozeAll1hr = "SNOOZE_ALL_1HR"
    static let snoozeCustom = "SNOOZE_CUSTOM"
    static let snoozeAllCustom = "SNOOZE_ALL_CUSTOM"
    /// The overdue checklist's last row (TNC-8, 2026-11-21): close the
    /// long-press and remove this banner. Nothing is sent. Only the content
    /// extension offers it; a handler that gets it anyway ignores it.
    static let cancel = "CANCEL"
    /// A reminder's or quota prompt's one-day move to the next period
    /// (2026-11-21, `POST /api/reminders/move`): the fixed lists' "→ Next
    /// period" on `REMINDER_NAG` / `QUOTA_NAG`, and the push checklist's
    /// "→ <period> (N)" (`NagChecklist`).
    static let moveNextPeriod = "MOVE_NEXT_PERIOD"
    /// §6.1 batch checklist: commit the rows the user checked in the extension.
    /// Only ever offered by the content extension — from the lock screen there
    /// is nothing to check, so the registered category omits it.
    static let completeChecked = "COMPLETE_CHECKED"
    /// Complete every pending reminder in the slot. Meaningful with or without
    /// the expanded UI, so this one IS registered on the category.
    static let completeAll = "COMPLETE_ALL"

    /// Bulk-snooze-to-a-time-slot actions, one per cached `TimeSlotStore` entry
    /// plus a "next period" sentinel, dynamically built by `slotSnoozeActions()`
    /// below — there is no fixed case per slot because slots are user-configurable.
    ///
    /// Identifier shape: `SNOOZE_ALL_SLOT:<value>`, where `<value>` is either a
    /// slot's `start_time` ("07:00") or the literal `next`. That value is sent
    /// verbatim as the server's `slot` body field on
    /// `POST /api/tasks/bulk/snooze-overdue` — the device never computes a time,
    /// it only carries the slot's identity (or "next") to the server, which
    /// resolves it in the user's timezone.
    static let snoozeAllSlotPrefix = "SNOOZE_ALL_SLOT:"

    /// "All → Next period": the first slot whose start is after now, resolved
    /// server-side (wrapping to tomorrow's first slot past the last one today).
    static let snoozeAllSlotNext = snoozeAllSlotPrefix + "next"

    /// Build the identifier for a concrete slot's `start_time` ("07:00").
    static func snoozeAllSlotIdentifier(startTime: String) -> String {
        snoozeAllSlotPrefix + startTime
    }

    /// Parse a `SNOOZE_ALL_SLOT:` identifier back to the value to send as the
    /// `slot` body field — "next" or an "HH:MM" start time. Nil for any other
    /// (non-slot) action identifier.
    static func parseSnoozeAllSlot(_ identifier: String) -> String? {
        guard identifier.hasPrefix(snoozeAllSlotPrefix) else { return nil }
        let value = String(identifier.dropFirst(snoozeAllSlotPrefix.count))
        return value.isEmpty ? nil : value
    }
}

/// userInfo keys carried by a SLOT_REMINDER push (see `sendApnsSlotReminder`
/// in `src/core/notifications/apns.ts` — this is the whole contract).
enum SlotReminderKey {
    /// `time_slots.id`, or -1 for the un-slotted ("Anytime") group.
    static let slotId = "slot_id"
    static let slotLabel = "slot_label"
    /// Pending count at SEND time — a header fallback only. The expanded
    /// checklist always re-fetches, because by long-press time this is stale.
    static let reminderCount = "reminder_count"
}
