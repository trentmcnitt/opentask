import UserNotifications

/// The UserNotifications half of the notification plumbing: category
/// registration, delivered-notification removal and the badge. The identifiers
/// themselves (`NotificationCategory`, `NotificationAction`, `SlotReminderKey`)
/// live in the Foundation-only `NotificationIdentifiers.swift`, and the action
/// dispatch in `NotificationActionRunner.swift`, so `OpenTaskLogicTests` —
/// which leaves this file out to stay off UserNotifications — can test them.

/// The bulk period actions every task notification carries (TASK_REMINDER
/// and TASK_SUMMARY, on the iPhone, the Watch and the Mac): "All → Next
/// period", then "All → <period>" for the next three periods after it
/// (option B, Trent 2026-10-30 — before, one per period: 14 buttons at 10
/// periods). No "Tomorrow" button: the default task time is a period's
/// time (Early morning), so it would be listed twice.
///
/// The registered categories are worked out when they are registered
/// (launch, foreground, a slot change; on the Mac at each period start too),
/// so on a banner they can be a period behind; the iPhone's long-press
/// (`NotificationViewController`) works them out as it opens. A button names
/// a period's start time and always lands on its NEXT start, so a stale one
/// still does what it says. "All → Next period" is never registered alone:
/// with no cached slot there is nothing to snooze into.
func slotSnoozeActions(now: Date = Date()) -> [UNNotificationAction] {
    let slots = TimeSlotStore.cachedSlots
    guard !slots.isEmpty else { return [] }

    var actions = [
        UNNotificationAction(
            identifier: NotificationAction.snoozeAllSlotNext,
            title: "All \u{2192} Next period",
            options: []
        ),
    ]
    actions += TimeSlotStore.notificationChoices(slots: slots, after: now).map { slot in
        UNNotificationAction(
            identifier: NotificationAction.snoozeAllSlotIdentifier(startTime: slot.startTime),
            title: "All \u{2192} \(slot.label)",
            options: []
        )
    }
    return actions
}

/// `TaskNotificationList` rows as the system's actions.
func notificationActions(_ rows: [TaskNotificationList.Row]) -> [UNNotificationAction] {
    rows.map { UNNotificationAction(identifier: $0.identifier, title: $0.title, options: []) }
}

/// Register notification categories for the app.
/// Called by both AppDelegate (iOS) and WatchAppDelegate (watchOS).
///
/// Nine categories:
/// - TASK_REMINDER: individual task — Done, Next period and +1hr for this
///   task alone, then All → Next period (`TaskNotificationList.registered`,
///   2026-11-18; before: Done, +1hr, All +1hr and every "All →" period row)
/// - TASK_ADDED: the "AI finished" notification for a just-added task
///   (Done, Delete). No snooze: a task added a minute ago isn't overdue.
///   Delete is `.destructive` (drawn red) and deliberately NOT
///   `.authenticationRequired` — it is a soft delete the app can undo, the
///   same weight as Done, and neither iOS nor watchOS requires unlocking for
///   a destructive action unless that option is set.
/// - TASK_SUMMARY: overflow summary (All +1hr, then the same period actions —
///   no single-task actions)
/// - SLOT_REMINDER: §6 time slot ("Consider all" — "Complete all" until
///   2026-11-21; long-press expands to the period checklist, which supplies
///   its own "Consider / Did / Log (N)" and Cancel). Titles are
///   `NotificationWords`; identifiers never change, so older builds' and the
///   Watch's and Mac's handlers keep working.
///   Slot-snooze actions are NOT added here — this category is about a
///   slot's own pending reminders, an unrelated §6 feature that happens to
///   share the word "slot".
/// - REMINDER_NAG: the named push for one Medium+ reminder (2026-10-26).
///   One action, "Consider" ("Considered" until 2026-11-21, Trent's
///   imperative ruling) — the `DONE` identifier (identifiers are per
///   category), which `NotificationActionRunner` sends as `done` with the
///   payload's `reminder_day`. No snooze and no delete: a reminder is
///   considered or left; the server's own nag cadence brings it back.
/// - QUOTA_NAG: the named push for one prompt of a Medium+ quota (Push PR
///   4b, 2026-10-26). Two actions, "Consider" and "Did" ("Considered" and
///   "Did it" until 2026-11-21), sent by the
///   payload's `prompt_key` (`NotificationActionRunner`). No snooze and no
///   delete, as for a reminder.
/// - REMINDER_NAG and QUOTA_NAG also offer "→ Next period" while the day has
///   two periods or more.
/// - REMINDER_NAG_LAST, QUOTA_NAG_LAST (2026-12-14, RULE NAMED-PUSH-LAST):
///   the same pushes for an item in the day's last period — their twin's
///   buttons minus "→ Next period". Handled as their twins everywhere
///   (`NotificationCategory.twin`).
/// - DEADLINES_NAG (2026-12-15, RULE DUE-LONGPRESS): the deadlines-page nag,
///   with no actions — its long-press is the read-only Due page list.
func registerNotificationCategories() {
    let doneAction = UNNotificationAction(
        identifier: NotificationAction.done,
        title: "Done",
        options: []
    )
    let snoozeAllAction = UNNotificationAction(
        identifier: NotificationAction.snoozeAll1hr,
        title: "All +1hr",
        options: []
    )
    let slotActions = slotSnoozeActions()

    let taskReminderCategory = UNNotificationCategory(
        identifier: NotificationCategory.taskReminder,
        // Done, Next period and +1hr for THIS task, then the one bulk row
        // (`TaskNotificationList.registered`, 2026-11-18).
        actions: notificationActions(TaskNotificationList.registered(hasSlots: !TimeSlotStore.cachedSlots.isEmpty)),
        intentIdentifiers: [],
        options: []
    )

    let taskSummaryCategory = UNNotificationCategory(
        identifier: NotificationCategory.taskSummary,
        actions: [snoozeAllAction] + slotActions,
        intentIdentifiers: [],
        options: []
    )

    let completeAllAction = UNNotificationAction(
        identifier: NotificationAction.completeAll,
        title: NotificationWords.considerAll,
        options: []
    )

    let slotReminderCategory = UNNotificationCategory(
        identifier: NotificationCategory.slotReminder,
        actions: [completeAllAction],
        intentIdentifiers: [],
        options: []
    )

    let deleteAction = UNNotificationAction(
        identifier: NotificationAction.delete,
        title: "Delete",
        options: [.destructive]
    )

    let taskAddedCategory = UNNotificationCategory(
        identifier: NotificationCategory.taskAdded,
        actions: [doneAction, deleteAction],
        intentIdentifiers: [],
        options: []
    )

    // The named pushes' four categories (`NagChecklist.registeredActions`).
    // "→ Next period" (2026-11-21, the one-day move) is offered whenever the
    // day has two periods or more. It goes to the first unfinished period
    // after the item's own, up to the day's last, never past it (RULE
    // RM-MOVE-NEXT; Trent, 2026-12-10: "Only up to the last period",
    // 2026-12-27: "the next unfinished period"); on an item already there it sends
    // nothing and says so (`NotificationActionRunner.alreadyInLastMessage`).
    // Since 2026-12-14 the server sends an item already in the last period
    // with a `_LAST` twin category, registered without it (RULE
    // NAMED-PUSH-LAST), so that push no longer offers a move that can't go
    // anywhere.
    let offersMove = NagChecklist.offersMove(slots: TimeSlotStore.cachedSlots)
    let namedPushCategories = [
        NotificationCategory.reminderNag,
        NotificationCategory.reminderNagLast,
        NotificationCategory.quotaNag,
        NotificationCategory.quotaNagLast,
    ].map { identifier in
        UNNotificationCategory(
            identifier: identifier,
            actions: notificationActions(NagChecklist.registeredActions(category: identifier, offersMove: offersMove)),
            intentIdentifiers: [],
            options: []
        )
    }

    // The deadlines nag (2026-12-15): no buttons — the long-press is a
    // read-only list (`DeadlinesNagList.actions` is empty, RULE
    // DUE-LONGPRESS). Registered so the content extension takes it.
    let deadlinesNagCategory = UNNotificationCategory(
        identifier: NotificationCategory.deadlinesNag,
        actions: notificationActions(DeadlinesNagList.actions),
        intentIdentifiers: [],
        options: []
    )

    UNUserNotificationCenter.current().setNotificationCategories(Set([
        taskReminderCategory,
        taskSummaryCategory,
        slotReminderCategory,
        taskAddedCategory,
        deadlinesNagCategory,
    ] + namedPushCategories))
}

/// After a bulk snooze: clear the delivered banners of exactly the tasks the
/// sweep moved — the server's `moved_ids`, queued tasks included, matched by
/// the payload's `taskId` (`bannerIdentifiers`, in `SweepDismissal.swift`,
/// which has the rule and why). Every other banner stays: a period push, the
/// "AI finished" push, the deadlines nag, a named reminder banner, and an
/// overdue task the sweep didn't move. A sweep that moved nothing, or a server
/// that doesn't send `moved_ids`, clears nothing here.
///
/// Every sweep path calls this, so they can't drift on which banners a sweep
/// clears: the notification actions on every device (through
/// `NotificationActionRunner`, which the phone, Mac and Watch delegates share), the iPhone's Home Screen quick actions, the
/// Tasks widget's "All overdue" bar (iPhone and Mac), the watch's bulk sheet
/// and Smart Stack card, and the Mac's menu items and menu-bar panel.
func dismissNotificationsAfterSweep(_ result: APIClient.BulkSnoozeResult) async {
    guard let moved = result.movedIds, !moved.isEmpty else { return }
    _ = await removeDeliveredNotifications(forTaskIds: moved)
}

/// The silent `dismiss` push (`dismissNotificationsForTasks` and
/// `dismissPromptNotifications`, `src/core/notifications/dismiss.ts`): those
/// tasks or quota prompts were handled somewhere else, so clear their
/// delivered banners here. A banner is matched by its payload's `taskId` —
/// or, when the push lists `promptKeys`, a quota-prompt banner by its
/// `prompt_key` (`bannerIdentifiers`, `SweepDismissal.swift`). Returns how
/// many were removed — the phone and Watch answer their background-fetch
/// handler `.newData`/`.noData` from it.
///
/// Shared by the phone, Mac and Watch delegates; each keeps its own handling
/// of the other silent types (`badge-update`, `dismiss-all`).
func removeDeliveredNotifications(forTaskIds taskIds: [Int], promptKeys: [String]? = nil) async -> Int {
    let center = UNUserNotificationCenter.current()
    let delivered = await center.deliveredNotifications().map {
        DeliveredBanner(identifier: $0.request.identifier, userInfo: $0.request.content.userInfo)
    }
    let idsToRemove = bannerIdentifiers(delivered, forTaskIds: taskIds, promptKeys: promptKeys)
    return removeBanners(idsToRemove)
}

/// Every delivered banner, but one a long-press is open on (the `dismiss-all`
/// push: the app was opened on another device).
func removeAllBanners() async {
    let delivered = await UNUserNotificationCenter.current().deliveredNotifications()
    removeBanners(delivered.map(\.request.identifier))
}

extension NotificationActionRunner.Action {
    /// Map a response's `actionIdentifier`: the body tap is
    /// `UNNotificationDefaultActionIdentifier`, anything else is a button.
    init(actionIdentifier: String) {
        self = actionIdentifier == UNNotificationDefaultActionIdentifier ? .bodyTap : .button(actionIdentifier)
    }
}

extension NotificationActionRunner {
    /// A notification action as the phone, Mac and Watch app delegates handle
    /// it: `perform` against the real API, plus the delivered banners around
    /// it. The content extension's checklists send their own requests and
    /// handle their own banner (`settle` in `NotificationViewController`).
    ///
    /// Banner rules (the same on every device):
    /// - summary, or task with a `taskId`: its own banner goes BEFORE the call
    ///   (belt-and-suspenders — the action was taken, whatever the server says).
    /// - slot "Complete all": its banner goes only when something was
    ///   completed. Nothing completed means the slot's reminders are still
    ///   waiting, so it stays.
    /// - body tap: every delivered banner goes for a summary or task (the user
    ///   is opening the app to deal with them); only its own for a slot.
    /// - after a sweep, the moved tasks' banners (`dismissNotificationsAfterSweep`).
    /// - after any action that changed something, the reconcile
    ///   (`reconcileAfter`), which the caller runs after its own feedback.
    ///
    /// The caller still owns navigation, haptics, error reporting, the badge
    /// and its completion handler.
    static func handle(_ response: UNNotificationResponse) async throws -> Outcome {
        let request = response.notification.request
        let category = request.content.categoryIdentifier
        let userInfo = request.content.userInfo
        let center = UNUserNotificationCenter.current()
        let ownBanner = [request.identifier]

        let isSlot = category == NotificationCategory.slotReminder
        let isSummary = category == NotificationCategory.taskSummary
        // A quota-prompt banner goes before the call too, whatever the
        // answer: a success, another day's key (Considered: quiet; Did it:
        // the device says so) or a failure — as for any task banner.
        let isPrompt = NotificationCategory.twin(category) == NotificationCategory.quotaNag
        if isSummary || isPrompt || (!isSlot && userInfo["taskId"] as? Int != nil) {
            center.removeDeliveredNotifications(withIdentifiers: ownBanner)
        }

        let outcome = try await perform(
            category: category,
            action: Action(actionIdentifier: response.actionIdentifier),
            userInfo: userInfo,
            customDueAt: nil,
            api: APIClient.shared,
            dismissAfterSweep: dismissNotificationsAfterSweep
        )

        switch outcome {
        case .slotCompleted(let affected) where affected > 0:
            center.removeDeliveredNotifications(withIdentifiers: ownBanner)
        case .openDashboard where isSlot, .openSlot:
            center.removeDeliveredNotifications(withIdentifiers: ownBanner)
        case .openDashboard, .openTask, .openDeadlines, .openPrompt:
            center.removeAllDeliveredNotifications()
        default:
            break
        }
        return outcome
    }

    /// The reconcile after a notification action (2026-12-08): when the
    /// action changed something (`Outcome.changedServerState`), or was a
    /// Consider all on a period with only High and Urgent left
    /// (`slotLeftForYou`; `Outcome.needsReconcile`), ask the
    /// server which delivered banners no longer stand and remove them —
    /// handling one notification can leave another stale (a period it
    /// emptied), and the silent `dismiss` push that would trigger the
    /// reconcile is budgeted by iOS. The app delegates call it after their
    /// own feedback (haptics, navigation) and await it before their
    /// completion handler, after which the app can be suspended. Nil (the
    /// action threw) does nothing.
    static func reconcileAfter(_ outcome: Outcome?) async {
        guard outcome?.needsReconcile == true else { return }
        await reconcileDeliveredBanners()
    }
}

#if os(iOS) || os(macOS)
/// A one-line local notice from the app itself, delivered at once — on the
/// iPhone and the Mac, the answer to a notification action whose result the
/// user has to know (Did it on another day's quota prompt: nothing was
/// logged, `NotificationActionRunner.staleDidMessage`). The web replaces the
/// banner with the same words (`public/sw.js`). Before this the phone and Mac
/// only logged a failed action; the Watch posts its own error banner
/// (`WatchAppDelegate.postLocalErrorNotification`).
///
/// No sound: it answers a tap the user just made. In the `ot-reminders`
/// thread, beside the prompt banners. If the app is in front, its
/// `willPresent` suppresses the banner as for any other.
func postLocalNotice(_ body: String, identifier: String) {
    let content = UNMutableNotificationContent()
    content.title = "OpenTask"
    content.body = body
    content.threadIdentifier = "ot-reminders"
    let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request) { error in
        if let error {
            print("[OpenTask] Failed to post a local notice: \(error)")
        }
    }
}
#endif

/// Set the app icon badge (iOS) or the Dock tile badge (macOS) — same call,
/// same meaning. watchOS has no app icon badge, so neither badge function
/// exists there.
#if os(iOS) || os(macOS)
func updateBadge(_ count: Int) {
    UNUserNotificationCenter.current().setBadgeCount(max(0, count))
}

/// Set the badge to the server's overdue count — the Tasks page's red pill,
/// from `GET /api/tasks/counts` (the same `countTasks` the pill uses).
///
/// Called when the app comes to the foreground, and after a notification
/// action or a Mac menu sweep. The server also sends a badge-only push after
/// every change (an alert-type push with just `aps.badge`, which iOS/macOS
/// apply without waking the app), so this is the local half: the moment the
/// user is in the app, or has just acted on a notification, the badge is the
/// real number rather than a guess. (Before 2026-09-29 the actions guessed —
/// "the payload's count minus one" — from a payload count that was never the
/// badge total, and activation zeroed the badge outright.)
///
/// A failed fetch leaves the badge alone; it never zeroes it.
func refreshBadgeFromServer() async {
    guard APIClient.shared.isConfigured,
          let counts = try? await APIClient.shared.fetchTaskCounts() else { return }
    updateBadge(counts.overdue)
}
#endif

/// Fetch the current time slots, cache them (`TimeSlotStore`), and re-register
/// notification categories so the slot-snooze actions reflect the latest list.
///
/// Call on launch (after the initial cache-only `registerNotificationCategories()`
/// call, so the first registration of a run is never blocked on a network
/// round trip) and again whenever the app foregrounds — slots are
/// user-configurable, so a change made in Settings on another device should
/// reach the notification actions the next time this app is opened, not only
/// on reinstall.
///
/// Silently no-ops if the API isn't configured yet or the fetch fails — the
/// categories already registered (from the cache, or a previous successful
/// fetch) are left exactly as they are.
///
/// On the iPhone and the Mac it also fetches the preferences alongside the
/// slots (each half fails on its own), for two caches: the day boundary
/// every native "today" runs on (`DayStartStore`, written by
/// `fetchPreferencesPage()` itself — "Day starts at" PR 3: the widgets and
/// the Mac menu bar read it), and on iOS the snooze pad's preset times
/// (`PadPresetStore`, `pad_presets`, 2026-10-21) for the notification
/// content extension's grid — the Mac has no snooze grid. This is the app
/// process's one preferences GET per launch/foreground. Not on the watch:
/// its app's `WatchViewModel.load()` already fetches the preferences (the
/// label colours) on every load, which writes the same cache, and a second
/// GET would spend the watch's radio for nothing.
func refreshSlotActions() async {
    guard APIClient.shared.isConfigured else { return }
    #if !os(watchOS)
    async let page = try? APIClient.shared.fetchPreferencesPage()
    #endif
    let slots = try? await APIClient.shared.fetchTimeSlots()
    if let slots {
        TimeSlotStore.save(slots)
        registerNotificationCategories()
    }
    #if os(iOS)
    // Nil from an older server that doesn't send `pad_presets`: keep the
    // cache (and so the defaults) rather than writing nothing over it.
    if let presets = await page?.padPresets {
        PadPresetStore.save(presets)
    }
    #elseif os(macOS)
    // Awaited all the same: an `async let` left unawaited is cancelled at the
    // end of the scope, and its decode is what writes the day boundary.
    _ = await page
    #endif
}
