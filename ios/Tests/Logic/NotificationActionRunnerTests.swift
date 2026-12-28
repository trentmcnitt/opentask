import XCTest

/// Which server call each notification action makes (`NotificationActionRunner`,
/// shared by the phone, Mac and Watch delegates and the content extension).
/// The key assertions: a summary's sweeps never send `include_task_ids`, a
/// task's always include its own task, a custom snooze with no picked time
/// sends nothing, and the post-sweep dismissal runs only after a sweep that
/// succeeded.
final class NotificationActionRunnerTests: XCTestCase {

    // MARK: - Stub

    private enum Call: Equatable {
        case markDone(Int)
        case markDoneOnDay(Int, String?)
        case deleteTask(Int)
        case snoozeNextHour(Int)
        case snoozeTo(Int, String)
        case snoozeDelta(Int, Int?)
        case snoozeUntil(String, Int?)
        case snoozeSlot(String, Int?)
        case completeSlot(Int, Set<String>, ProgressSource?)
        case considerPrompts([String])
        case didPrompts([String], ProgressSource?)
        case move([Int], [String], Int)
        case fetchGroups
    }

    private struct StubError: Error {}

    private final class StubAPI: NotificationActionAPI {
        var calls: [Call] = []
        var shouldThrow = false
        var sweepResult = APIClient.BulkSnoozeResult(
            tasksAffected: 3, skippedOnPriority: 1, skippedHigh: 1, snoozedHigh: 0
        )
        var slotAffected = 2
        /// The High and Urgent reminders the sweep left (RULE REM-BULK-SKIPS-HIGH).
        var slotStays = BulkConsider.Stays()
        /// The server's `considered` for a `done` with `day`.
        var considered = true
        /// What the prompt routes throw, when set (e.g. the 400 for another
        /// day's key, `APIError.serverError(statusCode: 400)`).
        var promptError: Error?

        private func record(_ call: Call) throws {
            calls.append(call)
            if shouldThrow { throw StubError() }
        }

        func considerPrompts(keys: [String]) async throws -> APIClient.PromptActionResult {
            try record(.considerPrompts(keys))
            if let promptError { throw promptError }
            return APIClient.PromptActionResult(considered: keys.count, did: 0, tasks: [])
        }

        func didPrompts(keys: [String], source: ProgressSource?) async throws -> APIClient.PromptActionResult {
            try record(.didPrompts(keys, source))
            if let promptError { throw promptError }
            return APIClient.PromptActionResult(considered: keys.count, did: keys.count, tasks: [])
        }

        func markDone(taskId: Int) async throws { try record(.markDone(taskId)) }
        func markDone(taskId: Int, day: String?) async throws -> Bool {
            try record(.markDoneOnDay(taskId, day))
            return considered
        }
        func deleteTask(taskId: Int) async throws { try record(.deleteTask(taskId)) }
        func snoozeNextHour(taskId: Int) async throws { try record(.snoozeNextHour(taskId)) }
        func snoozeTo(taskId: Int, dueAt: String) async throws { try record(.snoozeTo(taskId, dueAt)) }

        func snoozeOverdue(deltaMinutes: Int, includeTaskId: Int?) async throws -> APIClient.BulkSnoozeResult {
            try record(.snoozeDelta(deltaMinutes, includeTaskId))
            return sweepResult
        }

        func snoozeOverdue(until: String, includeTaskId: Int?) async throws -> APIClient.BulkSnoozeResult {
            try record(.snoozeUntil(until, includeTaskId))
            return sweepResult
        }

        func snoozeOverdue(slot: String, includeTaskId: Int?) async throws -> APIClient.BulkSnoozeResult {
            try record(.snoozeSlot(slot, includeTaskId))
            return sweepResult
        }

        func completeSlotReminders(
            slotId: Int, didKeys: Set<String>, source: ProgressSource?
        ) async throws -> BulkConsider.SlotSweepResult {
            try record(.completeSlot(slotId, didKeys, source))
            return BulkConsider.SlotSweepResult(affected: slotAffected, stays: slotStays)
        }

        func moveForToday(ids: [Int], promptKeys: [String], slotId: Int) async throws -> APIClient.MoveResult {
            try record(.move(ids, promptKeys, slotId))
            return APIClient.MoveResult(moved: ids, movedPrompts: promptKeys, slotId: slotId, slotLabel: "")
        }

        /// Today's groups, which "→ Next period" reads on every press.
        var groups: [ReminderGroupDTO] = []
        func fetchReminderGroups() async throws -> [ReminderGroupDTO] {
            try record(.fetchGroups)
            return groups
        }
    }

    private var api: StubAPI!
    private var dismissed: [APIClient.BulkSnoozeResult] = []

    override func setUp() {
        super.setUp()
        api = StubAPI()
        dismissed = []
    }

    private func run(
        _ category: String,
        _ action: NotificationActionRunner.Action,
        userInfo: [AnyHashable: Any] = [:],
        customDueAt: String? = nil,
        now: Date = Date(),
        slots: [TimeSlotDTO] = [],
        day: OpenTaskDay = OpenTaskDay(dayStart: "03:00", timeZone: .current)
    ) async throws -> NotificationActionRunner.Outcome {
        try await NotificationActionRunner.perform(
            category: category,
            action: action,
            userInfo: userInfo,
            customDueAt: customDueAt,
            api: api,
            now: now,
            slots: slots,
            day: day,
            dismissAfterSweep: { self.dismissed.append($0) }
        )
    }

    private let summary = NotificationCategory.taskSummary
    private let slot = NotificationCategory.slotReminder
    private let task = NotificationCategory.taskReminder
    private let taskInfo: [AnyHashable: Any] = ["taskId": 42, "priority": 1]
    private let customTime = "2026-09-29T20:00:00Z"

    // MARK: - Summary (bulk only, never include_task_ids)

    func testSummaryAllPlusHourSweepsWithoutIncludingATask() async throws {
        let outcome = try await run(summary, .button(NotificationAction.snoozeAll1hr))
        XCTAssertEqual(api.calls, [.snoozeDelta(60, nil)])
        XCTAssertEqual(outcome, .swept(api.sweepResult))
        XCTAssertEqual(dismissed, [api.sweepResult])
    }

    func testSummarySlotActionSweepsToThatSlot() async throws {
        let next = try await run(summary, .button(NotificationAction.snoozeAllSlotNext))
        let morning = try await run(
            summary, .button(NotificationAction.snoozeAllSlotIdentifier(startTime: "07:00"))
        )
        XCTAssertEqual(api.calls, [.snoozeSlot("next", nil), .snoozeSlot("07:00", nil)])
        XCTAssertEqual(next, .swept(api.sweepResult))
        XCTAssertEqual(morning, .swept(api.sweepResult))
        XCTAssertEqual(dismissed.count, 2)
    }

    func testSummaryCustomTimeSweepsUntilIt() async throws {
        let outcome = try await run(summary, .button(NotificationAction.snoozeAllCustom), customDueAt: customTime)
        XCTAssertEqual(api.calls, [.snoozeUntil(customTime, nil)])
        XCTAssertEqual(outcome, .swept(api.sweepResult))
    }

    /// The app delegates pass no time: the custom snoozes are the content
    /// extension's, which makes the call itself.
    func testSummaryCustomWithoutATimeSendsNothing() async throws {
        let outcome = try await run(summary, .button(NotificationAction.snoozeAllCustom))
        XCTAssertEqual(api.calls, [])
        XCTAssertEqual(outcome, .ignored)
        XCTAssertEqual(dismissed, [])
    }

    func testSummaryBodyTapOpensTheDashboard() async throws {
        let outcome = try await run(summary, .bodyTap)
        XCTAssertEqual(outcome, .openDashboard)
        XCTAssertEqual(api.calls, [])
    }

    /// A summary has no single task, so a task-only button is not its to run.
    func testSummaryIgnoresTaskActions() async throws {
        let done = try await run(summary, .button(NotificationAction.done), userInfo: taskInfo)
        let plusHour = try await run(summary, .button(NotificationAction.snooze1hr), userInfo: taskInfo)
        XCTAssertEqual(done, .ignored)
        XCTAssertEqual(plusHour, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    // MARK: - Slot reminders

    func testSlotCompleteAllCompletesThePayloadsSlot() async throws {
        let outcome = try await run(
            slot, .button(NotificationAction.completeAll), userInfo: [SlotReminderKey.slotId: 7]
        )
        // `.mac`: this bundle is a macOS one, and a Mac notification says so.
        XCTAssertEqual(api.calls, [.completeSlot(7, [], .mac)])
        XCTAssertEqual(outcome, .slotCompleted(affected: 2))
        XCTAssertEqual(dismissed, [])
    }

    /// The un-slotted ("Anytime") group, and a payload missing the key.
    func testSlotCompleteAllWithoutASlotIdUsesAnytime() async throws {
        _ = try await run(slot, .button(NotificationAction.completeAll))
        XCTAssertEqual(api.calls, [.completeSlot(-1, [], .mac)])
    }

    func testSlotCompleteAllReportsZeroSoTheBannerCanStay() async throws {
        api.slotAffected = 0
        let outcome = try await run(slot, .button(NotificationAction.completeAll), userInfo: [SlotReminderKey.slotId: 7])
        XCTAssertEqual(outcome, .slotCompleted(affected: 0))
        XCTAssertFalse(outcome.needsReconcile)
    }

    // MARK: - REM-BULK-SKIPS-HIGH: a Consider all with only High and Urgent waiting

    /// Nothing sent, nothing changed — and no failure: the period banner is
    /// stale (the period counts None and Low only), so the reconcile runs.
    func testSlotCompleteAllWithOnlyHighLeftIsNoFailureAndReconciles() async throws {
        api.slotAffected = 0
        api.slotStays = BulkConsider.Stays(urgent: 1, high: 1)
        let outcome = try await run(slot, .button(NotificationAction.completeAll), userInfo: [SlotReminderKey.slotId: 7])
        XCTAssertEqual(outcome, .slotLeftForYou)
        XCTAssertFalse(outcome.changedServerState, "nothing changed on the server")
        XCTAssertTrue(outcome.needsReconcile, "the banner is stale: the reconcile takes it")
    }

    func testSlotOutcomeDecision() {
        let none = BulkConsider.Stays()
        let high = BulkConsider.Stays(urgent: 0, high: 2)
        XCTAssertEqual(NotificationActionRunner.slotOutcome(.init(affected: 3, stays: none)), .slotCompleted(affected: 3))
        XCTAssertEqual(NotificationActionRunner.slotOutcome(.init(affected: 3, stays: high)), .slotCompleted(affected: 3))
        XCTAssertEqual(NotificationActionRunner.slotOutcome(.init(affected: 0, stays: none)), .slotCompleted(affected: 0))
        XCTAssertEqual(NotificationActionRunner.slotOutcome(.init(affected: 0, stays: high)), .slotLeftForYou)
    }

    /// A period push opens the dashboard paged to its period (`/?slot=<id>`,
    /// 2026-11-09); one without a slot id, the dashboard as it opens.
    func testSlotBodyTapOpensItsPeriodAndOtherButtonsDoNothing() async throws {
        let body = try await run(slot, .bodyTap, userInfo: [SlotReminderKey.slotId: 7])
        let noId = try await run(slot, .bodyTap)
        let checked = try await run(slot, .button(NotificationAction.completeChecked))
        let sweep = try await run(slot, .button(NotificationAction.snoozeAll1hr))
        XCTAssertEqual(body, .openSlot(slotId: 7))
        XCTAssertEqual(DeepLinkRouter.notificationSlotPath(slotId: 7), "/?slot=7")
        XCTAssertEqual(noId, .openDashboard)
        XCTAssertEqual(checked, .ignored)
        XCTAssertEqual(sweep, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    // MARK: - Task notifications (sweeps include the task)

    func testTaskDoneAndPlusHourActOnTheTask() async throws {
        let done = try await run(task, .button(NotificationAction.done), userInfo: taskInfo)
        let plusHour = try await run(task, .button(NotificationAction.snooze1hr), userInfo: taskInfo)
        XCTAssertEqual(api.calls, [.markDone(42), .snoozeNextHour(42)])
        XCTAssertEqual(done, .taskUpdated(taskId: 42))
        XCTAssertEqual(plusHour, .taskUpdated(taskId: 42))
        XCTAssertEqual(dismissed, [])
    }

    // MARK: - The single-task "Next period" (2026-11-18)

    private let periods = [
        TimeSlotDTO(id: 1, label: "Morning", startTime: "09:00"),
        TimeSlotDTO(id: 2, label: "Midday", startTime: "12:00"),
        TimeSlotDTO(id: 3, label: "Evening", startTime: "20:30"),
    ]

    /// Local wall-clock time on 2026-01-15 (+ `day` days).
    private func local(_ hour: Int, _ minute: Int = 0, day: Int = 0) -> Date {
        var c = DateComponents()
        c.year = 2026
        c.month = 1
        c.day = 15 + day
        c.hour = hour
        c.minute = minute
        return Calendar.current.date(from: c)!
    }

    /// An overdue task (every task banner's case) goes to the first period
    /// after NOW: one PATCH of this task alone, no sweep, no other call.
    func testTaskNextPeriodMovesJustTheTaskToTheNextPeriodAfterNow() async throws {
        var info = taskInfo
        info["dueAt"] = DateHelpers.formatISO(local(8))
        let outcome = try await run(
            task, .button(NotificationAction.snoozeNextPeriod), userInfo: info,
            now: local(10, 20), slots: periods
        )
        XCTAssertEqual(api.calls, [.snoozeTo(42, DateHelpers.formatISO(local(12)))])
        XCTAssertEqual(outcome, .taskUpdated(taskId: 42))
        XCTAssertEqual(dismissed, [])
    }

    /// The widget's ⏭ rule: a task whose own time is still ahead counts from
    /// it; past the day's last period it is tomorrow's first; a period that
    /// starts exactly now is not "next".
    func testTaskNextPeriodCountsFromTheLaterOfNowAndTheTasksTime() async throws {
        var ahead = taskInfo
        ahead["dueAt"] = DateHelpers.formatISO(local(13))
        _ = try await run(
            task, .button(NotificationAction.snoozeNextPeriod), userInfo: ahead,
            now: local(10, 20), slots: periods
        )
        _ = try await run(
            task, .button(NotificationAction.snoozeNextPeriod), userInfo: taskInfo,
            now: local(21), slots: periods
        )
        _ = try await run(
            task, .button(NotificationAction.snoozeNextPeriod), userInfo: taskInfo,
            now: local(12), slots: periods
        )
        XCTAssertEqual(api.calls, [
            .snoozeTo(42, DateHelpers.formatISO(local(20, 30))),
            .snoozeTo(42, DateHelpers.formatISO(local(9, day: 1))),
            .snoozeTo(42, DateHelpers.formatISO(local(20, 30))),
        ])
    }

    /// A named single-task period (`SNOOZE_SLOT:<HH:MM>`) lands on that
    /// period's next start: this task alone. (The long-press's own period
    /// rows act on its checked set instead — `OverdueChecklist`.)
    func testTaskNamedPeriodMovesJustTheTaskToThatPeriodsNextStart() async throws {
        _ = try await run(
            task, .button(NotificationAction.snoozeSlotIdentifier(startTime: "20:30")), userInfo: taskInfo,
            now: local(10, 20), slots: periods
        )
        // Morning has started today: its next start is tomorrow's.
        _ = try await run(
            task, .button(NotificationAction.snoozeSlotIdentifier(startTime: "09:00")), userInfo: taskInfo,
            now: local(10, 20), slots: periods
        )
        // A period that no longer exists: nothing sent.
        let gone = try await run(
            task, .button(NotificationAction.snoozeSlotIdentifier(startTime: "05:00")), userInfo: taskInfo,
            now: local(10, 20), slots: periods
        )
        XCTAssertEqual(api.calls, [
            .snoozeTo(42, DateHelpers.formatISO(local(20, 30))),
            .snoozeTo(42, DateHelpers.formatISO(local(9, day: 1))),
        ])
        XCTAssertEqual(gone, .ignored)
        XCTAssertEqual(dismissed, [])
    }

    // MARK: - The rows themselves (`TaskNotificationList`)

    private func ids(_ rows: [TaskNotificationList.Row]) -> [String] { rows.map(\.identifier) }
    private func titles(_ rows: [TaskNotificationList.Row]) -> [String] { rows.map(\.title) }
    private func clock(_ date: Date) -> String { DateHelpers.formatShortTime(date) }

    /// Where no custom view runs (a banner, the Watch, the Mac): four rows,
    /// three for this task and the one bulk row; no period rows without periods.
    func testRegisteredListIsDoneNextPeriodPlusHourAndAllNext() {
        XCTAssertEqual(titles(TaskNotificationList.registered(hasSlots: true)), [
            "Done", "Next period", "+1hr", "All \u{2192} Next period",
        ])
        XCTAssertEqual(ids(TaskNotificationList.registered(hasSlots: true)), [
            NotificationAction.done, NotificationAction.snoozeNextPeriod, NotificationAction.snooze1hr,
            NotificationAction.snoozeAllSlotNext,
        ])
        XCTAssertEqual(titles(TaskNotificationList.registered(hasSlots: false)), ["Done", "+1hr"])
    }

    /// The overdue checklist's Cancel (TNC-8) is the content extension's own:
    /// any handler that is sent it anyway sends nothing.
    func testCancelSendsNothingAnywhere() async throws {
        let onTask = try await run(task, .button(NotificationAction.cancel), userInfo: taskInfo)
        let onSummary = try await run(summary, .button(NotificationAction.cancel))
        XCTAssertEqual(onTask, .ignored)
        XCTAssertEqual(onSummary, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    /// No cached period: nothing to move it to, nothing sent.
    func testTaskNextPeriodWithoutPeriodsSendsNothing() async throws {
        let outcome = try await run(task, .button(NotificationAction.snoozeNextPeriod), userInfo: taskInfo)
        XCTAssertEqual(outcome, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    /// A summary has no task of its own: the single-task action means nothing there.
    func testSummaryIgnoresTheSingleTaskNextPeriod() async throws {
        let outcome = try await run(
            summary, .button(NotificationAction.snoozeNextPeriod), now: local(10, 20), slots: periods
        )
        XCTAssertEqual(outcome, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    // MARK: - TASK_ADDED (the "AI finished" notification)

    func testTaskAddedDoneAndDeleteActOnTheTask() async throws {
        let added = NotificationCategory.taskAdded
        let done = try await run(added, .button(NotificationAction.done), userInfo: taskInfo)
        let delete = try await run(added, .button(NotificationAction.delete), userInfo: taskInfo)
        XCTAssertEqual(api.calls, [.markDone(42), .deleteTask(42)])
        XCTAssertEqual(done, .taskUpdated(taskId: 42))
        XCTAssertEqual(delete, .taskUpdated(taskId: 42))
        XCTAssertEqual(dismissed, [])
    }

    func testTaskAddedBodyTapOpensTheTask() async throws {
        let outcome = try await run(NotificationCategory.taskAdded, .bodyTap, userInfo: taskInfo)
        XCTAssertEqual(outcome, .openTask(taskId: 42))
        XCTAssertEqual(api.calls, [])
    }

    func testTaskAddedWithoutTaskIdSendsNothing() async throws {
        let outcome = try await run(NotificationCategory.taskAdded, .button(NotificationAction.delete))
        XCTAssertEqual(outcome, .missingTaskId)
        XCTAssertEqual(api.calls, [])
    }

    func testDeleteFailurePropagates() async throws {
        api.shouldThrow = true
        do {
            _ = try await run(NotificationCategory.taskAdded, .button(NotificationAction.delete), userInfo: taskInfo)
            XCTFail("expected the delete to throw")
        } catch {}
        XCTAssertEqual(api.calls, [.deleteTask(42)])
    }

    func testTaskSweepsIncludeTheTask() async throws {
        _ = try await run(task, .button(NotificationAction.snoozeAll1hr), userInfo: taskInfo)
        _ = try await run(task, .button(NotificationAction.snoozeAllSlotNext), userInfo: taskInfo)
        _ = try await run(task, .button(NotificationAction.snoozeAllCustom), userInfo: taskInfo, customDueAt: customTime)
        XCTAssertEqual(api.calls, [
            .snoozeDelta(60, 42),
            .snoozeSlot("next", 42),
            .snoozeUntil(customTime, 42),
        ])
        XCTAssertEqual(dismissed.count, 3)
    }

    func testTaskCustomSnoozeMovesJustTheTask() async throws {
        let outcome = try await run(task, .button(NotificationAction.snoozeCustom), userInfo: taskInfo, customDueAt: customTime)
        XCTAssertEqual(api.calls, [.snoozeTo(42, customTime)])
        XCTAssertEqual(outcome, .taskUpdated(taskId: 42))
    }

    func testTaskCustomWithoutATimeSendsNothing() async throws {
        let single = try await run(task, .button(NotificationAction.snoozeCustom), userInfo: taskInfo)
        let all = try await run(task, .button(NotificationAction.snoozeAllCustom), userInfo: taskInfo)
        XCTAssertEqual(single, .ignored)
        XCTAssertEqual(all, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    func testTaskBodyTapOpensTheTask() async throws {
        let outcome = try await run(task, .bodyTap, userInfo: taskInfo)
        XCTAssertEqual(outcome, .openTask(taskId: 42))
        XCTAssertEqual(api.calls, [])
    }

    func testTaskWithoutATaskIdSendsNothing() async throws {
        let done = try await run(task, .button(NotificationAction.done))
        let body = try await run(task, .bodyTap)
        XCTAssertEqual(done, .missingTaskId)
        XCTAssertEqual(body, .missingTaskId)
        XCTAssertEqual(api.calls, [])
    }

    /// A category this build doesn't know is treated as a task push, as the
    /// delegates always did.
    func testUnknownCategoryIsATaskNotification() async throws {
        let outcome = try await run("SOMETHING_NEW", .button(NotificationAction.done), userInfo: taskInfo)
        XCTAssertEqual(outcome, .taskUpdated(taskId: 42))
    }

    // MARK: - The deadlines-page nag (2026-10-22)

    /// No category (an empty identifier on the device), `kind: "deadlines"`,
    /// no `taskId`: the body tap opens the deadlines page and calls nothing.
    func testDeadlinesNagBodyTapOpensTheDeadlinesPage() async throws {
        let outcome = try await run("", .bodyTap, userInfo: ["kind": "deadlines"])
        XCTAssertEqual(outcome, .openDeadlines)
        XCTAssertEqual(api.calls, [])
        XCTAssertEqual(NotificationActionRunner.deadlinesKind, "deadlines")
    }

    /// It has no buttons; one that somehow arrives does nothing.
    func testDeadlinesNagIgnoresButtons() async throws {
        let outcome = try await run("", .button(NotificationAction.done), userInfo: ["kind": "deadlines"])
        XCTAssertEqual(outcome, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    /// Since 2026-12-15 the push carries `DEADLINES_NAG` (the content
    /// extension's read-only list, RULE DUE-LONGPRESS). The runner routes it
    /// by its kind in the `default` branch, so the category changes nothing:
    /// the body tap still opens the deadlines page, a button does nothing.
    /// The same branch is what a build that doesn't know the category runs.
    func testDeadlinesNagWithItsCategoryStillOpensTheDeadlinesPage() async throws {
        XCTAssertEqual(NotificationCategory.deadlinesNag, "DEADLINES_NAG")
        XCTAssertEqual(NotificationCategory.twin(NotificationCategory.deadlinesNag), "DEADLINES_NAG")
        let tap = try await run(NotificationCategory.deadlinesNag, .bodyTap, userInfo: ["kind": "deadlines"])
        XCTAssertEqual(tap, .openDeadlines)
        let button = try await run(
            NotificationCategory.deadlinesNag, .button(NotificationAction.done), userInfo: ["kind": "deadlines"]
        )
        XCTAssertEqual(button, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    /// The other kinds without a task (the deadline cap) are unchanged.
    func testOtherTasklessKindsStillSendNothing() async throws {
        let outcome = try await run("", .bodyTap, userInfo: ["kind": "deadline-cap"])
        XCTAssertEqual(outcome, .missingTaskId)
    }

    // MARK: - The named reminder push (REMINDER_NAG, 2026-10-26)

    private let reminder = NotificationCategory.reminderNag
    /// As `buildReminderNagNotification` sends it: no `priority`.
    private let reminderInfo: [AnyHashable: Any] = ["taskId": 42, "reminder_day": "2026-01-15"]

    func testReminderNagIdentifiers() {
        XCTAssertEqual(NotificationCategory.reminderNag, "REMINDER_NAG")
        XCTAssertEqual(ReminderNagKey.day, "reminder_day")
    }

    /// Considered is the DONE identifier, and sends the payload's day.
    func testReminderConsideredSendsTheDay() async throws {
        let outcome = try await run(reminder, .button(NotificationAction.done), userInfo: reminderInfo)
        XCTAssertEqual(api.calls, [.markDoneOnDay(42, "2026-01-15")])
        XCTAssertEqual(outcome, .reminderConsidered(taskId: 42, considered: true))
        XCTAssertEqual(dismissed, [])
    }

    /// Another day's banner, or a reminder considered elsewhere: the server
    /// changed nothing, and that is a success — no throw, nothing else sent.
    func testReminderNotWaitingIsASuccess() async throws {
        api.considered = false
        let outcome = try await run(reminder, .button(NotificationAction.done), userInfo: reminderInfo)
        XCTAssertEqual(api.calls, [.markDoneOnDay(42, "2026-01-15")])
        XCTAssertEqual(outcome, .reminderConsidered(taskId: 42, considered: false))
    }

    /// A real failure still throws, as every other action's does.
    func testReminderConsideredFailurePropagates() async {
        api.shouldThrow = true
        do {
            _ = try await run(reminder, .button(NotificationAction.done), userInfo: reminderInfo)
            XCTFail("expected the API error to propagate")
        } catch {
            XCTAssertTrue(error is StubError)
        }
        XCTAssertEqual(api.calls, [.markDoneOnDay(42, "2026-01-15")])
    }

    /// Without a day there is nothing safe to send: a plain done would
    /// advance whatever occurrence is current.
    func testReminderWithoutADaySendsNothing() async throws {
        let outcome = try await run(reminder, .button(NotificationAction.done), userInfo: ["taskId": 42])
        XCTAssertEqual(outcome, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    func testReminderBodyTapOpensTheTask() async throws {
        let outcome = try await run(reminder, .bodyTap, userInfo: reminderInfo)
        XCTAssertEqual(outcome, .openTask(taskId: 42))
        XCTAssertEqual(api.calls, [])
    }

    /// No snooze, no sweep, no delete on a reminder banner, whatever arrives.
    func testReminderIgnoresEveryOtherButton() async throws {
        for id in [
            NotificationAction.snooze1hr, NotificationAction.snoozeAll1hr, NotificationAction.snoozeAllSlotNext,
            NotificationAction.snoozeNextPeriod, NotificationAction.snoozeSlotIdentifier(startTime: "09:00"),
            NotificationAction.delete, NotificationAction.completeAll,
        ] {
            let outcome = try await run(reminder, .button(id), userInfo: reminderInfo)
            XCTAssertEqual(outcome, .ignored, id)
        }
        XCTAssertEqual(api.calls, [])
        XCTAssertEqual(dismissed, [])
    }

    func testReminderWithoutATaskIdSendsNothing() async throws {
        let outcome = try await run(reminder, .button(NotificationAction.done), userInfo: ["reminder_day": "2026-01-15"])
        XCTAssertEqual(outcome, .missingTaskId)
        XCTAssertEqual(api.calls, [])
    }

    // MARK: - The named quota-prompt push (QUOTA_NAG, Push PR 4b, 2026-10-26)

    private let quota = NotificationCategory.quotaNag
    private let promptKey = "q:42:1:2026-01-15"
    /// As `buildPromptNagNotification` sends it: the quota's id and the
    /// prompt's key, no priority.
    private var quotaInfo: [AnyHashable: Any] { ["taskId": 42, "prompt_key": promptKey] }
    private let staleKey = APIError.serverError(statusCode: 400)

    func testQuotaNagIdentifiers() {
        XCTAssertEqual(NotificationCategory.quotaNag, "QUOTA_NAG")
        XCTAssertEqual(QuotaNagKey.promptKey, "prompt_key")
        XCTAssertEqual(QuotaNagKey.dismissPromptKeys, "promptKeys")
        XCTAssertNotEqual(NotificationAction.considered, NotificationAction.didIt)
        XCTAssertEqual(NotificationActionRunner.staleDidMessage, "That was yesterday's — open OpenTask to log it")
    }

    /// Considered sends the key to /consider — no source, no task id.
    func testPromptConsideredSendsTheKey() async throws {
        let outcome = try await run(quota, .button(NotificationAction.considered), userInfo: quotaInfo)
        XCTAssertEqual(api.calls, [.considerPrompts([promptKey])])
        XCTAssertEqual(outcome, .promptConsidered(promptKey: promptKey))
        XCTAssertEqual(dismissed, [])
    }

    /// Did it sends the key to /did with the device's source. This bundle runs
    /// on macOS, so that is `mac`; the watch build sends `watch` and the
    /// iPhone none (`ProgressSource.forNotificationActions`,
    /// `ProgressSourceTests`).
    func testPromptDidSendsTheKeyAndTheSource() async throws {
        let outcome = try await run(quota, .button(NotificationAction.didIt), userInfo: quotaInfo)
        XCTAssertEqual(ProgressSource.forNotificationActions, .mac)
        XCTAssertEqual(api.calls, [.didPrompts([promptKey], ProgressSource.forNotificationActions)])
        XCTAssertEqual(outcome, .promptDid(promptKey: promptKey))
    }

    /// Considered on another day's key: the server's 400 is nothing to do —
    /// the same quiet outcome as a success, no throw.
    func testPromptConsideredOnAnotherDaysKeyIsQuiet() async throws {
        api.promptError = staleKey
        let outcome = try await run(quota, .button(NotificationAction.considered), userInfo: quotaInfo)
        XCTAssertEqual(api.calls, [.considerPrompts([promptKey])])
        XCTAssertEqual(outcome, .promptConsidered(promptKey: promptKey))
    }

    /// Did it on another day's key: nothing was logged, so its own outcome
    /// (the device says "That was yesterday's"), not a success and not a throw.
    func testPromptDidOnAnotherDaysKeyIsStale() async throws {
        api.promptError = staleKey
        let outcome = try await run(quota, .button(NotificationAction.didIt), userInfo: quotaInfo)
        XCTAssertEqual(api.calls, [.didPrompts([promptKey], ProgressSource.forNotificationActions)])
        XCTAssertEqual(outcome, .promptDidStale(promptKey: promptKey))
    }

    /// Any other failure (a 500, the network, not configured) propagates for
    /// both buttons, as every other action's does.
    func testPromptOtherFailuresPropagate() async {
        for (button, error) in [
            (NotificationAction.considered, APIError.serverError(statusCode: 500)),
            (NotificationAction.didIt, APIError.serverError(statusCode: 500)),
            (NotificationAction.didIt, APIError.serverError(statusCode: 403)),
            (NotificationAction.considered, APIError.notConfigured),
        ] {
            api.promptError = error
            do {
                _ = try await run(quota, .button(button), userInfo: quotaInfo)
                XCTFail("expected \(error) to propagate from \(button)")
            } catch {
                XCTAssertTrue(error is APIError, button)
            }
        }
    }

    /// No key, no call: the routes take keys only.
    func testPromptWithoutAKeySendsNothing() async throws {
        for button in [NotificationAction.considered, NotificationAction.didIt] {
            let none = try await run(quota, .button(button), userInfo: ["taskId": 42])
            let empty = try await run(quota, .button(button), userInfo: ["taskId": 42, "prompt_key": ""])
            XCTAssertEqual(none, .ignored, button)
            XCTAssertEqual(empty, .ignored, button)
        }
        XCTAssertEqual(api.calls, [])
    }

    /// A body tap opens the prompt's row: `/reminders?prompt=<key>`.
    func testPromptBodyTapOpensItsRow() async throws {
        let outcome = try await run(quota, .bodyTap, userInfo: quotaInfo)
        XCTAssertEqual(outcome, .openPrompt(promptKey: promptKey))
        XCTAssertEqual(api.calls, [])
        guard case .openPrompt(let key) = outcome else { return XCTFail("not openPrompt") }
        // The dashboard, which lifts the prompt in its Reminders card (2026-11-09).
        XCTAssertEqual(DeepLinkRouter.notificationPromptPath(promptKey: key), "/?prompt=q:42:1:2026-01-15")
    }

    /// Without a key, a body tap opens the quota by its id, as an older build would.
    func testPromptBodyTapWithoutAKeyOpensTheQuota() async throws {
        let byId = try await run(quota, .bodyTap, userInfo: ["taskId": 42])
        let neither = try await run(quota, .bodyTap, userInfo: [:])
        XCTAssertEqual(byId, .openTask(taskId: 42))
        XCTAssertEqual(neither, .missingTaskId)
    }

    /// No Done, snooze, sweep or delete on a quota-prompt banner.
    func testPromptIgnoresEveryOtherButton() async throws {
        for id in [
            NotificationAction.done, NotificationAction.snooze1hr, NotificationAction.snoozeAll1hr,
            NotificationAction.snoozeAllSlotNext, NotificationAction.snoozeNextPeriod, NotificationAction.delete,
            NotificationAction.completeAll,
        ] {
            let outcome = try await run(quota, .button(id), userInfo: quotaInfo)
            XCTAssertEqual(outcome, .ignored, id)
        }
        XCTAssertEqual(api.calls, [])
        XCTAssertEqual(dismissed, [])
    }

    func testUnknownButtonOnATaskSendsNothing() async throws {
        let outcome = try await run(task, .button("NOT_AN_ACTION"), userInfo: taskInfo)
        XCTAssertEqual(outcome, .ignored)
        XCTAssertEqual(api.calls, [])
    }

    // MARK: - Failures

    /// A failed sweep throws to the caller (haptics, error banner, keep the
    /// extension's notification up) and clears no banners.
    func testAFailedSweepThrowsAndDismissesNothing() async {
        api.shouldThrow = true
        do {
            _ = try await run(task, .button(NotificationAction.snoozeAll1hr), userInfo: taskInfo)
            XCTFail("expected the API error to propagate")
        } catch {
            XCTAssertTrue(error is StubError)
        }
        XCTAssertEqual(api.calls, [.snoozeDelta(60, 42)])
        XCTAssertEqual(dismissed, [])
    }

    func testAFailedCompleteAllThrows() async {
        api.shouldThrow = true
        do {
            _ = try await run(slot, .button(NotificationAction.completeAll), userInfo: [SlotReminderKey.slotId: 7])
            XCTFail("expected the API error to propagate")
        } catch {
            XCTAssertTrue(error is StubError)
        }
    }

    // MARK: - "→ Next period" on the named pushes (2026-11-21, the one-day move)

    private let dayPeriods = [
        TimeSlotDTO(id: 1, label: "Morning", startTime: "09:00"),
        TimeSlotDTO(id: 2, label: "Midday", startTime: "12:00"),
        TimeSlotDTO(id: 3, label: "Bedtime", startTime: "21:00"),
    ]

    private func today(_ hour: Int, _ minute: Int = 0) -> Date {
        Calendar.current.date(bySettingHour: hour, minute: minute, second: 0, of: Date())!
    }

    /// Every press reads the day first (RM-MOVE-NEXT, 2026-12-27): the push
    /// carries neither its period nor what waits in the others.
    func testReminderMovesToTheNextPeriodToOpen() async throws {
        api.groups = [waiting(42, in: dayPeriods[0])]
        let outcome = try await run(
            NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
            userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: today(10, 20), slots: dayPeriods
        )
        XCTAssertEqual(api.calls, [.fetchGroups, .move([42], [], 2)])
        XCTAssertEqual(outcome, .movedForToday(label: "Midday"))
    }

    func testAPromptMovesByItsKey() async throws {
        api.groups = [waitingPrompt("q:7:0:2026-01-15", in: dayPeriods[1])]
        let outcome = try await run(
            NotificationCategory.quotaNag, .button(NotificationAction.moveNextPeriod),
            userInfo: ["taskId": 7, QuotaNagKey.promptKey: "q:7:0:2026-01-15"], now: today(13), slots: dayPeriods
        )
        XCTAssertEqual(api.calls, [.fetchGroups, .move([], ["q:7:0:2026-01-15"], 3)])
        XCTAssertEqual(outcome, .movedForToday(label: "Bedtime"))
    }

    /// Trent, 2026-12-27: "it goes to the next unfinished period". A Morning
    /// item at 13:00, and again after Bedtime opened: Midday while anything
    /// waits there (a prompt alone counts), else on.
    func testTheButtonGoesToAnOpenUnfinishedPeriodFirst() async throws {
        for now in [today(13), today(21, 30)] {
            api.calls = []
            api.groups = [waiting(42, in: dayPeriods[0]), waitingPrompt("q:7:0:2026-01-15", in: dayPeriods[1])]
            let toMidday = try await run(
                NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
                userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: now, slots: dayPeriods
            )
            XCTAssertEqual(api.calls, [.fetchGroups, .move([42], [], 2)])
            XCTAssertEqual(toMidday, .movedForToday(label: "Midday"))
            api.groups = [waiting(42, in: dayPeriods[0])]
            let finished = try await run(
                NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
                userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: now, slots: dayPeriods
            )
            XCTAssertEqual(finished, .movedForToday(label: "Bedtime"))
        }
    }

    // MARK: - After the last period has opened (Trent, 2026-12-10: "Only up to the last period")

    private func waiting(_ reminderId: Int, in slot: TimeSlotDTO) -> ReminderGroupDTO {
        ReminderGroupDTO(
            slot: slot, reminders: [TaskDTO(id: reminderId, title: "Invented reminder", priority: 2, isReminder: true)],
            prompts: []
        )
    }

    private func waitingPrompt(_ key: String, in slot: TimeSlotDTO) -> ReminderGroupDTO {
        let prompt = QuotaPromptDTO(
            promptKey: key, taskId: 7, number: nil, numbers: nil, slotId: slot.id,
            title: "Invented quota", current: 0, target: 3, period: "WEEKLY", stripeColor: nil,
            considered: false, done: false, hasNotes: false
        )
        return ReminderGroupDTO(slot: slot, reminders: [], prompts: [prompt])
    }

    /// A Midday leftover after Bedtime (the last period) opened: into
    /// Bedtime, its period read from the server first.
    func testAfterTheLastPeriodOpensALeftoverMovesIntoIt() async throws {
        api.groups = [waiting(42, in: dayPeriods[1])]
        let outcome = try await run(
            NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
            userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: today(21, 30), slots: dayPeriods
        )
        XCTAssertEqual(api.calls, [.fetchGroups, .move([42], [], 3)])
        XCTAssertEqual(outcome, .movedForToday(label: "Bedtime"))
    }

    func testAfterTheLastPeriodOpensAPromptMovesIntoItByItsKey() async throws {
        api.groups = [waitingPrompt("q:7:0:2026-01-15", in: dayPeriods[0])]
        let outcome = try await run(
            NotificationCategory.quotaNag, .button(NotificationAction.moveNextPeriod),
            userInfo: ["taskId": 7, QuotaNagKey.promptKey: "q:7:0:2026-01-15"], now: today(22), slots: dayPeriods
        )
        XCTAssertEqual(api.calls, [.fetchGroups, .move([], ["q:7:0:2026-01-15"], 3)])
        XCTAssertEqual(outcome, .movedForToday(label: "Bedtime"))
    }

    /// Already in the last period: nothing sent (never past it, never
    /// tomorrow), and the device says so by name.
    func testAnItemAlreadyInTheLastPeriodSendsNothing() async throws {
        api.groups = [waiting(42, in: dayPeriods[2])]
        let outcome = try await run(
            NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
            userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: today(21, 30), slots: dayPeriods
        )
        XCTAssertEqual(api.calls, [.fetchGroups])
        XCTAssertEqual(outcome, .noPeriodLeft(label: "Bedtime"))
        XCTAssertEqual(NotificationActionRunner.alreadyInLastMessage("Bedtime"), "Already in Bedtime, the last period")
    }

    /// Moved on, elsewhere, to a period still to open: it is waiting, so it
    /// goes on from there; in the last one it says so, opened or not.
    func testAnItemInAPeriodStillToOpenGoesOnFromIt() async throws {
        api.groups = [waiting(42, in: dayPeriods[1])]
        let onward = try await run(
            NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
            userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: today(10), slots: dayPeriods
        )
        XCTAssertEqual(api.calls, [.fetchGroups, .move([42], [], 3)])
        XCTAssertEqual(onward, .movedForToday(label: "Bedtime"))

        api.calls = []
        api.groups = [waiting(42, in: dayPeriods[2])]
        let last = try await run(
            NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
            userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: today(10), slots: dayPeriods
        )
        XCTAssertEqual(api.calls, [.fetchGroups])
        XCTAssertEqual(last, .noPeriodLeft(label: "Bedtime"))
    }

    /// Waiting in Anytime since the push: no period to go on from, so the
    /// press fails (the device says so) rather than doing nothing silently.
    func testAnItemNowInAnytimeFailsOutLoud() async {
        let task = TaskDTO(id: 42, title: "Invented reminder", priority: 2, isReminder: true)
        api.groups = [ReminderGroupDTO(slot: nil, reminders: [task], prompts: [])]
        do {
            _ = try await run(
                NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
                userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: today(10), slots: dayPeriods
            )
            XCTFail("expected it to throw")
        } catch {
            XCTAssertTrue(error is NotificationActionRunner.MoveError)
        }
        XCTAssertEqual(api.calls, [.fetchGroups])
    }

    /// Not waiting any more (considered elsewhere, another day's key): nothing
    /// sent and no failure — the server would only refuse it.
    func testAnItemNoLongerWaitingSendsNothingQuietly() async throws {
        api.groups = [waiting(7, in: dayPeriods[1])]
        let outcome = try await run(
            NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
            userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: today(21, 30), slots: dayPeriods
        )
        XCTAssertEqual(api.calls, [.fetchGroups])
        XCTAssertEqual(outcome, .nothingToMove)
        XCTAssertFalse(outcome.changedServerState)
    }

    /// The read fails: the error propagates (the device's failure handling)
    /// and nothing is moved.
    func testAFailedReadThrowsAndMovesNothing() async {
        api.shouldThrow = true
        do {
            _ = try await run(
                NotificationCategory.quotaNag, .button(NotificationAction.moveNextPeriod),
                userInfo: ["taskId": 7, QuotaNagKey.promptKey: "q:7:0:2026-01-15"], now: today(13), slots: dayPeriods
            )
            XCTFail("expected the read's error to propagate")
        } catch {
            XCTAssertTrue(error is StubError)
        }
        XCTAssertEqual(api.calls, [.fetchGroups])
    }

    /// Past midnight, before the 3:00 day start, is still the same day:
    /// Bedtime is still the last period, and nothing goes to tomorrow.
    func testPastMidnightIsStillTheSameDay() async throws {
        api.groups = [waiting(42, in: dayPeriods[1])]
        _ = try await run(
            NotificationCategory.reminderNag, .button(NotificationAction.moveNextPeriod),
            userInfo: ["taskId": 42, ReminderNagKey.day: "2026-01-15"], now: today(1, 30), slots: dayPeriods
        )
        XCTAssertEqual(api.calls, [.fetchGroups, .move([42], [], 3)])
    }

    /// The banner button is registered whenever the day has two periods or
    /// more (until 2026-12-10, only while a period was left to open).
    func testTheBannerOffersTheMoveWhileTheDayHasTwoPeriods() {
        XCTAssertTrue(NagChecklist.offersMove(slots: dayPeriods))
        XCTAssertFalse(NagChecklist.offersMove(slots: [dayPeriods[0]]))
        XCTAssertFalse(NagChecklist.offersMove(slots: []))
    }

    // MARK: - The reconcile after an action (2026-12-08)

    /// Every outcome that changed something on the server reconciles the
    /// delivered banners (`NotificationActionRunner.handle`); one that sent
    /// nothing, or changed nothing, doesn't. This pins the decision; the
    /// wiring in `handle` and the content extension is checked on a device.
    func testAnActionThatChangedSomethingReconcilesTheBanners() {
        let sweep = APIClient.BulkSnoozeResult(tasksAffected: 1, skippedOnPriority: 0, skippedHigh: 0, snoozedHigh: 0)
        let changed: [NotificationActionRunner.Outcome] = [
            .taskUpdated(taskId: 1), .swept(sweep), .slotCompleted(affected: 2),
            .reminderConsidered(taskId: 1, considered: true), .promptConsidered(promptKey: "q:1:0:2026-12-08"),
            .promptDid(promptKey: "q:1:0:2026-12-08"), .movedForToday(label: "Evening"),
        ]
        for outcome in changed {
            XCTAssertTrue(outcome.changedServerState, "\(outcome)")
        }
    }

    func testAnActionThatChangedNothingDoesNotReconcile() {
        let unchanged: [NotificationActionRunner.Outcome] = [
            .ignored, .missingTaskId, .slotCompleted(affected: 0),
            .reminderConsidered(taskId: 1, considered: false), .promptDidStale(promptKey: "q:1:0:2026-12-07"),
            .noPeriodLeft(label: "Bedtime"), .nothingToMove, .openPrompt(promptKey: "q:1:0:2026-12-08"), .openSlot(slotId: 3), .openDashboard,
            .openTask(taskId: 1), .openDeadlines,
        ]
        for outcome in unchanged {
            XCTAssertFalse(outcome.changedServerState, "\(outcome)")
        }
    }

    // MARK: - The last period's twins (REMINDER_NAG_LAST, QUOTA_NAG_LAST; 2026-12-14, RULE NAMED-PUSH-LAST)

    func testLastPeriodTwinIdentifiers() {
        XCTAssertEqual(NotificationCategory.reminderNagLast, "REMINDER_NAG_LAST")
        XCTAssertEqual(NotificationCategory.quotaNagLast, "QUOTA_NAG_LAST")
        XCTAssertEqual(NotificationCategory.twin(NotificationCategory.reminderNagLast), NotificationCategory.reminderNag)
        XCTAssertEqual(NotificationCategory.twin(NotificationCategory.quotaNagLast), NotificationCategory.quotaNag)
        for other in [
            NotificationCategory.reminderNag, NotificationCategory.quotaNag, NotificationCategory.taskReminder,
            NotificationCategory.taskSummary, NotificationCategory.slotReminder, NotificationCategory.taskAdded, "",
        ] {
            XCTAssertEqual(NotificationCategory.twin(other), other)
        }
    }

    /// The registered buttons: each twin is its non-last category minus
    /// "→ Next period", whatever the day's periods; the non-last ones offer
    /// it while the day has two periods or more.
    func testTheLastPeriodTwinsNeverRegisterTheMove() {
        let ids = { (category: String, offersMove: Bool) in
            NagChecklist.registeredActions(category: category, offersMove: offersMove).map(\.identifier)
        }
        let move = NotificationAction.moveNextPeriod
        XCTAssertEqual(ids(NotificationCategory.reminderNag, true), [NotificationAction.done, move])
        XCTAssertEqual(ids(NotificationCategory.reminderNag, false), [NotificationAction.done])
        XCTAssertEqual(ids(NotificationCategory.quotaNag, true), [NotificationAction.considered, NotificationAction.didIt, move])
        XCTAssertEqual(ids(NotificationCategory.quotaNag, false), [NotificationAction.considered, NotificationAction.didIt])
        for offersMove in [true, false] {
            XCTAssertEqual(ids(NotificationCategory.reminderNagLast, offersMove), [NotificationAction.done])
            XCTAssertEqual(
                ids(NotificationCategory.quotaNagLast, offersMove), [NotificationAction.considered, NotificationAction.didIt]
            )
            XCTAssertEqual(ids(NotificationCategory.taskReminder, offersMove), [])
        }
        let titles = NagChecklist.registeredActions(category: NotificationCategory.quotaNag, offersMove: true).map(\.title)
        XCTAssertEqual(titles, [NotificationWords.consider, NotificationWords.did, "\u{2192} Next period"])
        XCTAssertEqual(
            NagChecklist.registeredActions(category: NotificationCategory.reminderNagLast, offersMove: true).map(\.title),
            [NotificationWords.consider]
        )
    }

    /// The content extension lists every category whose long-press is a
    /// checklist, the twins included: a twin left out would get the system's
    /// default view instead of the push checklist.
    func testTheContentExtensionListsTheTwins() throws {
        let plist = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("OpenTaskNotification/Info.plist")
        let root = try XCTUnwrap(
            PropertyListSerialization.propertyList(from: Data(contentsOf: plist), format: nil) as? [String: Any]
        )
        let attributes = (root["NSExtension"] as? [String: Any])?["NSExtensionAttributes"] as? [String: Any]
        let categories = try XCTUnwrap(attributes?["UNNotificationExtensionCategory"] as? [String])
        for category in [
            NotificationCategory.reminderNag, NotificationCategory.reminderNagLast,
            NotificationCategory.quotaNag, NotificationCategory.quotaNagLast,
        ] {
            XCTAssertTrue(categories.contains(category), category)
        }
    }

    /// `REMINDER_NAG_LAST` is handled exactly as `REMINDER_NAG`.
    func testTheReminderTwinActsAsItsTwin() async throws {
        let last = NotificationCategory.reminderNagLast
        let considered = try await run(last, .button(NotificationAction.done), userInfo: reminderInfo)
        let tapped = try await run(last, .bodyTap, userInfo: reminderInfo)
        let other = try await run(last, .button(NotificationAction.snooze1hr), userInfo: reminderInfo)
        XCTAssertEqual(considered, .reminderConsidered(taskId: 42, considered: true))
        XCTAssertEqual(tapped, .openTask(taskId: 42))
        XCTAssertEqual(other, .ignored)
        XCTAssertEqual(api.calls, [.markDoneOnDay(42, "2026-01-15")])
    }

    /// `QUOTA_NAG_LAST` is handled exactly as `QUOTA_NAG`: by `prompt_key`.
    func testTheQuotaTwinActsAsItsTwin() async throws {
        let last = NotificationCategory.quotaNagLast
        let considered = try await run(last, .button(NotificationAction.considered), userInfo: quotaInfo)
        let did = try await run(last, .button(NotificationAction.didIt), userInfo: quotaInfo)
        let tapped = try await run(last, .bodyTap, userInfo: quotaInfo)
        XCTAssertEqual(considered, .promptConsidered(promptKey: promptKey))
        XCTAssertEqual(did, .promptDid(promptKey: promptKey))
        XCTAssertEqual(tapped, .openPrompt(promptKey: promptKey))
        XCTAssertEqual(
            api.calls, [.considerPrompts([promptKey]), .didPrompts([promptKey], ProgressSource.forNotificationActions)]
        )
    }

    /// An older build doesn't know the twins: it reaches its `default`
    /// branch, as this build does with any category it doesn't know. With no
    /// registered buttons only the body tap can arrive, and it opens the
    /// task by `taskId` (a quota's id for a prompt push) and sends nothing.
    func testACategoryThisBuildDoesNotKnowOnlyOpensTheTask() async throws {
        let unknown = "REMINDER_NAG_SOMEDAY"
        XCTAssertEqual(NotificationCategory.twin(unknown), unknown)
        let reminderTap = try await run(unknown, .bodyTap, userInfo: reminderInfo)
        let quotaTap = try await run(unknown, .bodyTap, userInfo: quotaInfo)
        XCTAssertEqual(reminderTap, .openTask(taskId: 42))
        XCTAssertEqual(quotaTap, .openTask(taskId: 42))
        XCTAssertEqual(api.calls, [])
        XCTAssertEqual(dismissed, [])
    }
}
