import XCTest

/// The shared notification checklist (`NotificationChecklist`, NCL-1…7) and
/// the period checklist on it (`PeriodChecklist`). Every title is invented.
final class NotificationChecklistTests: XCTestCase {

    // MARK: - Fixtures

    private let day = OpenTaskDay(dayStart: "03:00", timeZone: .current)

    private struct Plain: ChecklistItem {
        let n: Int
        var checklistKey: String { "k\(n)" }
    }

    private func list(_ count: Int, held: Int? = nil) -> ChecklistState<Plain> {
        var state = ChecklistState<Plain>(
            rows: [], marks: held.map { ["k\($0)": .check] } ?? [:], load: .loading, heldKey: held.map { "k\($0)" }
        )
        state.apply(fetched: (0 ..< count).map { Plain(n: $0 + 1) })
        return state
    }

    private func reminder(_ id: Int) -> TaskDTO {
        TaskDTO(id: id, title: "Invented reminder \(id)", priority: 0, isReminder: true)
    }

    private func prompt(_ key: String, taskId: Int = 50) -> QuotaPromptDTO {
        QuotaPromptDTO(
            promptKey: key, taskId: taskId, number: nil, numbers: nil, slotId: nil,
            title: "Invented quota", current: 0, target: 3, period: "WEEKLY", stripeColor: nil,
            considered: false, done: false, hasNotes: false
        )
    }

    private func group(reminders: [Int], prompts: [String]) -> ReminderGroupDTO {
        ReminderGroupDTO(slot: nil, reminders: reminders.map(reminder), prompts: prompts.map { prompt($0) })
    }

    private func titles(_ rows: [TaskNotificationList.Row]) -> [String] { rows.map(\.title) }
    private func ids(_ rows: [TaskNotificationList.Row]) -> [String] { rows.map(\.identifier) }

    // MARK: - NCL-2 pages

    func testNCL2_pagesOfSixWithLinksByPage() {
        var state = list(14)  // 6, 6, 2
        XCTAssertEqual(state.pageCount, 3)
        XCTAssertEqual([state.showsLess, state.showsMore], [false, true])
        XCTAssertEqual(state.pageSpacers, 0)
        state.showMore()
        XCTAssertEqual(state.pageRows.map(\.n), [7, 8, 9, 10, 11, 12])
        XCTAssertEqual([state.showsLess, state.showsMore], [true, true])
        state.showMore()
        XCTAssertEqual(state.pageRows.map(\.n), [13, 14])
        XCTAssertEqual(state.pageSpacers, 4, "the last page is padded to six rows")
        XCTAssertEqual([state.showsLess, state.showsMore], [true, false])
        state.showLess()
        XCTAssertEqual(state.pageRows.map(\.n), [7, 8, 9, 10, 11, 12], "back one page, not to the start")
    }

    func testNCL2_aSinglePageHasNoLinksAndNoSpacers() {
        let state = list(4)
        XCTAssertEqual(state.pageCount, 1)
        XCTAssertFalse(state.showsLess)
        XCTAssertFalse(state.showsMore)
        XCTAssertEqual(state.pageSpacers, 0)
    }

    func testNCL2_marksSurvivePagingAndTheHeaderCountsEveryPage() {
        var state = list(20)
        state.toggle("k2")
        state.showMore()
        state.choose("k9", .did)
        state.showLess()
        XCTAssertEqual(state.mark(of: "k2"), .check)
        XCTAssertEqual(state.mark(of: "k9"), .did)
        XCTAssertEqual(state.headerCount(noun: "waiting"), "2 of 20 checked")
        XCTAssertEqual(state.marked.map(\.item.n), [2, 9], "list order, every page")
    }

    // MARK: - NCL-1 marks

    func testNCL1_oneChoicePerRow() {
        var state = list(3)
        state.choose("k1", .check)
        state.choose("k1", .did)
        XCTAssertEqual(state.mark(of: "k1"), .did, "the other control switches it")
        state.choose("k1", .did)
        XCTAssertNil(state.mark(of: "k1"), "the same control again clears it")
        state.toggle("k5")
        XCTAssertNil(state.mark(of: "k5"), "a row that isn't listed can't be marked")
    }

    // MARK: - NCL-3 held row

    func testNCL3_theHeldRowGoesFirstWhileListedAndDropsOffWhenNot() {
        var state = ChecklistState<Plain>(rows: [Plain(n: 7)], marks: ["k7": .check], load: .loading, heldKey: "k7")
        state.apply(fetched: [Plain(n: 1), Plain(n: 7), Plain(n: 2)])
        XCTAssertEqual(state.rows.map(\.n), [7, 1, 2])
        XCTAssertEqual(state.mark(of: "k7"), .check)
        state.apply(fetched: [Plain(n: 1), Plain(n: 2)])
        XCTAssertEqual(state.rows.map(\.n), [1, 2])
        XCTAssertEqual(state.markedCount, 0)
    }

    // MARK: - NCL-9 check all

    func testNCL9_checkAllMarksEveryPageAndThenReadsUncheckAll() {
        var state = list(7, held: 1)  // two pages, the held row checked
        XCTAssertEqual(state.headerCount(noun: "overdue"), "1 of 7 checked")
        XCTAssertEqual(state.checkAllWord, "Check all")
        state.checkAllOrNone()
        XCTAssertEqual(state.markedCount, 7, "every row on every page")
        XCTAssertEqual(state.page, 0, "the page stays where it was")
        XCTAssertTrue(state.marked.allSatisfy { $0.mark == .check })
        XCTAssertEqual(state.headerCount(noun: "overdue"), "7 of 7 checked")
        XCTAssertEqual(state.checkAllWord, "Uncheck all")
        state.checkAllOrNone()
        XCTAssertEqual(state.markedCount, 0, "Uncheck all clears the held row too")
        XCTAssertEqual(state.checkAllWord, "Check all")
    }

    func testNCL9_aSquareStaysAPerRowChoice() {
        var state = list(3)
        state.choose("k2", .did)
        state.checkAllOrNone()
        XCTAssertEqual(state.mark(of: "k1"), .check)
        XCTAssertEqual(state.mark(of: "k2"), .did, "Check all fills only unmarked rows")
        XCTAssertEqual(state.mark(of: "k3"), .check)
        XCTAssertEqual(state.checkAllWord, "Uncheck all", "a square counts as marked")
    }

    func testNCL9_unmarkingOneRowBringsCheckAllBack() {
        var state = list(4)
        state.checkAllOrNone()
        state.toggle("k3")
        XCTAssertEqual(state.checkAllWord, "Check all")
        state.checkAllOrNone()
        XCTAssertEqual(state.markedCount, 4)
    }

    func testNCL9_onlyOnceLoadedWithTwoOrMoreRows() {
        let loading = ChecklistState<Plain>(rows: [Plain(n: 1)], marks: ["k1": .check], load: .loading, heldKey: "k1")
        XCTAssertNil(loading.checkAllWord, "before the fetch only the payload's row is listed")
        var failed = loading
        failed.fetchFailed()
        XCTAssertNil(failed.checkAllWord)
        XCTAssertNil(list(1).checkAllWord, "one row: its own circle is the same tap")
        XCTAssertNil(list(0).checkAllWord)
        XCTAssertEqual(list(2).checkAllWord, "Check all")
    }

    func testNCL9_theAllMarkedStateComesBackFromMemory() {
        var state = list(8)
        state.checkAllOrNone()
        var reopened = ChecklistState<Plain>(rows: [], load: .loading)
        reopened.restore(marks: state.marks, page: 1)
        reopened.apply(fetched: (0 ..< 8).map { Plain(n: $0 + 1) })
        XCTAssertEqual(reopened.markedCount, 8)
        XCTAssertEqual(reopened.checkAllWord, "Uncheck all")
    }

    func testNCL9_periodCheckAllIsConsiderForEveryRow() {
        var state = PeriodChecklist.opening()
        state.apply(fetched: PeriodChecklist.items(group(reminders: [1, 2, 3], prompts: ["qa", "qb"])))
        state.choose("qb", .did)
        state.checkAllOrNone()
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: nil)), ["Log (5)", "Cancel"], "Consider all would take just the marked rows")
        state.choose("qb", .did)  // the square off again
        state.checkAllOrNone()
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: nil)), ["Consider (5)", "Cancel"])
    }

    // MARK: - REM-BULK-SKIPS-HIGH: Consider all and Check all leave High and Urgent reminders

    private func ranked(_ id: Int, _ priority: Int) -> TaskDTO {
        TaskDTO(id: id, title: "Invented reminder \(id)", priority: priority, isReminder: true)
    }

    /// Urgent 1, High 2, Medium 3, Low 4 (the server's order: priority first), then prompts.
    private func rankedGroup(_ priorities: [Int] = [4, 3, 2, 1], prompts: [String] = ["qa"]) -> ReminderGroupDTO {
        ReminderGroupDTO(
            slot: nil,
            reminders: priorities.enumerated().map { ranked($0.offset + 1, $0.element) },
            prompts: prompts.map { prompt($0) }
        )
    }

    private func rankedState(_ priorities: [Int] = [4, 3, 2, 1], prompts: [String] = ["qa"]) -> PeriodChecklist.State {
        var state = PeriodChecklist.opening()
        state.apply(fetched: PeriodChecklist.items(rankedGroup(priorities, prompts: prompts)))
        return state
    }

    func testBulk_highAndUrgentStayMediumAndBelowGo() {
        XCTAssertEqual([0, 1, 2, 3, 4].map(BulkConsider.takes(priority:)), [true, true, true, false, false])
        XCTAssertEqual(BulkConsider.Stays.of([4, 3, 3, 2, 0]), BulkConsider.Stays(urgent: 1, high: 2))
    }

    func testBulk_theWordsAreTheWebs() {
        XCTAssertEqual(BulkConsider.staysForYou(.init(urgent: 0, high: 2)), "2 High stay for you")
        XCTAssertEqual(BulkConsider.staysForYou(.init(urgent: 0, high: 1)), "1 High stays for you")
        XCTAssertEqual(BulkConsider.staysForYou(.init(urgent: 1, high: 2)), "1 Urgent and 2 High stay for you")
        XCTAssertNil(BulkConsider.staysForYou(.init()))
        XCTAssertEqual(BulkConsider.leftForYou(.init(urgent: 0, high: 2)), "2 High left for you")
        XCTAssertEqual(BulkConsider.considerAllTitle(count: 10, stays: .init()), "Consider all")
        XCTAssertEqual(
            BulkConsider.considerAllTitle(count: 10, stays: .init(urgent: 0, high: 2)),
            "Consider 10 \u{00B7} 2 High stay"
        )
    }

    func testBulk_theBannerSweepLeavesHighAndUrgentAndTakesEveryPrompt() {
        let sweep = BulkConsider.slotSweep(rankedGroup(prompts: ["qa", "qb"]), didKeys: ["qb"])
        XCTAssertEqual(sweep.ids, [3, 4])
        XCTAssertEqual(sweep.prompts, [
            APIClient.PromptCommit(key: "qa", did: false), APIClient.PromptCommit(key: "qb", did: true),
        ])
        XCTAssertEqual(sweep.stays, BulkConsider.Stays(urgent: 1, high: 1))
    }

    func testBulk_aHighTickedByHandGoesWithConsiderAll() {
        let sweep = BulkConsider.slotSweep(rankedGroup(), ticked: [2])
        XCTAssertEqual(sweep.ids, [2, 3, 4])
        XCTAssertEqual(sweep.stays, BulkConsider.Stays(urgent: 1, high: 0))
    }

    func testBulk_onlyHighAndUrgentWaitingSendsNothing() {
        let sweep = BulkConsider.slotSweep(rankedGroup([4, 3], prompts: []))
        XCTAssertTrue(sweep.isEmpty)
        XCTAssertEqual(sweep.stays, BulkConsider.Stays(urgent: 1, high: 1))
    }

    func testBulk_periodCheckAllLeavesHighAndUrgentUnmarked() {
        var state = rankedState()
        XCTAssertEqual(state.checkAllWord, "Check all")
        XCTAssertNil(state.checkAllNote)
        state.checkAllOrNone()
        XCTAssertNil(state.mark(of: "r:1"), "Urgent stays")
        XCTAssertNil(state.mark(of: "r:2"), "High stays")
        XCTAssertEqual(state.mark(of: "r:3"), .check)
        XCTAssertEqual(state.mark(of: "r:4"), .check)
        XCTAssertEqual(state.mark(of: "qa"), .check, "a prompt is never left out")
        XCTAssertEqual(state.headerCount(noun: "waiting"), "3 of 5 checked")
        XCTAssertEqual(state.checkAllNote, "1 Urgent and 1 High left for you")
        XCTAssertEqual(state.checkAllWord, "Uncheck all", "everything Check all takes is marked")
        XCTAssertEqual(state.rows.prefix(2).map(\.checklistKey), ["r:1", "r:2"], "the leftovers stay at the top")
    }

    func testBulk_aHighTickedByHandKeepsItsMarkAndUncheckAllClearsIt() {
        var state = rankedState()
        state.toggle("r:2")
        state.checkAllOrNone()
        XCTAssertEqual(state.mark(of: "r:2"), .check)
        XCTAssertEqual(state.checkAllNote, "1 Urgent left for you")
        state.checkAllOrNone()
        XCTAssertEqual(state.markedCount, 0)
    }

    func testBulk_onlyHighAndUrgentWaiting_noCheckAllAndNoConsiderAll() {
        var state = rankedState([4, 3], prompts: [])
        XCTAssertNil(state.checkAllWord)
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: nil)), ["Cancel"])
        state.toggle("r:2")
        XCTAssertEqual(
            titles(PeriodChecklist.actions(for: state, moveTo: nil)),
            ["Consider", "Cancel"],
            "ticked by hand it commits; Consider all would take just it, so it is gone"
        )
    }

    func testBulk_theNativeTitleIsTheShortForm() {
        XCTAssertEqual(BulkConsider.considerAllTitle(count: 12, stays: .init(urgent: 1, high: 2)), "Consider 12 \u{00B7} 1 Urgent, 2 High stay")
        XCTAssertEqual(BulkConsider.considerAllTitle(count: 4, stays: .init(urgent: 1, high: 0)), "Consider 4 \u{00B7} 1 Urgent stays")
        XCTAssertEqual(BulkConsider.considerAllTitle(count: 4, stays: .init(urgent: 0, high: 1)), "Consider 4 \u{00B7} 1 High stays")
    }

    func testBulk_aTickedHighRidesAlongAndTheTitleCountsIt() {
        var state = rankedState()
        state.toggle("r:2")
        XCTAssertEqual(
            titles(PeriodChecklist.actions(for: state, moveTo: nil)),
            ["Consider", "Consider 4 \u{00B7} 1 Urgent stays", "Cancel"]
        )
    }

    func testBulk_considerAllSaysWhatStays() {
        let state = rankedState()
        XCTAssertEqual(
            titles(PeriodChecklist.actions(for: state, moveTo: nil)),
            ["Consider 3 \u{00B7} 1 Urgent, 1 High stay", "Cancel"]
        )
        XCTAssertEqual(PeriodChecklist.ticked(state), [])
        let plain = rankedState([2, 1, 0])
        XCTAssertEqual(titles(PeriodChecklist.actions(for: plain, moveTo: nil)), ["Consider all", "Cancel"])
        XCTAssertEqual(
            titles(PeriodChecklist.actions(for: PeriodChecklist.opening(), moveTo: nil)),
            ["Consider all", "Cancel"],
            "before the list lands: the plain row"
        )
    }

    func testBulk_anIndividuallyTickedHighRowCommits() async throws {
        let api = StubAPI()
        api.group = rankedGroup()
        var state = rankedState()
        state.toggle("r:2")
        XCTAssertEqual(PeriodChecklist.ticked(state), [2])
        let outcome = try await PeriodChecklist.commit(.commit, state: state, slotId: 4, api: api)
        XCTAssertEqual(api.sent.map(\.ids), [[2]])
        guard case .sent = outcome else { return XCTFail("\(outcome)") }
    }

    // MARK: - Words (Trent, 2026-11-21: imperative)

    func testWords_theCommitVerbIsNamedForTheMarks() {
        XCTAssertNil(NotificationWords.commitVerb([]))
        XCTAssertEqual(NotificationWords.commitVerb([.check, .check]), "Consider")
        XCTAssertEqual(NotificationWords.commitVerb([.did]), "Did")
        XCTAssertEqual(NotificationWords.commitVerb([.check, .did]), "Log")
        XCTAssertEqual(NotificationWords.counted("Consider", 1), "Consider")
        XCTAssertEqual(NotificationWords.counted("Consider", 3), "Consider (3)")
    }

    // MARK: - The period checklist (NCL-4 counts, NCL-6 Cancel last)

    func testPeriod_rowsAreItsRemindersThenItsWaitingPrompts() {
        let items = PeriodChecklist.items(group(reminders: [1, 2], prompts: ["q:50:0:2026-01-15"]))
        XCTAssertEqual(items.map(\.checklistKey), ["r:1", "r:2", "q:50:0:2026-01-15"])
    }

    func testPeriod_actionsByWhatIsMarked() {
        var state = PeriodChecklist.opening()
        state.apply(fetched: PeriodChecklist.items(group(reminders: [1, 2], prompts: ["qa", "qb"])))
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: nil)), ["Consider all", "Cancel"])
        state.toggle("r:1")
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: nil)), ["Consider", "Consider all", "Cancel"])
        state.toggle("r:2")
        state.choose("qa", .check)
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: nil)).first, "Consider (3)")
        state.choose("qb", .did)
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: nil)).first, "Log (4)")
        // Every row marked: Consider all would take just them, so it is gone.
        XCTAssertEqual(ids(PeriodChecklist.actions(for: state, moveTo: nil)), [
            NotificationAction.completeChecked, NotificationAction.cancel,
        ])
        var dids = PeriodChecklist.opening()
        dids.apply(fetched: PeriodChecklist.items(group(reminders: [], prompts: ["qa", "qb"])))
        dids.choose("qa", .did)
        dids.choose("qb", .did)
        XCTAssertEqual(titles(PeriodChecklist.actions(for: dids, moveTo: nil)).first, "Did (2)")
    }

    func testPeriod_nothingWaitingLeavesOnlyCancel() {
        var state = PeriodChecklist.opening()
        state.apply(fetched: [])
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: nil)), ["Cancel"])
    }

    // MARK: - The period checklist's commit (NCL-4, NCL-5, NCL-7)

    private final class StubAPI: PeriodChecklistAPI {
        var group: ReminderGroupDTO?
        var sent: [(ids: [Int], prompts: [APIClient.PromptCommit])] = []
        var moved: [(ids: [Int], keys: [String], slotId: Int)] = []
        var affected: Int?
        var sendError: Error?
        var fetches = 0

        /// The period `group` is, in the day's groups.
        var slotId = 4
        func fetchReminderGroups() async throws -> [ReminderGroupDTO] {
            fetches += 1
            return group.map {
                [ReminderGroupDTO(
                    slot: TimeSlotDTO(id: slotId, label: "Morning", startTime: "09:00"),
                    reminders: $0.reminders, prompts: $0.prompts
                )]
            } ?? []
        }
        func completeChecklist(ids: [Int], prompts: [APIClient.PromptCommit]) async throws -> Int {
            sent.append((ids, prompts))
            if let sendError { throw sendError }
            return affected ?? (ids.count + prompts.count)
        }
        func moveForToday(ids: [Int], promptKeys: [String], slotId: Int) async throws -> APIClient.MoveResult {
            moved.append((ids, promptKeys, slotId))
            if let sendError { throw sendError }
            return APIClient.MoveResult(moved: ids, movedPrompts: promptKeys, slotId: slotId, slotLabel: "")
        }
    }

    private func marked(_ setup: (inout PeriodChecklist.State) -> Void) -> PeriodChecklist.State {
        var state = PeriodChecklist.opening()
        state.apply(fetched: PeriodChecklist.items(group(reminders: [1, 2, 3], prompts: ["qa", "qb"])))
        setup(&state)
        return state
    }

    func testCommit_oneRequestWithRemindersAndPromptsByMark() async throws {
        let api = StubAPI()
        api.group = group(reminders: [1, 2, 3], prompts: ["qa", "qb"])
        let state = marked {
            $0.toggle("r:2")
            $0.choose("qa", .check)
            $0.choose("qb", .did)
        }
        let outcome = try await PeriodChecklist.commit(.commit, state: state, slotId: 4, api: api)
        XCTAssertEqual(api.sent.count, 1)
        XCTAssertEqual(api.sent[0].ids, [2])
        XCTAssertEqual(api.sent[0].prompts, [
            APIClient.PromptCommit(key: "qa", did: false), APIClient.PromptCommit(key: "qb", did: true),
        ])
        guard case .sent(_, _, let empty) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertFalse(empty, "reminders 1 and 3 still wait: the banner stays")
    }

    func testCommit_thePeriodLeftEmptyTakesItsBanner() async throws {
        let api = StubAPI()
        api.group = group(reminders: [1], prompts: [])
        var state = PeriodChecklist.opening()
        state.apply(fetched: PeriodChecklist.items(api.group))
        state.toggle("r:1")
        let outcome = try await PeriodChecklist.commit(.commit, state: state, slotId: 4, api: api)
        guard case .sent(_, _, let empty) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertTrue(empty)
    }

    func testCommit_theRecheckDropsRowsHandledElsewhere() async throws {
        let api = StubAPI()
        // Reminder 2 was considered elsewhere; prompt qa is yesterday's.
        api.group = group(reminders: [1, 3], prompts: ["qb"])
        let state = marked {
            $0.toggle("r:2")
            $0.toggle("r:3")
            $0.choose("qa", .did)
        }
        _ = try await PeriodChecklist.commit(.commit, state: state, slotId: 4, api: api)
        XCTAssertEqual(api.sent.first?.ids, [3])
        XCTAssertEqual(api.sent.first?.prompts, [])
    }

    func testCommit_nothingLeftSendsNothingAndStays() async throws {
        let api = StubAPI()
        api.group = group(reminders: [1], prompts: [])
        let state = marked { $0.toggle("r:2") }
        let outcome = try await PeriodChecklist.commit(.commit, state: state, slotId: 4, api: api)
        XCTAssertTrue(api.sent.isEmpty)
        guard case .nothingLeft(let groups) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertEqual(groups.first?.reminders.map(\.id), [1])
    }

    func testCommit_aRefusedBatchIsRefused() async throws {
        let api = StubAPI()
        api.group = group(reminders: [1, 2, 3], prompts: ["qa", "qb"])
        api.sendError = APIError.serverError(statusCode: 400)
        let outcome = try await PeriodChecklist.commit(.commit, state: marked { $0.choose("qa", .did) }, slotId: 4, api: api)
        guard case .refused = outcome else { return XCTFail("\(outcome)") }
    }

    func testCommit_nothingMarkedFetchesNothing() async throws {
        let api = StubAPI()
        let outcome = try await PeriodChecklist.commit(.commit, state: marked { _ in }, slotId: 4, api: api)
        XCTAssertEqual(api.fetches, 0)
        guard case .nothingMarked = outcome else { return XCTFail("\(outcome)") }
    }

    func testCommit_theServerActingOnNothingIsNotASuccess() async throws {
        let api = StubAPI()
        api.group = group(reminders: [1, 2, 3], prompts: ["qa", "qb"])
        api.affected = 0
        let outcome = try await PeriodChecklist.commit(.commit, state: marked { $0.toggle("r:1") }, slotId: 4, api: api)
        guard case .nothingLeft = outcome else { return XCTFail("\(outcome)") }
    }

    // MARK: - The period checklist's move (RM-MOVE-NEXT, 2026-12-05)

    private let morning = TimeSlotDTO(id: 4, label: "Morning", startTime: "09:00")
    private let afternoon = TimeSlotDTO(id: 5, label: "Afternoon", startTime: "16:00")
    private let bedtime = TimeSlotDTO(id: 6, label: "Bedtime", startTime: "21:00")
    private var periods: [TimeSlotDTO] { [bedtime, morning, afternoon] }
    /// Every period finished: no open one to stop at.
    private let none = NagChecklist.UnfinishedPeriods([])

    private func read(_ unfinished: NagChecklist.UnfinishedPeriods) -> PeriodChecklist.State {
        var state = PeriodChecklist.opening()
        state.apply(fetched: [], unfinished: unfinished)
        return state
    }

    private func today(_ hour: Int, _ minute: Int = 0) -> Date {
        Calendar.current.date(bySettingHour: hour, minute: minute, second: 0, of: Date())!
    }

    /// The push checklist's row, word for word, between the commit and
    /// Consider all; only while something is marked.
    func testMove_theRowFollowsTheCommitWhileSomethingIsMarked() {
        let target = PeriodChecklist.moveTarget(for: read(none), slotId: morning.id, slots: periods, now: today(11, 15), day: day)
        XCTAssertEqual(target?.label, "Afternoon")
        var state = marked { _ in }
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: target)), ["Consider all", "Cancel"])
        state.toggle("r:1")
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: target)), [
            "Consider", NagChecklist.moveTitle(afternoon), "Consider all", "Cancel",
        ])
        state.choose("qb", .did)
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: target)), [
            "Log (2)", "\(NagChecklist.moveTitle(afternoon)) (2)", "Consider all", "Cancel",
        ])
        XCTAssertEqual(ids(PeriodChecklist.actions(for: state, moveTo: target))[1], NotificationAction.moveNextPeriod)
    }

    /// A Morning push long-pressed after Afternoon opened goes to Afternoon
    /// while anything waits there (RM-MOVE-NEXT; Trent, 2026-12-27: "the next
    /// unfinished period"), before and after Bedtime, the last, has opened.
    func testMove_theTargetIsTheFirstUnfinishedPeriodAfterThisOne() {
        let high = TaskDTO(id: 9, title: "Invented reminder 9", priority: 3, isReminder: true)
        let unfinished = NagChecklist.UnfinishedPeriods([
            ReminderGroupDTO(slot: morning, reminders: [high], prompts: []),
            ReminderGroupDTO(slot: afternoon, reminders: [high], prompts: []),
        ])
        for now in [today(17), today(21, 30)] {
            XCTAssertEqual(
                PeriodChecklist.moveTarget(for: read(unfinished), slotId: morning.id, slots: periods, now: now, day: day)?.label,
                "Afternoon"
            )
            XCTAssertEqual(
                PeriodChecklist.moveTarget(for: read(unfinished), slotId: afternoon.id, slots: periods, now: now, day: day)?.label,
                "Bedtime"
            )
        }
    }

    /// The view stays open after an action (NCL-7), so the row is worked out
    /// again from each read: Afternoon was the next unfinished period, then
    /// its last reminder was handled, and the row goes on to Bedtime — after
    /// a success, and when a re-check left nothing to send.
    func testMove_theDestinationAdvancesWhenTheNextPeriodIsFinished() {
        func groups(morning ids: [Int], afternoon late: [Int]) -> [ReminderGroupDTO] {
            [
                ReminderGroupDTO(slot: morning, reminders: ids.map(reminder), prompts: []),
                ReminderGroupDTO(slot: afternoon, reminders: late.map(reminder), prompts: []),
            ]
        }
        func destination(_ state: PeriodChecklist.State) -> String? {
            PeriodChecklist.moveTarget(for: state, slotId: morning.id, slots: periods, now: today(17), day: day)?.label
        }
        var state = PeriodChecklist.opening()
        XCTAssertNil(destination(state), "nothing read yet: no guess")
        _ = ChecklistAfterSuccess.reloaded(
            &state, with: PeriodChecklist.read(groups(morning: [1, 2, 3], afternoon: [9]), slotId: morning.id)
        )
        XCTAssertEqual(destination(state), "Afternoon")

        ChecklistAfterSuccess.handled(
            &state, acted: ChecklistActed(keys: ["r:1"], said: "Moved 1", spendsOwnBanner: false)
        )
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(
            &state, with: PeriodChecklist.read(groups(morning: [2, 3], afternoon: []), slotId: morning.id)
        ), .stay)
        XCTAssertEqual(state.rows.map(\.checklistKey), ["r:2", "r:3"])
        XCTAssertEqual(destination(state), "Bedtime")

        // Something waits in Afternoon again (moved there on another device).
        _ = ChecklistAfterSuccess.reloaded(
            &state, with: PeriodChecklist.read(groups(morning: [3], afternoon: [2]), slotId: morning.id)
        )
        XCTAssertEqual(destination(state), "Afternoon")
    }

    /// With every later open period finished: the first period after now AND
    /// after this one. Bedtime's has no move row.
    func testMove_theTargetIsAfterNowAndAfterThePeriod() {
        XCTAssertEqual(
            PeriodChecklist.moveTarget(for: read(none), slotId: afternoon.id, slots: periods, now: today(16, 30), day: day)?.label,
            "Bedtime"
        )
        XCTAssertEqual(
            PeriodChecklist.moveTarget(for: read(none), slotId: morning.id, slots: periods, now: today(17), day: day)?.label,
            "Bedtime", "Afternoon has opened and is finished: past it"
        )
        XCTAssertNil(PeriodChecklist.moveTarget(for: read(none), slotId: bedtime.id, slots: periods, now: today(21, 30), day: day))
        // After Bedtime (the last period) opened, an earlier period's push
        // moves into Bedtime, never past it (Trent, 2026-12-10).
        XCTAssertEqual(
            PeriodChecklist.moveTarget(for: read(none), slotId: morning.id, slots: periods, now: today(21, 30), day: day)?.label,
            "Bedtime"
        )
        XCTAssertEqual(
            PeriodChecklist.moveTarget(for: read(none), slotId: afternoon.id, slots: periods, now: today(1, 30), day: day)?.label,
            "Bedtime", "past midnight, before the 3:00 day start: still today, nothing goes to tomorrow"
        )
        let state = marked { $0.toggle("r:1") }
        XCTAssertEqual(titles(PeriodChecklist.actions(for: state, moveTo: nil)), ["Consider", "Consider all", "Cancel"])
    }

    func testMove_oneRequestWithEveryMarkedRow() async throws {
        let api = StubAPI()
        api.group = group(reminders: [1, 2, 3], prompts: ["qa", "qb"])
        let state = marked {
            $0.toggle("r:1")
            $0.toggle("r:3")
            $0.choose("qb", .did)
        }
        let outcome = try await PeriodChecklist.commit(
            .move(to: afternoon), state: state, slotId: morning.id, api: api
        )
        XCTAssertTrue(api.sent.isEmpty, "the move sends no bulk/complete")
        XCTAssertEqual(api.moved.count, 1)
        XCTAssertEqual(api.moved[0].ids, [1, 3])
        XCTAssertEqual(api.moved[0].keys, ["qb"])
        XCTAssertEqual(api.moved[0].slotId, afternoon.id)
        guard case .sent(_, _, let empty) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertFalse(empty, "reminder 2 and prompt qa still wait: the banner stays")
    }

    func testMove_thePeriodLeftEmptyTakesItsBanner() async throws {
        let api = StubAPI()
        api.group = group(reminders: [1], prompts: [])
        var state = PeriodChecklist.opening()
        state.apply(fetched: PeriodChecklist.items(api.group))
        state.toggle("r:1")
        let outcome = try await PeriodChecklist.commit(
            .move(to: afternoon), state: state, slotId: morning.id, api: api
        )
        guard case .sent(_, _, let empty) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertTrue(empty)
    }

    /// The re-check drops rows handled elsewhere; with none left nothing is
    /// sent and the view stays.
    func testMove_recheckAndNothingLeft() async throws {
        let api = StubAPI()
        api.group = group(reminders: [1, 3], prompts: [])
        let state = marked {
            $0.toggle("r:2")
            $0.toggle("r:3")
        }
        _ = try await PeriodChecklist.commit(
            .move(to: afternoon), state: state, slotId: morning.id, api: api
        )
        XCTAssertEqual(api.moved.first?.ids, [3])
        let late = StubAPI()
        late.group = group(reminders: [3], prompts: [])
        late.slotId = afternoon.id
        let outcome = try await PeriodChecklist.commit(
            .move(to: bedtime), state: marked { $0.toggle("r:1") }, slotId: afternoon.id, api: late
        )
        XCTAssertTrue(late.moved.isEmpty)
        guard case .nothingLeft = outcome else { return XCTFail("\(outcome)") }
    }

    func testMove_aRefusedMoveIsRefused() async throws {
        let api = StubAPI()
        api.group = group(reminders: [1, 2, 3], prompts: ["qa", "qb"])
        api.sendError = APIError.serverError(statusCode: 400)
        let outcome = try await PeriodChecklist.commit(
            .move(to: afternoon), state: marked { $0.toggle("r:1") }, slotId: morning.id, api: api
        )
        guard case .refused = outcome else { return XCTFail("\(outcome)") }
    }
}
