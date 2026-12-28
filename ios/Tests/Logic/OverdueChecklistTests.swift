import XCTest

/// The overdue checklist — a task notification's long-press (2026-11-21).
/// Each test is named for the rule it pins (`OverdueChecklist`'s TNC-1…10)
/// or the state-table case it plays. Every title is invented.
final class OverdueChecklistTests: XCTestCase {

    private let periods = [
        TimeSlotDTO(id: 1, label: "Morning", startTime: "09:00"),
        TimeSlotDTO(id: 2, label: "Midday", startTime: "12:00"),
        TimeSlotDTO(id: 3, label: "Afternoon", startTime: "15:00"),
        TimeSlotDTO(id: 4, label: "Evening", startTime: "20:30"),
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

    private func iso(_ date: Date) -> String { DateHelpers.formatISO(date) }
    private func clock(_ date: Date) -> String { DateHelpers.formatShortTime(date) }

    private func task(_ id: Int, _ title: String, priority: Int = 0, due: Date?) -> TaskDTO {
        TaskDTO(id: id, title: title, priority: priority, dueAt: due.map(iso))
    }

    /// The pressed task, as its payload draws it.
    private func held(_ id: Int = 1, due: Date? = nil) -> OverdueChecklist.State {
        .held(OverdueChecklist.Row(
            id: id, title: "Return the borrowed ladder", priority: 0, dueAt: iso(due ?? local(8)), fromPayload: true
        ))
    }

    /// `count` overdue tasks with ids 1…count, the held one (id 1) first in time.
    private func overdue(_ count: Int) -> [TaskDTO] {
        (1...count).map { task($0, "Invented chore \($0)", due: local(8, $0)) }
    }

    private func ids(_ rows: [OverdueChecklist.Row]) -> [Int] { rows.map(\.id) }
    private func titles(_ rows: [TaskNotificationList.Row]) -> [String] { rows.map(\.title) }
    private func actionIds(_ rows: [TaskNotificationList.Row]) -> [String] { rows.map(\.identifier) }

    private func actions(_ state: OverdueChecklist.State, picked: Date? = nil, slots: [TimeSlotDTO]? = nil)
        -> [TaskNotificationList.Row]
    {
        OverdueChecklist.actions(for: state, picked: picked, now: local(10, 20), slots: slots ?? periods)
    }

    // MARK: - TNC-1 rows and order

    func testTNC1_heldFirstThenPriorityThenMostOverdue() {
        var state = held(5, due: local(9))
        state.apply(fetched: [
            task(2, "Sort the seed packets", due: local(7)),
            task(3, "Oil the gate hinge", priority: 3, due: local(9, 30)),
            task(4, "Label the spice jars", priority: 3, due: local(6)),
            task(5, "Return the borrowed ladder", due: local(9)),
            task(6, "Undated errand", due: nil),
            task(7, "Phone the tile shop", priority: 4, due: local(10)),
        ])
        // Held, then Urgent, then the two Highs most overdue first, then the
        // rest most overdue first, undated last.
        XCTAssertEqual(ids(state.rows), [5, 7, 4, 3, 2, 6])
    }

    func testTNC1_theFetchedRowReplacesThePayloadsAndStaysChecked() {
        var state = held(1, due: local(8))
        state.apply(fetched: [task(1, "Return the borrowed ladder", due: local(8, 5)), task(2, "Other", due: local(7))])
        XCTAssertEqual(state.rows.first?.dueDate, local(8, 5))
        XCTAssertEqual(state.rows.first?.fromPayload, false)
        XCTAssertTrue(state.isChecked(1))
    }

    // MARK: - TNC-2 held row

    func testTNC2_heldOpensCheckedAndWorksBeforeTheFetch() {
        let state = held()
        XCTAssertEqual(ids(state.rows), [1])
        XCTAssertTrue(state.isChecked(1))
        XCTAssertEqual(state.load, .loading)
        XCTAssertEqual(actionIds(actions(state)).first, NotificationAction.done)
    }

    func testTNC2_aHeldTaskHandledElsewhereDropsOffUnchecked() {
        var state = held(1)
        state.apply(fetched: [task(2, "Sort the seed packets", due: local(7))])
        XCTAssertEqual(ids(state.rows), [2])
        XCTAssertTrue(state.checked.isEmpty)
        XCTAssertEqual(actionIds(actions(state)), [NotificationAction.cancel])
    }

    func testTNC2_aFailedFetchLeavesTheHeldRowWorking() {
        var state = held()
        state.fetchFailed()
        XCTAssertEqual(state.load, .failed)
        XCTAssertEqual(ids(state.rows), [1])
        XCTAssertEqual(actionIds(actions(state)).first, NotificationAction.done)
    }

    /// RULE REM-BULK-SKIPS-HIGH is about reminders: overdue TASKS of any
    /// priority are all taken by Check all.
    func testCheckAllTakesHighAndUrgentTasks() {
        var state = held()
        state.apply(fetched: [
            task(1, "Invented chore 1", due: local(8)),
            task(2, "Invented chore 2", priority: 4, due: local(7)),
            task(3, "Invented chore 3", priority: 3, due: local(7, 30)),
        ])
        state.checkAllOrNone()
        XCTAssertEqual(state.checked, [1, 2, 3])
        XCTAssertNil(state.list.checkAllNote)
        XCTAssertEqual(state.list.checkAllWord, "Uncheck all")
    }

    // MARK: - TNC-3 pages of six

    func testTNC3_oneRowIsOnePageWithNoLinks() {
        var state = held()
        state.apply(fetched: overdue(1))
        XCTAssertEqual(state.pageCount, 1)
        XCTAssertFalse(state.showsLess)
        XCTAssertFalse(state.showsMore)
    }

    func testTNC3_sixRowsFitOnePageSevenMakeTwo() {
        var six = held()
        six.apply(fetched: overdue(6))
        XCTAssertEqual(six.pageCount, 1)
        var seven = held()
        seven.apply(fetched: overdue(7))
        XCTAssertEqual(seven.pageCount, 2)
        XCTAssertEqual(ids(seven.pageRows), [1, 2, 3, 4, 5, 6], "page 1 = the held task and 5 more")
    }

    func testTNC3_linksByPageAndShowLessGoesBackOnePage() {
        var state = held()
        state.apply(fetched: overdue(14))  // pages of 6, 6, 2
        XCTAssertEqual(state.pageCount, 3)
        XCTAssertEqual([state.showsLess, state.showsMore], [false, true])
        state.showMore()
        XCTAssertEqual([state.showsLess, state.showsMore], [true, true])
        XCTAssertEqual(ids(state.pageRows), [7, 8, 9, 10, 11, 12])
        state.showMore()
        XCTAssertEqual([state.showsLess, state.showsMore], [true, false])
        XCTAssertEqual(ids(state.pageRows), [13, 14])
        state.showMore()
        XCTAssertEqual(ids(state.pageRows), [13, 14], "no page past the last")
        state.showLess()
        XCTAssertEqual(ids(state.pageRows), [7, 8, 9, 10, 11, 12], "one page back, not to the start")
    }

    func testTNC3_checksSurvivePagingAndTheHeaderCountsEveryPage() {
        var state = held()
        state.apply(fetched: overdue(20))
        state.showMore()
        state.toggle(8)
        state.showLess()
        XCTAssertTrue(state.isChecked(1))
        XCTAssertTrue(state.isChecked(8))
        XCTAssertEqual(state.headerCount, "2 of 20 checked")
        XCTAssertEqual(titles(actions(state)).first, "Done (2)")
    }

    func testTNC3_aShorterReloadKeepsTheViewOnAPageThatExists() {
        var state = held()
        state.apply(fetched: overdue(14))
        state.showMore()
        state.showMore()
        state.apply(fetched: overdue(4))
        XCTAssertEqual(state.page, 0)
        XCTAssertEqual(ids(state.pageRows), [1, 2, 3, 4])
    }

    // MARK: - TNC-4 one request, "(N)"

    func testTNC4_oneCheckedHasNoCountTwoOrMoreDo() {
        var state = held()
        state.apply(fetched: overdue(4))
        XCTAssertEqual(titles(actions(state)), [
            "Done",
            "All \u{2192} Next period",
            "All +1 hour",
            "Midday \u{00B7} \(clock(local(12)))",
            "+1 hour \u{00B7} \(clock(local(11)))",
            "Afternoon \u{00B7} \(clock(local(15)))",
            "Cancel",
        ])
        state.toggle(2)
        state.toggle(3)
        XCTAssertEqual(titles(actions(state)), [
            "Done (3)",
            "All \u{2192} Next period",
            "All +1 hour",
            "Midday \u{00B7} \(clock(local(12))) (3)",
            "+1 hour \u{00B7} \(clock(local(11))) (3)",
            "Afternoon \u{00B7} \(clock(local(15))) (3)",
            "Cancel",
        ])
    }

    /// NCL-9 on the overdue list: Check all, then the ordinary actions act
    /// on every overdue task, off-page ones included.
    func testTNC4_checkAllActsOnEveryOverdueTask() {
        var state = held()
        state.apply(fetched: overdue(7))
        state.checkAllOrNone()
        XCTAssertEqual(state.checked, Set(1...7))
        XCTAssertEqual(titles(actions(state)), [
            "Done (7)",
            "All \u{2192} Next period",
            "All +1 hour",
            "Midday \u{00B7} \(clock(local(12))) (7)",
            "+1 hour \u{00B7} \(clock(local(11))) (7)",
            "Afternoon \u{00B7} \(clock(local(15))) (7)",
            "Cancel",
        ])
        XCTAssertEqual(ids(state.checkedRows), [1, 2, 3, 4, 5, 6, 7])
    }

    func testTNC4_aPickedTimeIsDoneThatTimeAndCancel() {
        var state = held()
        state.apply(fetched: overdue(3))
        state.toggle(2)
        let rows = actions(state, picked: local(16))
        XCTAssertEqual(titles(rows), ["Done (2)", "All \u{2192} Next period", "All +1 hour", "\(clock(local(16))) (2)", "Cancel"])
        XCTAssertEqual(actionIds(rows), [
            NotificationAction.done, NotificationAction.snoozeAllSlotNext, NotificationAction.snoozeAll1hr,
            NotificationAction.snoozeCustom, NotificationAction.cancel,
        ])
    }

    func testTNC4_namesTwoPeriodsAfterTheNextAtMost() {
        let many = (6...12).map { TimeSlotDTO(id: $0, label: "P\($0)", startTime: String(format: "%02d:00", $0)) }
        let rows = OverdueChecklist.actions(for: held(), picked: nil, now: local(5), slots: many)
        XCTAssertEqual(rows.map(\.title).map { $0.components(separatedBy: " ").first }, [
            "Done", "P6", "+1", "P7", "P8", "Cancel",
        ])
    }

    // MARK: - TNC-5 nothing checked

    func testTNC5_nothingCheckedLeavesTheAllRowsAndCancel() {
        var state = held()
        state.apply(fetched: overdue(3))
        state.toggle(1)
        XCTAssertEqual(
            actionIds(actions(state)),
            [NotificationAction.snoozeAllSlotNext, NotificationAction.snoozeAll1hr, NotificationAction.cancel]
        )
        // One task listed, nothing checked: only Cancel.
        var one = held()
        one.toggle(1)
        XCTAssertEqual(actionIds(actions(one)), [NotificationAction.cancel])
        XCTAssertEqual(state.headerCount, "3 \(TaskWording.overdueLower)")
    }

    func testTNC5_aSummaryKeepsTheSweepWhileNothingIsChecked() {
        var state = OverdueChecklist.State.summary()
        state.apply(fetched: overdue(9))
        XCTAssertNil(state.heldId)
        XCTAssertTrue(state.checked.isEmpty)
        XCTAssertEqual(
            actionIds(actions(state)),
            [NotificationAction.snoozeAllSlotNext, NotificationAction.snoozeAll1hr, NotificationAction.cancel]
        )
        // No cached period: no next-period sweep; the hour's stays.
        XCTAssertEqual(actionIds(actions(state, slots: [])), [NotificationAction.snoozeAll1hr, NotificationAction.cancel])
        // Once something is checked, Done first, the All rows after it.
        state.toggle(4)
        XCTAssertEqual(
            Array(actionIds(actions(state)).prefix(3)),
            [NotificationAction.done, NotificationAction.snoozeAllSlotNext, NotificationAction.snoozeAll1hr]
        )
    }

    // MARK: - TNC-10 the All rows

    func testTNC10_severalOverdueAddTheTwoSweepsAfterDoneAndNameOnePeriodLess() {
        var state = held()
        state.apply(fetched: overdue(3))
        let rows = actions(state)
        XCTAssertEqual(Array(actionIds(rows).prefix(3)), [
            NotificationAction.done, NotificationAction.snoozeAllSlotNext, NotificationAction.snoozeAll1hr,
        ])
        XCTAssertEqual(rows.count, 7, "Done, two All rows, next period, +1 hour, one more period, Cancel")
        // The All titles never carry the checked count: they act on every task.
        state.toggle(2)
        XCTAssertEqual(titles(actions(state))[1], "All \u{2192} Next period")
        XCTAssertEqual(titles(actions(state))[2], "All +1 hour")
    }

    func testTNC10_theBoundaryIsTwoListedTasks() {
        var two = held()
        two.apply(fetched: overdue(2))
        XCTAssertTrue(actionIds(actions(two)).contains(NotificationAction.snoozeAll1hr))
        var one = held()
        one.apply(fetched: overdue(1))
        XCTAssertFalse(actionIds(actions(one)).contains(NotificationAction.snoozeAll1hr))
        // A summary listing even one task offers them.
        var summary = OverdueChecklist.State.summary()
        summary.apply(fetched: overdue(1))
        XCTAssertEqual(actionIds(actions(summary)), [
            NotificationAction.snoozeAllSlotNext, NotificationAction.snoozeAll1hr, NotificationAction.cancel,
        ])
    }

    func testTNC10_noCachedPeriodKeepsTheHourSweep() {
        var state = held()
        state.apply(fetched: overdue(3))
        XCTAssertEqual(actionIds(actions(state, slots: [])), [
            NotificationAction.done, NotificationAction.snoozeAll1hr, NotificationAction.snooze1hr, NotificationAction.cancel,
        ])
    }

    func testTNC10_theSweepIsTheSummarysAndThePressedBannerGoesOnlyIfItMoved() {
        func result(_ moved: [Int]?) -> APIClient.BulkSnoozeResult {
            APIClient.BulkSnoozeResult(
                tasksAffected: moved?.count ?? 0, skippedOnPriority: 0, skippedHigh: 0, snoozedHigh: 0, movedIds: moved
            )
        }
        XCTAssertTrue(OverdueChecklist.sweepRemovesOwnBanner(heldId: 1, result: result([1, 2])))
        XCTAssertFalse(OverdueChecklist.sweepRemovesOwnBanner(heldId: 1, result: result([2])), "held back: still overdue")
        XCTAssertFalse(OverdueChecklist.sweepRemovesOwnBanner(heldId: nil, result: result([2])), "a summary stays while it has rows")
        XCTAssertTrue(OverdueChecklist.sweepRemovesOwnBanner(heldId: 1, result: result(nil)), "an older server")
    }

    func testTNC10_oneOverdueTaskHasNoAllRows() {
        let rows = actions(held())
        XCTAssertFalse(actionIds(rows).contains(NotificationAction.snoozeAll1hr))
        XCTAssertFalse(actionIds(rows).contains(NotificationAction.snoozeAllSlotNext))
        XCTAssertEqual(titles(rows).count, 6, "Done, next period, +1 hour, two more periods, Cancel")
    }

    // MARK: - TNC-6 the re-check

    func testTNC6_sendsOnlyRowsStillOverdueAtTheSameTime() {
        var state = held()
        state.apply(fetched: [
            task(1, "Held", due: local(8)),
            task(2, "Done elsewhere", due: local(7)),
            task(3, "Repeating, done elsewhere", due: local(6)),
            task(4, "Untouched", due: local(5)),
        ])
        [2, 3, 4].forEach { state.toggle($0) }
        let current = [
            task(1, "Held", due: local(8)),
            // 2 is gone; 3 advanced to its next occurrence (still overdue).
            task(3, "Repeating, done elsewhere", due: local(9)),
            task(4, "Untouched", due: local(5)),
        ]
        XCTAssertEqual(OverdueChecklist.toSend(checked: state.checkedRows, current: current), [1, 4])
    }

    func testTNC6_nothingLeftToSendThenReloadsAndKeepsWhatIsStillChecked() {
        var state = held()
        state.apply(fetched: overdue(3))
        state.toggle(2)
        let current = [task(2, "Invented chore 2", due: local(9)), task(3, "Invented chore 3", due: local(8, 3))]
        XCTAssertEqual(OverdueChecklist.toSend(checked: state.checkedRows, current: current), [])
        state.apply(fetched: current)
        XCTAssertEqual(ids(state.rows), [3, 2])
        XCTAssertEqual(state.checked, [2], "the held task left; 2 is still listed, so still checked")
    }

    // MARK: - TNC-7 banners

    func testTNC7_theBannersOfTheTasksActedOn() {
        XCTAssertEqual(OverdueChecklist.bannersToClear(completed: [4, 9]), [4, 9])
        let moved = APIClient.BulkSnoozeResult(
            tasksAffected: 1, skippedOnPriority: 0, skippedHigh: 0, snoozedHigh: 0, movedIds: [9]
        )
        XCTAssertEqual(OverdueChecklist.bannersToClear(snoozed: moved), [9])
        let older = APIClient.BulkSnoozeResult(tasksAffected: 2, skippedOnPriority: 0, skippedHigh: 0, snoozedHigh: 0)
        XCTAssertEqual(OverdueChecklist.bannersToClear(snoozed: older), [], "an older server: clear nothing here")
    }

    func testTNC7_thePressedBannerGoesOnlyWhenItsTaskWasActedOn() {
        XCTAssertTrue(OverdueChecklist.removesOwnBanner(intent: .complete, heldId: 1, acted: [1, 4]))
        XCTAssertFalse(OverdueChecklist.removesOwnBanner(intent: .complete, heldId: 1, acted: [4]))
        XCTAssertFalse(OverdueChecklist.removesOwnBanner(intent: .complete, heldId: nil, acted: [4]), "a summary stays while it has rows")
    }

    // MARK: - TNC-8 Cancel

    func testTNC8_cancelIsAlwaysLastAndRemovesTheBanner() {
        var state = held()
        state.apply(fetched: overdue(8))
        for list in [actions(state), actions(state, picked: local(16)), actions(state, slots: [])] {
            XCTAssertEqual(list.last, OverdueChecklist.cancel)
        }
        XCTAssertEqual(
            OverdueChecklist.intent(for: NotificationAction.cancel, picked: nil, now: local(10), slots: periods),
            .cancel
        )
        XCTAssertTrue(OverdueChecklist.removesOwnBanner(intent: .cancel, heldId: 1, acted: []))
    }

    // MARK: - TNC-9 times

    func testTNC9_everyTimeIsOneInstantFromNow() {
        let now = local(10, 20)
        func intent(_ id: String, picked: Date? = nil, slots: [TimeSlotDTO]? = nil) -> OverdueChecklist.Intent {
            OverdueChecklist.intent(for: id, picked: picked, now: now, slots: slots ?? periods)
        }
        XCTAssertEqual(intent(NotificationAction.done), .complete)
        XCTAssertEqual(intent(NotificationAction.snooze1hr), .snooze(until: local(11)))
        XCTAssertEqual(intent(NotificationAction.snoozeNextPeriod), .snooze(until: local(12)))
        XCTAssertEqual(intent(NotificationAction.snoozeSlotIdentifier(startTime: "09:00")), .snooze(until: local(9, day: 1)))
        XCTAssertEqual(intent(NotificationAction.snoozeCustom, picked: local(16)), .snooze(until: local(16)))
        XCTAssertEqual(intent(NotificationAction.snoozeCustom), .none, "nothing picked")
        XCTAssertEqual(intent(NotificationAction.snoozeSlotIdentifier(startTime: "05:00")), .none, "a period that is gone")
        XCTAssertEqual(intent(NotificationAction.snoozeNextPeriod, slots: []), .none, "no cached period")
        XCTAssertEqual(intent(NotificationAction.snoozeAllSlotNext), .sweep)
        XCTAssertEqual(intent(NotificationAction.snoozeAll1hr), .sweep)
    }

    func testTNC9_noCachedPeriodLeavesDonePlusHourAndCancel() {
        XCTAssertEqual(actionIds(actions(held(), slots: [])), [
            NotificationAction.done, NotificationAction.snooze1hr, NotificationAction.cancel,
        ])
    }

    // MARK: - State table: the empty case

    func testNothingOverdueShowsTheEmptyStateAndCancel() {
        var state = held()
        state.apply(fetched: [])
        XCTAssertTrue(state.isEmpty)
        XCTAssertNil(state.headerCount)
        XCTAssertEqual(state.pageCount, 0)
        XCTAssertEqual(actionIds(actions(state)), [NotificationAction.cancel])
        var summary = OverdueChecklist.State.summary()
        summary.apply(fetched: [])
        XCTAssertEqual(actionIds(actions(summary)), [NotificationAction.cancel])
    }

    // MARK: - "tomorrow" in a period's title (2026-11-21)

    func testAPeriodStartingTomorrowSaysSo() {
        let rows = OverdueChecklist.actions(for: held(), picked: nil, now: local(21), slots: periods)
        XCTAssertEqual(titles(rows), [
            "Done",
            "Morning \u{00B7} tomorrow \(clock(local(9, day: 1)))",
            "+1 hour \u{00B7} \(clock(local(22)))",
            "Midday \u{00B7} tomorrow \(clock(local(12, day: 1)))",
            "Afternoon \u{00B7} tomorrow \(clock(local(15, day: 1)))",
            "Cancel",
        ])
        XCTAssertEqual(
            TaskNotificationList.timeWords(local(0, day: 1), now: local(23, 30)), "tomorrow \(clock(local(0, day: 1)))"
        )
    }

    // MARK: - The commit (TNC-4, TNC-6, TNC-7), with a stub API

    private final class StubAPI: OverdueChecklistAPI {
        enum Call: Equatable {
            case fetch
            case complete([Int])
            case snooze([Int], Date)
            case sweep(APIClient.SweepTarget)
        }
        var calls: [Call] = []
        var overdue: [TaskDTO] = []
        var fetchError: Error?
        var sendError: Error?
        var moved: [Int]?

        func fetchOverdueTasks() async throws -> [TaskDTO] {
            calls.append(.fetch)
            if let fetchError { throw fetchError }
            return overdue
        }
        func completeTasks(ids: [Int]) async throws -> Int {
            calls.append(.complete(ids))
            if let sendError { throw sendError }
            return ids.count
        }
        func sweepQuietly(_ target: APIClient.SweepTarget) async throws -> APIClient.BulkSnoozeResult {
            calls.append(.sweep(target))
            return APIClient.BulkSnoozeResult(
                tasksAffected: 0, skippedOnPriority: 0, skippedHigh: 0, snoozedHigh: 0, movedIds: []
            )
        }
        func bulkSnooze(ids: [Int], until: Date) async throws -> APIClient.BulkSnoozeResult {
            calls.append(.snooze(ids, until))
            if let sendError { throw sendError }
            return APIClient.BulkSnoozeResult(
                tasksAffected: ids.count, skippedOnPriority: 0, skippedHigh: 0, snoozedHigh: 0, movedIds: moved
            )
        }
    }

    // MARK: - TNC-10 the sweep's request

    func testTNC10_eachAllRowSendsItsSweepWithNoFeedbackPushAndTheSameClient() async throws {
        let api = StubAPI()
        _ = try await OverdueChecklist.sweep(NotificationAction.snoozeAllSlotNext, state: held(), api: api)
        _ = try await OverdueChecklist.sweep(NotificationAction.snoozeAll1hr, state: held(), api: api)
        _ = try await OverdueChecklist.sweep(NotificationAction.done, state: held(), api: api)
        XCTAssertEqual(api.calls, [.sweep(.nextPeriod), .sweep(.plusHour)])

        let next = APIClient.quietSweep(.nextPeriod)
        XCTAssertEqual(next.body as NSDictionary, ["slot": "next", "notify": false] as NSDictionary)
        XCTAssertEqual(next.headers, ["X-OpenTask-Client": "ios"])
        XCTAssertEqual(
            APIClient.quietSweep(.plusHour).body as NSDictionary, ["delta_minutes": 60, "notify": false] as NSDictionary
        )
    }

    /// A sweep that got no answer may have landed; a second one would take
    /// the High tasks.
    func testTNC10_afterAnUnconfirmedPressASweepIsSentOnlyIfTheListIsAsItWas() async throws {
        let api = StubAPI()
        var state = loaded(3)
        state.edit { $0.requireRead() }
        api.overdue = [overdue(3)[2]]
        guard case let .changed(current) = try await OverdueChecklist.sweep(NotificationAction.snoozeAll1hr, state: state, api: api)
        else { return XCTFail("sent") }
        XCTAssertEqual(current.map(\.id), [3])
        XCTAssertEqual(api.calls, [.fetch])
        api.overdue = overdue(3)
        _ = try await OverdueChecklist.sweep(NotificationAction.snoozeAll1hr, state: state, api: api)
        XCTAssertEqual(api.calls, [.fetch, .fetch, .sweep(.plusHour)])
    }

    // MARK: - TNC-6 after a press nobody could confirm

    func testTNC6_afterAnErrorThePressedTaskIsNeverSentWithoutTheList() async throws {
        let api = StubAPI()
        var state = held()
        state.edit { ChecklistAfterSuccess.unconfirmed(&$0) }
        XCTAssertEqual(state.checked, [1])
        // The lost Done landed: the repeat is on its next occurrence,
        // overdue too.
        api.overdue = [task(1, "Invented chore 1", due: local(9, 45))]
        let outcome = try await OverdueChecklist.commit(.complete, state: state, api: api)
        guard case let .nothingLeft(current) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertEqual(api.calls, [.fetch])

        var next = ChecklistAfterSuccess.Next.close
        state.edit { next = ChecklistAfterSuccess.reloaded(&$0, with: ChecklistRead(rows: OverdueChecklist.rows(current))) }
        XCTAssertEqual(next, .stay)
        XCTAssertFalse(state.list.isUnconfirmed)
        XCTAssertTrue(state.checked.isEmpty, "he marks it again to act on it again")
    }

    func testTNC6_afterAnErrorAnUnchangedTaskIsSentOnceTheListIsRead() async throws {
        let api = StubAPI()
        api.overdue = overdue(1)
        var state = OverdueChecklist.State.held(OverdueChecklist.Row(
            id: 1, title: "Invented chore 1", priority: 0, dueAt: overdue(1)[0].dueAt, fromPayload: true
        ))
        state.edit { ChecklistAfterSuccess.unconfirmed(&$0) }
        _ = try await OverdueChecklist.commit(.complete, state: state, api: api)
        XCTAssertEqual(api.calls, [.fetch, .complete([1])])
    }

    private func loaded(_ count: Int, checking extra: [Int] = []) -> OverdueChecklist.State {
        var state = held()
        state.apply(fetched: overdue(count))
        extra.forEach { state.toggle($0) }
        return state
    }

    func testCommit_doneRechecksThenSendsOneRequestAndClearsThoseBanners() async throws {
        let api = StubAPI()
        api.overdue = overdue(4)
        let outcome = try await OverdueChecklist.commit(.complete, state: loaded(4, checking: [3]), api: api)
        XCTAssertEqual(api.calls, [.fetch, .complete([1, 3])])
        guard case let .sent(acted, clear, own) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertEqual(acted, [1, 3])
        XCTAssertEqual(clear, [1, 3])
        XCTAssertTrue(own)
    }

    func testCommit_aTimeSendsOneUntilAndClearsTheMovedBanners() async throws {
        let api = StubAPI()
        api.overdue = overdue(4)
        api.moved = [3]
        var state = loaded(4, checking: [3])
        state.toggle(1)  // the pressed task unchecked
        let outcome = try await OverdueChecklist.commit(.snooze(until: local(12)), state: state, api: api)
        XCTAssertEqual(api.calls, [.fetch, .snooze([3], local(12))])
        guard case let .sent(_, clear, own) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertEqual(clear, [3])
        XCTAssertFalse(own, "the pressed task was not acted on: its banner stays")
    }

    func testCommit_theRecheckDropsRowsHandledElsewhere() async throws {
        let api = StubAPI()
        let state = loaded(4, checking: [2, 3])
        // 2 was done elsewhere; 3 is a repeat that advanced (a new time).
        api.overdue = [overdue(4)[0], task(3, "Invented chore 3", due: local(9, 30)), overdue(4)[3]]
        _ = try await OverdueChecklist.commit(.complete, state: state, api: api)
        XCTAssertEqual(api.calls, [.fetch, .complete([1])])
    }

    func testCommit_nothingLeftSendsNothingAndHandsBackTheList() async throws {
        let api = StubAPI()
        api.overdue = [task(9, "Something new", due: local(7))]
        let outcome = try await OverdueChecklist.commit(.complete, state: loaded(3, checking: [2]), api: api)
        XCTAssertEqual(api.calls, [.fetch])
        guard case let .nothingLeft(current) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertEqual(current.map(\.id), [9])
    }

    func testCommit_aRefusedBatchIsRefusedNotThrown() async throws {
        let api = StubAPI()
        api.overdue = overdue(3)
        api.sendError = APIError.serverError(statusCode: 400)
        let outcome = try await OverdueChecklist.commit(.complete, state: loaded(3), api: api)
        guard case .refused = outcome else { return XCTFail("\(outcome)") }
    }

    func testCommit_otherErrorsPropagate() async {
        let api = StubAPI()
        api.fetchError = URLError(.notConnectedToInternet)
        do {
            _ = try await OverdueChecklist.commit(.complete, state: loaded(3, checking: [2]), api: api)
            XCTFail("expected a throw")
        } catch {
            XCTAssertEqual(api.calls, [.fetch])
        }
    }

    func testCommit_nothingCheckedSendsNothing() async throws {
        let api = StubAPI()
        var state = loaded(3)
        state.toggle(1)
        let outcome = try await OverdueChecklist.commit(.complete, state: state, api: api)
        XCTAssertEqual(api.calls, [])
        guard case .nothingChecked = outcome else { return XCTFail("\(outcome)") }
    }

    /// TNC-2: the list never loaded and only the pressed task is checked —
    /// it is sent as it is, without the list.
    func testCommit_thePressedTaskAloneWorksWithoutTheList() async throws {
        let api = StubAPI()
        var failed = held()
        failed.fetchFailed()
        _ = try await OverdueChecklist.commit(.complete, state: failed, api: api)
        _ = try await OverdueChecklist.commit(.snooze(until: local(11)), state: held(), api: api)
        XCTAssertEqual(api.calls, [.complete([1]), .snooze([1], local(11))])
    }

    /// A payload row's time is the notifier's, not the stored target: the
    /// re-check takes it while it is still overdue at all.
    func testRecheck_aPayloadRowIsSentWhileStillOverdue() {
        let payload = OverdueChecklist.Row(id: 1, title: "Held", priority: 0, dueAt: iso(local(8)), fromPayload: true)
        let current = [task(1, "Held", due: local(7, 45))]
        XCTAssertEqual(OverdueChecklist.toSend(checked: [payload], current: current), [1])
        XCTAssertEqual(OverdueChecklist.toSend(checked: [payload], current: []), [])
    }
}
