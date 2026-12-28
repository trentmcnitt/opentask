import Foundation

/// The server calls a notification action button makes, in ONE place.
///
/// Four handlers answer the same buttons: the phone's `AppDelegate`, the
/// Mac's `MacAppDelegate`, the Watch's `WatchAppDelegate` and the phone's
/// notification content extension (`NotificationViewController`). They used
/// to carry four copies of this switch, and the copies drifted (which banners
/// a sweep cleared, whether a slot's banner went on a no-op "Complete all").
/// Now each one asks the runner which call to make and keeps only what really
/// differs per device: navigation (phone, Mac), haptics and error banners
/// (Watch), the badge (phone, Mac), the content extension's dismiss choice,
/// and calling its completion handler on every path.
///
/// What the runner decides, by category:
/// - `TASK_SUMMARY` (overflow summary, no taskId): "All +1hr", "All → <slot>"
///   and "All → <custom time>" — bulk snoozes with NO `include_task_ids`,
///   since no single task was picked. (The content extension's long-press is
///   the overdue checklist, which sends its checked set itself and comes here
///   only for its All rows, "All → Next period" and "All +1 hour" — always as
///   this category, from a task notification too: `OverdueChecklist`, TNC-10.)
/// - `SLOT_REMINDER` (§6, the slot is the unit): "Complete all" completes the
///   slot's pending reminders but its High and Urgent ones (RULE
///   REM-BULK-SKIPS-HIGH), and considers its waiting quota prompts. The
///   content extension's staged checklist commit is NOT here — it is its own
///   request (`commitSlotChecklist`) and never reaches this runner.
/// - the deadlines-page nag (`kind: "deadlines"`; category `DEADLINES_NAG`
///   since 2026-12-15, none before): a body tap opens the deadlines page; it
///   has no buttons. Routed by its kind in `default`, whatever the category.
/// - `REMINDER_NAG` (the named reminder push, 2026-10-26): one button,
///   Considered (the `DONE` identifier), which sends `done` with the
///   payload's `reminder_day` as `day`. The server answers
///   `considered: false` and changes nothing when that day is not today or
///   the reminder isn't waiting any more — still a success here
///   (`.reminderConsidered(considered: false)`), never an error. Its own case,
///   not a task notification: the task branch would honour +1hr, the sweeps
///   and Delete, which a reminder banner never offers. A body tap opens the
///   task (`.openTask`), which the web forwards to /reminders.
/// - `QUOTA_NAG` (the named quota-prompt push, Push PR 4b, 2026-10-26): two
///   buttons, Considered (`POST /api/quota-prompts/consider`) and Did it
///   (`/did`, with the device's `ProgressSource`), each with the payload's
///   `prompt_key` — never the task id: a daily quota's prompts in two periods
///   share it. Both routes are idempotent per key. A 400 means another day's
///   key (yesterday's banner, or a quota no longer the user's): for
///   Considered that is nothing to do (`.promptConsidered`, quiet); for Did
///   it the +1 was NOT logged, so it is `.promptDidStale`, and each device
///   says "That was yesterday's — open OpenTask to log it" (the web's words,
///   `public/sw.js`). Any other error propagates as for every action. A body
///   tap opens the prompt's row on /reminders (`.openPrompt`). Its own case,
///   not the task branch, which would honour Done, +1hr and the sweeps.
/// - `REMINDER_NAG_LAST` / `QUOTA_NAG_LAST` (2026-12-14, the day's last
///   period): exactly their twins (`NotificationCategory.twin`); they are
///   registered without "→ Next period", so that button never comes from
///   them. A build from before them doesn't know them: iOS shows the banner
///   with no buttons, and a body tap reaches that build's `default` branch,
///   which opens the task by `taskId` (`.openTask`) and sends nothing.
/// - anything else is a task notification and needs `taskId`: Done, +1hr,
///   the custom time, and the bulk snoozes — which pass the task as
///   `include_task_ids`, so the task whose banner was tapped moves even when
///   it is High (P3) and would otherwise be skipped. `TASK_ADDED` (the "AI
///   finished" notification) is one of these: it offers Done and Delete,
///   and Delete (`NotificationAction.delete`) is a task action too.
///
/// After a successful sweep the runner calls `dismissAfterSweep` with the
/// server's result — `dismissNotificationsAfterSweep` in production, which
/// clears the banners of exactly the tasks that moved (`moved_ids`). A thrown error
/// propagates untouched and nothing is dismissed.
///
/// Foundation-only on purpose (`OpenTaskLogicTests` leaves
/// `NotificationConstants.swift`, the UserNotifications half, out). The
/// UserNotifications wrapper that the three app delegates call — banner
/// removal around the call, the body-tap mapping — is
/// `NotificationActionRunner.handle(_:)` in `NotificationConstants.swift`.
enum NotificationActionRunner {

    /// The action that was taken. The body tap is its own case because its
    /// identifier (`UNNotificationDefaultActionIdentifier`) is a
    /// UserNotifications constant this file can't see; the caller maps it.
    enum Action: Equatable {
        /// The notification's body was tapped (no button).
        case bodyTap
        /// An action button, by its identifier (`NotificationAction`).
        case button(String)
    }

    enum Outcome: Equatable {
        /// Nothing was sent: an action this category doesn't offer, or a
        /// custom snooze with no time picked.
        case ignored
        /// A task notification with no `taskId` in its payload. Nothing sent,
        /// no banner touched, and the phone and Mac skip their badge refresh.
        case missingTaskId
        /// Done, Delete, +1hr or a custom time on the notification's own task.
        case taskUpdated(taskId: Int)
        /// A bulk snooze ran; `dismissAfterSweep` has already been called.
        case swept(APIClient.BulkSnoozeResult)
        /// "Complete all" on a §6 slot; how many the server completed. Zero
        /// means the slot's reminders are still waiting, so its banner stays.
        case slotCompleted(affected: Int)
        /// "Consider all" on a §6 slot with only High and Urgent reminders
        /// waiting (RULE REM-BULK-SKIPS-HIGH): nothing to send, nothing
        /// changed, but no failure either — the period counts None and Low
        /// only, so its banner is stale and the reconcile takes it
        /// (`needsReconcile`). The Watch clicks, as for a success.
        case slotLeftForYou
        /// Considered on a named reminder push. `considered` is the server's
        /// answer: `false` means it changed nothing (another day's banner, or
        /// a reminder already considered elsewhere) — a success all the same.
        case reminderConsidered(taskId: Int, considered: Bool)
        /// Considered on a named quota-prompt push. Also the answer to the
        /// server's 400 (another day's key): there was nothing to consider,
        /// and the banner just goes — quietly.
        case promptConsidered(promptKey: String)
        /// Did it on a named quota-prompt push: the server logged the +1 (or
        /// had already, for this key — the route is idempotent). The widgets
        /// are asked to reload (`reloadWidgetsAfterPromptDid`).
        case promptDid(promptKey: String)
        /// Did it on another day's banner: the server refused the key (400)
        /// and logged NOTHING. The banner goes, and the device says so with
        /// `staleDidMessage`.
        case promptDidStale(promptKey: String)
        /// "→ Next period" on a named reminder or quota-prompt push
        /// (2026-11-21): moved to `label`'s period for today
        /// (`POST /api/reminders/move`).
        case movedForToday(label: String)
        /// "→ Next period" on an item already in the day's last period
        /// (`label`): nothing sent — a move never goes past it (Trent,
        /// 2026-12-10). Each device says so (`alreadyInLastMessage`).
        case noPeriodLeft(label: String)
        /// "→ Next period" on an item no longer waiting today (considered
        /// elsewhere, another day's key): nothing sent, quietly — like Consider's `considered: false`.
        case nothingToMove
        /// Body tap on a named quota-prompt push: the phone and Mac load
        /// `DeepLinkRouter.notificationPromptPath` (`/?prompt=<key>`), the
        /// dashboard, whose Reminders card lifts that prompt to the top of its
        /// period (2026-11-09, src/lib/panel-lift.ts).
        case openPrompt(promptKey: String)
        /// Body tap on a slot (period) notification: the phone and Mac load
        /// `DeepLinkRouter.notificationSlotPath` (`/?slot=<id>`), the dashboard
        /// with its Reminders card paged to that period (2026-11-09).
        case openSlot(slotId: Int)
        /// Body tap on a summary notification, or a slot one without a slot
        /// id: open the dashboard.
        case openDashboard
        /// Body tap on a task notification: show that task — the phone and Mac
        /// load `DeepLinkRouter.notificationTaskPath`, which brings its row into
        /// view and selects it (no editor).
        case openTask(taskId: Int)
        /// Body tap on the deadlines-page nag (`kind: "deadlines"`, 2026-10-22):
        /// the phone and Mac load `DeepLinkRouter.notificationDeadlinesPath`,
        /// the dashboard with the task queue's Tasks card on the deadlines page.
        case openDeadlines
    }

    /// `kind` of the deadlines-page nag's payload (`DEADLINES_NAG_KIND`,
    /// src/core/notifications/apns.ts). It has no `taskId` and no buttons, so
    /// only its body tap means anything. It had no category until 2026-12-15
    /// and has `DEADLINES_NAG` since (registered with no actions, for the
    /// content extension's read-only list); routing reads the kind, not the
    /// category, so it is the same either way — and the same on a build that
    /// doesn't know the category (every build since 2026-10-22 has this
    /// check in the category-agnostic `default` branch).
    static let deadlinesKind = "deadlines"

    /// What a device says when Did it hit another day's quota prompt (the
    /// server's 400): the web's words for the same case (`public/sw.js`).
    static let staleDidMessage = "That was yesterday's \u{2014} open OpenTask to log it"

    /// What a device says when "→ Next period" was pressed on an item
    /// already in the day's last period: "Already in Bedtime, the last period".
    static func alreadyInLastMessage(_ label: String) -> String {
        "Already in \(label), the last period"
    }

    /// What the iPhone and Mac say when "→ Next period" failed (the read or
    /// the move): the banner is already gone, so silence would look like a
    /// move. The Watch posts its own "Action failed".
    static let moveFailedMessage = "Couldn't move it to the next period \u{2014} open OpenTask"

    /// "→ Next period" on an item that is in Anytime now.
    enum MoveError: LocalizedError {
        case inAnytime
        var errorDescription: String? { "It's in Anytime, which has no next period" }
    }

    /// Make the server call for `action` on a notification of `category`.
    ///
    /// - Parameters:
    ///   - customDueAt: the time picked in the content extension's snooze grid,
    ///     for `SNOOZE_CUSTOM` / `SNOOZE_ALL_CUSTOM`. The app delegates pass
    ///     nil: those two actions are served by the extension, which calls the
    ///     API itself and dismisses without forwarding.
    ///   - now, slots: what a single-task period button is worked out from
    ///     (the clock and the cached periods; a test passes its own).
    ///   - dismissAfterSweep: called with the result of every successful bulk
    ///     snooze, before this returns.
    static func perform(
        category: String,
        action: Action,
        userInfo: [AnyHashable: Any],
        customDueAt: String?,
        api: NotificationActionAPI,
        now: Date = Date(),
        slots: [TimeSlotDTO] = TimeSlotStore.cachedSlots,
        day: OpenTaskDay = DayStartStore.current,
        dismissAfterSweep: (APIClient.BulkSnoozeResult) async -> Void
    ) async throws -> Outcome {
        // A last-period twin (`REMINDER_NAG_LAST`, `QUOTA_NAG_LAST`) is its
        // twin here: only its registered buttons differ (no "→ Next period").
        switch NotificationCategory.twin(category) {
        case NotificationCategory.taskSummary:
            return try await performSummary(
                action: action, customDueAt: customDueAt, api: api, dismissAfterSweep: dismissAfterSweep
            )

        case NotificationCategory.slotReminder:
            switch action {
            case .bodyTap:
                if let slotId = userInfo[SlotReminderKey.slotId] as? Int { return .openSlot(slotId: slotId) }
                return .openDashboard
            case .button(NotificationAction.completeAll):
                let slotId = userInfo[SlotReminderKey.slotId] as? Int ?? -1
                // Its prompts are only considered (no progress), but the batch
                // carries them, so it says where it came from.
                let result = try await api.completeSlotReminders(
                    slotId: slotId, didKeys: [], source: ProgressSource.forNotificationActions
                )
                return slotOutcome(result)
            case .button:
                return .ignored
            }

        case NotificationCategory.reminderNag:
            guard let taskId = userInfo["taskId"] as? Int else { return .missingTaskId }
            switch action {
            case .bodyTap:
                return .openTask(taskId: taskId)
            case .button(NotificationAction.done):
                // No day, no call: a plain done is exactly the stale advance
                // the day guard exists to prevent. Every REMINDER_NAG push
                // carries one.
                guard let day = userInfo[ReminderNagKey.day] as? String, !day.isEmpty else { return .ignored }
                let considered = try await api.markDone(taskId: taskId, day: day)
                return .reminderConsidered(taskId: taskId, considered: considered)
            case .button(NotificationAction.moveNextPeriod):
                return try await moveToNextPeriod(ids: [taskId], promptKeys: [], api: api, now: now, slots: slots, day: day)
            case .button:
                return .ignored
            }

        case NotificationCategory.quotaNag:
            if action == .button(NotificationAction.moveNextPeriod) {
                guard let key = (userInfo[QuotaNagKey.promptKey] as? String).flatMap({ $0.isEmpty ? nil : $0 }) else {
                    return .ignored
                }
                return try await moveToNextPeriod(ids: [], promptKeys: [key], api: api, now: now, slots: slots, day: day)
            }
            return try await performQuotaNag(action: action, userInfo: userInfo, api: api)

        default:
            // Before the taskId guard: the deadlines nag is about a page, not
            // a task. A build without this case ends at `.missingTaskId`, so
            // the app just comes forward where it was.
            if userInfo["kind"] as? String == deadlinesKind {
                return action == .bodyTap ? .openDeadlines : .ignored
            }
            guard let taskId = userInfo["taskId"] as? Int else { return .missingTaskId }
            return try await performTask(
                taskId: taskId,
                action: action,
                customDueAt: customDueAt,
                // A single-task period button (2026-11-18): where it sends
                // this task, worked out now.
                periodTarget: { identifier in
                    TaskNotificationList.singleTarget(
                        for: identifier, dueAtISO: userInfo["dueAt"] as? String, now: now, slots: slots
                    )
                },
                api: api,
                dismissAfterSweep: dismissAfterSweep
            )
        }
    }

    /// The named quota-prompt push: Considered and Did it, by `prompt_key`.
    ///
    /// No key, no call: both routes take keys only (an empty list is a silent
    /// no-op in `APIClient`, which would look handled). A body tap without a
    /// key falls back to the quota by `taskId`, as a build without this case
    /// would open it.
    private static func performQuotaNag(
        action: Action,
        userInfo: [AnyHashable: Any],
        api: NotificationActionAPI
    ) async throws -> Outcome {
        let promptKey = (userInfo[QuotaNagKey.promptKey] as? String).flatMap { $0.isEmpty ? nil : $0 }
        switch action {
        case .bodyTap:
            if let promptKey { return .openPrompt(promptKey: promptKey) }
            guard let taskId = userInfo["taskId"] as? Int else { return .missingTaskId }
            return .openTask(taskId: taskId)
        case .button(NotificationAction.considered):
            guard let promptKey else { return .ignored }
            do {
                // No `source`: a consider logs no progress (`promptAction`).
                _ = try await api.considerPrompts(keys: [promptKey])
            } catch APIError.serverError(statusCode: 400) {
                // Another day's key: nothing to consider. Quiet.
            }
            return .promptConsidered(promptKey: promptKey)
        case .button(NotificationAction.didIt):
            guard let promptKey else { return .ignored }
            do {
                _ = try await api.didPrompts(keys: [promptKey], source: ProgressSource.forNotificationActions)
            } catch APIError.serverError(statusCode: 400) {
                return .promptDidStale(promptKey: promptKey)
            }
            return .promptDid(promptKey: promptKey)
        case .button:
            return .ignored
        }
    }

    /// "→ Next period" on a named push: its one reminder or prompt to the
    /// first unfinished period after its own, for today only
    /// (`NagChecklist.firstPeriod`, the checklists' rule; Trent, 2026-12-27).
    /// The push carries neither its period nor what waits in the others, so
    /// the day is read from `GET /api/reminders` first, on every press. A
    /// failed read throws, as any failed call does, and moves nothing: never
    /// a guess at the period. One already in the day's last period sends
    /// nothing (`.noPeriodLeft`: "Only up to the last period", 2026-12-10);
    /// one not waiting in any period, opened or not (handled elsewhere,
    /// another day's key), sends nothing either, quietly (`.nothingToMove`):
    /// the server would only refuse it. One now in Anytime throws.
    /// (restates RULE RM-MOVE-NEXT, home: src/lib/reminder-move.ts)
    private static func moveToNextPeriod(
        ids: [Int], promptKeys: [String], api: NotificationActionAPI, now: Date, slots: [TimeSlotDTO], day: OpenTaskDay
    ) async throws -> Outcome {
        guard let last = NagChecklist.lastPeriod(slots: slots, day: day) else { return .ignored }
        let groups = try await api.fetchReminderGroups()
        let keys = ids.map(NagChecklist.reminderKey) + promptKeys
        // Every group, opened or not: an item moved on to a period still to
        // open is still waiting, and goes on from there.
        let holding = groups.filter { group in
            PeriodChecklist.items(group).contains { keys.contains($0.checklistKey) }
        }
        if holding.isEmpty { return .nothingToMove }
        let own = holding.compactMap(\.slot)
        // Waiting, but in Anytime since the push: no period to go on from.
        // The user pressed a button that can't act, so it fails out loud.
        if own.isEmpty { throw MoveError.inAnytime }
        guard let target = NagChecklist.firstPeriod(
            after: own, slots: slots, unfinished: NagChecklist.UnfinishedPeriods(groups), now: now, day: day
        ) else { return .noPeriodLeft(label: last.label) }
        _ = try await api.moveForToday(ids: ids, promptKeys: promptKeys, slotId: target.id)
        return .movedForToday(label: target.label)
    }

    /// Summary notifications: bulk actions only, never `include_task_ids`.
    private static func performSummary(
        action: Action,
        customDueAt: String?,
        api: NotificationActionAPI,
        dismissAfterSweep: (APIClient.BulkSnoozeResult) async -> Void
    ) async throws -> Outcome {
        let result: APIClient.BulkSnoozeResult
        switch action {
        case .bodyTap:
            return .openDashboard
        case .button(NotificationAction.snoozeAll1hr):
            result = try await api.snoozeOverdue(deltaMinutes: 60, includeTaskId: nil)
        case .button(NotificationAction.snoozeAllCustom):
            guard let customDueAt else { return .ignored }
            result = try await api.snoozeOverdue(until: customDueAt, includeTaskId: nil)
        case .button(let identifier):
            guard let slot = NotificationAction.parseSnoozeAllSlot(identifier) else { return .ignored }
            result = try await api.snoozeOverdue(slot: slot, includeTaskId: nil)
        }
        await dismissAfterSweep(result)
        return .swept(result)
    }

    /// Task notifications: the task's own actions, and bulk snoozes that
    /// include it.
    private static func performTask(
        taskId: Int,
        action: Action,
        customDueAt: String?,
        periodTarget: (String) -> Date?,
        api: NotificationActionAPI,
        dismissAfterSweep: (APIClient.BulkSnoozeResult) async -> Void
    ) async throws -> Outcome {
        let result: APIClient.BulkSnoozeResult
        switch action {
        case .bodyTap:
            return .openTask(taskId: taskId)
        case .button(NotificationAction.done):
            try await api.markDone(taskId: taskId)
            return .taskUpdated(taskId: taskId)
        case .button(NotificationAction.delete):
            try await api.deleteTask(taskId: taskId)
            return .taskUpdated(taskId: taskId)
        case .button(NotificationAction.snooze1hr):
            try await api.snoozeNextHour(taskId: taskId)
            return .taskUpdated(taskId: taskId)
        case .button(NotificationAction.snoozeCustom):
            guard let customDueAt else { return .ignored }
            try await api.snoozeTo(taskId: taskId, dueAt: customDueAt)
            return .taskUpdated(taskId: taskId)
        case .button(NotificationAction.snoozeAll1hr):
            result = try await api.snoozeOverdue(deltaMinutes: 60, includeTaskId: taskId)
        case .button(NotificationAction.snoozeAllCustom):
            guard let customDueAt else { return .ignored }
            result = try await api.snoozeOverdue(until: customDueAt, includeTaskId: taskId)
        case .button(let identifier)
            where identifier == NotificationAction.snoozeNextPeriod
            || NotificationAction.parseSnoozeSlot(identifier) != nil:
            // This task alone, to the next period or a named one: one PATCH,
            // one undo entry (the grid's own single-task call). No cached
            // period, or one that is gone: nothing to send.
            guard let target = periodTarget(identifier) else { return .ignored }
            try await api.snoozeTo(taskId: taskId, dueAt: DateHelpers.formatISO(target))
            return .taskUpdated(taskId: taskId)
        case .button(let identifier):
            guard let slot = NotificationAction.parseSnoozeAllSlot(identifier) else { return .ignored }
            result = try await api.snoozeOverdue(slot: slot, includeTaskId: taskId)
        }
        await dismissAfterSweep(result)
        return .swept(result)
    }
}

extension NotificationActionRunner.Outcome {
    /// Whether the action changed something on the server — Done, Delete, a
    /// snooze or a sweep, a consider, a Did it, a move, a "Complete all"
    /// that completed something. (A quota-prompt Considered can't tell a
    /// success from another day's key, so it counts; a reminder Considered
    /// the server answered `considered: false` for, and a stale Did it, do
    /// not.) After such an action the
    /// device asks the server which of its delivered banners no longer stand
    /// (`reconcileDeliveredBanners`, 2026-12-08): handling one notification
    /// can leave ANOTHER one stale (a period it emptied), and the silent
    /// `dismiss` push that would otherwise trigger the reconcile is budgeted
    /// by iOS and often never arrives. A body tap opens the app, which clears
    /// banners itself; nothing sent, nothing to reconcile.
    ///
    /// An exhaustive switch on purpose: a new outcome has to choose.
    var changedServerState: Bool {
        switch self {
        case .taskUpdated, .swept, .promptConsidered, .promptDid, .movedForToday:
            return true
        case .slotCompleted(let affected):
            return affected > 0
        case .reminderConsidered(_, let considered):
            return considered
        case .slotLeftForYou, .promptDidStale, .ignored, .missingTaskId, .noPeriodLeft, .nothingToMove, .openPrompt,
             .openSlot, .openDashboard,
             .openTask, .openDeadlines:
            return false
        }
    }

    /// Whether the device reconciles its delivered banners after this
    /// outcome: whenever something changed, and after a Consider all that
    /// found only High and Urgent reminders waiting (`slotLeftForYou`) —
    /// nothing changed, but the period banner it was pressed on is stale.
    var needsReconcile: Bool {
        if case .slotLeftForYou = self { return true }
        return changedServerState
    }
}

extension NotificationActionRunner {
    /// A period's Consider all, as an outcome: what the server acted on, or
    /// — nothing sent while High or Urgent reminders stay (RULE
    /// REM-BULK-SKIPS-HIGH) — `slotLeftForYou`, which is no failure.
    static func slotOutcome(_ result: BulkConsider.SlotSweepResult) -> Outcome {
        if result.affected == 0, !result.stays.isEmpty { return .slotLeftForYou }
        return .slotCompleted(affected: result.affected)
    }
}

/// The server calls a notification action can make — `APIClient`'s own
/// methods, behind a protocol so `NotificationActionRunnerTests` can record
/// them with a stub instead of hitting the network.
protocol NotificationActionAPI {
    func markDone(taskId: Int) async throws
    /// `done` for one OpenTask `day` (the named reminder push); returns the
    /// server's `considered`.
    func markDone(taskId: Int, day: String?) async throws -> Bool
    func deleteTask(taskId: Int) async throws
    func snoozeNextHour(taskId: Int) async throws
    func snoozeTo(taskId: Int, dueAt: String) async throws
    func snoozeOverdue(deltaMinutes: Int, includeTaskId: Int?) async throws -> APIClient.BulkSnoozeResult
    func snoozeOverdue(until: String, includeTaskId: Int?) async throws -> APIClient.BulkSnoozeResult
    func snoozeOverdue(slot: String, includeTaskId: Int?) async throws -> APIClient.BulkSnoozeResult
    func completeSlotReminders(slotId: Int, didKeys: Set<String>, source: ProgressSource?) async throws -> BulkConsider.SlotSweepResult
    /// `POST /api/quota-prompts/consider` (the named quota-prompt push).
    func considerPrompts(keys: [String]) async throws -> APIClient.PromptActionResult
    /// `POST /api/quota-prompts/did` (the named quota-prompt push).
    func didPrompts(keys: [String], source: ProgressSource?) async throws -> APIClient.PromptActionResult
    /// `POST /api/reminders/move` (the pushes' "→ Next period", 2026-11-21).
    func moveForToday(ids: [Int], promptKeys: [String], slotId: Int) async throws -> APIClient.MoveResult
    /// Today's period groups from `GET /api/reminders`: where a named push's
    /// item waits and which periods are unfinished, for "→ Next period".
    func fetchReminderGroups() async throws -> [ReminderGroupDTO]
}

/// The three sweep requirements are spelled out because `APIClient`'s own
/// methods take a trailing `notify:` (a defaulted parameter does not satisfy a
/// protocol requirement). A notification action never passes it: the server's
/// feedback push is how a sweep run from a notification reports what it left.
extension APIClient: NotificationActionAPI {
    func snoozeOverdue(deltaMinutes: Int, includeTaskId: Int?) async throws -> BulkSnoozeResult {
        try await snoozeOverdue(deltaMinutes: deltaMinutes, includeTaskId: includeTaskId, notify: nil)
    }

    func snoozeOverdue(until: String, includeTaskId: Int?) async throws -> BulkSnoozeResult {
        try await snoozeOverdue(until: until, includeTaskId: includeTaskId, notify: nil)
    }

    func snoozeOverdue(slot: String, includeTaskId: Int?) async throws -> BulkSnoozeResult {
        try await snoozeOverdue(slot: slot, includeTaskId: includeTaskId, notify: nil)
    }

    /// The banner button's Consider all: nothing ticked (there is no list),
    /// so High and Urgent reminders stay (RULE REM-BULK-SKIPS-HIGH).
    func completeSlotReminders(slotId: Int, didKeys: Set<String>, source: ProgressSource?) async throws -> BulkConsider.SlotSweepResult {
        try await completeSlotReminders(slotId: slotId, didKeys: didKeys, ticked: [], source: source)
    }
}
