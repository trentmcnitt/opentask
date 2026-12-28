import XCTest

/// What a long-press does after a press (`ChecklistAfterSuccess`): one path
/// for the period, push and overdue checklists. Every title is invented.
final class ChecklistAfterSuccessTests: XCTestCase {

    // MARK: - Fixtures

    private struct Plain: ChecklistItem {
        let n: Int
        var checklistKey: String { "k\(n)" }
    }

    private func items(_ numbers: some Sequence<Int>) -> [Plain] { numbers.map { Plain(n: $0) } }

    private func read(_ numbers: some Sequence<Int>) -> ChecklistRead<Plain> { ChecklistRead(rows: items(numbers)) }

    private func list(_ count: Int, held: Int? = nil) -> ChecklistState<Plain> {
        var state = ChecklistState<Plain>(rows: [], load: .loading, heldKey: held.map { "k\($0)" })
        state.apply(fetched: items(1 ... count))
        return state
    }

    private func acted(_ numbers: [Int], _ said: String = "Considered") -> ChecklistActed {
        ChecklistActed(keys: Set(numbers.map { "k\($0)" }), said: said, spendsOwnBanner: false)
    }

    private func reminder(_ id: Int, priority: Int = 0) -> TaskDTO {
        TaskDTO(id: id, title: "Invented reminder \(id)", priority: priority, isReminder: true)
    }

    private func sweep(_ moved: [Int]?, high: Int = 0, urgent: Int = 0) -> APIClient.BulkSnoozeResult {
        APIClient.BulkSnoozeResult(
            tasksAffected: moved?.count ?? 0, skippedOnPriority: high + urgent, skippedHigh: high, snoozedHigh: 0,
            movedIds: moved
        )
    }

    // MARK: - NCL-7 the acted rows leave at once

    func testNCL7_theActedRowsLeaveTheMarksClearAndTheLineSaysSo() {
        var state = list(8)
        [1, 2, 8].forEach { state.toggle("k\($0)") }
        ChecklistAfterSuccess.handled(&state, acted: acted([1, 2], "Considered 2"))
        XCTAssertEqual(state.rows.map(\.n), [3, 4, 5, 6, 7, 8])
        XCTAssertTrue(state.marks.isEmpty, "every mark, the unsent one too")
        XCTAssertEqual(state.notice, "Considered 2")
    }

    func testNCL7_thePageIsClampedWhenItsRowsLeave() {
        var state = list(14)
        state.showMore()
        state.showMore()
        XCTAssertEqual(state.page, 2)
        ChecklistAfterSuccess.handled(&state, acted: acted([13, 14]))
        XCTAssertEqual(state.page, 1)
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: read(1 ... 3)), .stay)
        XCTAssertEqual(state.page, 0)
    }

    // MARK: - NCL-7 stay while something waits, close when nothing does

    func testNCL7_staysWithWhatStillWaitsAndClosesWhenNothingDoes() {
        var state = list(2)
        ChecklistAfterSuccess.handled(&state, acted: acted([1]))
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: read([2])), .stay)
        XCTAssertEqual(state.rows.map(\.n), [2])
        ChecklistAfterSuccess.handled(&state, acted: acted([2]))
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: read([])), .close)
    }

    func testNCL7_aRowThatCameInMeanwhileKeepsItOpen() {
        var state = list(1)
        ChecklistAfterSuccess.handled(&state, acted: acted([1]))
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: read([9])), .stay)
    }

    /// Moved into a period that is already open, or a repeat whose next
    /// occurrence is overdue too: the server still lists it, so it waits.
    func testNCL7_anActedRowTheServerStillListsComesBackUnmarked() {
        var state = list(2, held: 1)
        state.toggle("k1")
        ChecklistAfterSuccess.handled(&state, acted: acted([1]))
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: read([2, 1])), .stay)
        XCTAssertEqual(state.rows.map(\.n), [1, 2])
        XCTAssertNil(state.mark(of: "k1"))
    }

    func testNCL7_marksMadeWhileTheReloadWasOutAreKept() {
        var state = list(3)
        ChecklistAfterSuccess.handled(&state, acted: acted([1]))
        state.toggle("k3")
        _ = ChecklistAfterSuccess.reloaded(&state, with: read([2, 3]))
        XCTAssertEqual(state.marked.map(\.item.n), [3])
    }

    /// Consider all leaves High and Urgent reminders (RULE
    /// REM-BULK-SKIPS-HIGH): the period is not empty.
    func testNCL7_aPeriodWithOnlyHighLeftStaysOpen() {
        var state = PeriodChecklist.opening()
        state.apply(fetched: [.reminder(reminder(1)), .reminder(reminder(2)), .reminder(reminder(3, priority: 3))])
        let result = BulkConsider.SlotSweepResult(affected: 2, stays: BulkConsider.Stays(high: 1))
        let acted = ChecklistActed.considerAll(result, state: state, withDid: false)
        XCTAssertEqual(acted.said, "Considered 2 \u{00B7} 1 High left for you")
        XCTAssertFalse(acted.spendsOwnBanner)
        ChecklistAfterSuccess.handled(&state, acted: acted)
        XCTAssertEqual(state.rows.map(\.checklistKey), ["r:3"])
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: ChecklistRead(rows: [.reminder(reminder(3, priority: 3))])), .stay)

        // Pressed again from the banner's plain title: nothing to take.
        let none = ChecklistActed.considerAll(
            BulkConsider.SlotSweepResult(affected: 0, stays: BulkConsider.Stays(high: 1)), state: state, withDid: false
        )
        XCTAssertTrue(none.keys.isEmpty)
        XCTAssertEqual(none.said, "1 High left for you")
    }

    // MARK: - NCL-7 the reload failed

    func testNCL7_aFailedReloadKeepsTheRestStaleWithOnlyCancel() {
        var state = list(4)
        ChecklistAfterSuccess.handled(&state, acted: acted([1, 2], "Moved 2"))
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: nil), .stay)
        XCTAssertTrue(state.isStale)
        XCTAssertEqual(state.rows.map(\.n), [3, 4], "the acted rows never come back to be sent again")
        XCTAssertEqual(state.notice, "Moved 2", "it did succeed")
        state.toggle("k3")
        state.checkAllOrNone()
        XCTAssertTrue(state.marks.isEmpty, "nothing can be marked")
        XCTAssertNil(state.checkAllWord)
        XCTAssertNil(state.headerCount(noun: "waiting"))
        let done = TaskNotificationList.Row(identifier: NotificationAction.done, title: "Done")
        XCTAssertEqual(
            ChecklistAfterSuccess.offered([done], for: state)?.map(\.identifier), [NotificationAction.cancel]
        )

        // "Try again" lands: everything is back.
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: read([3, 4])), .stay)
        XCTAssertFalse(state.isStale)
        XCTAssertEqual(ChecklistAfterSuccess.offered([done], for: state), [done])
    }

    func testNCL7_aFailedReloadClosesWhenEveryLoadedRowWasHandled() {
        var state = list(2)
        ChecklistAfterSuccess.handled(&state, acted: acted([1, 2]))
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: nil), .close)
    }

    /// The pressed task was sent before the list ever loaded (TNC-2) and the
    /// reload failed: what else waits isn't known, and Done can't be sent
    /// twice (it would step a repeating task two occurrences).
    func testNCL7_aListThatNeverLoadedStaysAndCannotSendTwice() async throws {
        var state = OverdueChecklist.State.held(
            OverdueChecklist.Row(id: 1, title: "Invented chore", priority: 0, dueAt: nil, fromPayload: true)
        )
        var next = ChecklistAfterSuccess.Next.close
        state.edit {
            ChecklistAfterSuccess.handled(&$0, acted: ChecklistActed(keys: ["t:1"], said: "Marked 1 done", spendsOwnBanner: true))
            next = ChecklistAfterSuccess.reloaded(&$0, with: nil)
        }
        XCTAssertEqual(next, .stay)
        XCTAssertTrue(state.list.isStale)
        XCTAssertTrue(state.checkedRows.isEmpty)
    }

    // MARK: - NCL-7 the line's words

    func testNCL7_theLineSaysWhatWasSent() {
        let marks: [String: ChecklistMark] = ["r:1": .check, "r:2": .check, "qa": .did]
        func said(_ ids: [Int], _ keys: [String], _ intent: NagChecklist.Intent = .commit) -> String {
            ChecklistActed.reminders(ids, keys, intent: intent, marks: marks, spendsOwnBanner: false).said
        }
        XCTAssertEqual(said([1, 2], []), "Considered 2")
        XCTAssertEqual(said([], ["qa"]), "Did 1")
        XCTAssertEqual(said([1], ["qa"]), "Logged 2")
        XCTAssertEqual(said([1], []), "Considered 1", "only what the re-check sent")
        XCTAssertEqual(said([1, 2], ["qa"], .move(to: TimeSlotDTO(id: 5, label: "Afternoon", startTime: "16:00"))), "Moved 3")
        XCTAssertEqual(
            ChecklistActed.reminders([1], ["qa"], intent: .commit, marks: marks, spendsOwnBanner: true).keys,
            ["r:1", "qa"]
        )
    }

    func testNCL7_aSweepDropsWhatMovedAndSaysWhatIsLeft() {
        let some = ChecklistActed.sweep(sweep([2, 3], high: 1, urgent: 1), heldId: 1)
        XCTAssertEqual(some.keys, ["t:2", "t:3"])
        XCTAssertEqual(some.said, "Deferred 2 \u{00B7} 1 High still overdue \u{00B7} 1 Urgent still overdue")
        XCTAssertFalse(some.spendsOwnBanner, "the pressed task was held back")
        XCTAssertEqual(ChecklistActed.sweep(sweep([], urgent: 1), heldId: 1).said, "Nothing moved \u{00B7} 1 Urgent still overdue")
        XCTAssertFalse(ChecklistActed.sweep(sweep([2]), heldId: nil).spendsOwnBanner, "a summary names no task")
    }

    // MARK: - NCL-7 while the list is read again

    func testNCL7_theMenuIsLeftAloneWhileTheListIsReadAgain() {
        let done = TaskNotificationList.Row(identifier: NotificationAction.done, title: "Done")
        func offered(_ state: ChecklistState<Plain>) -> [String]? {
            ChecklistAfterSuccess.offered([done], for: state)?.map(\.identifier)
        }
        var state = list(3)
        XCTAssertEqual(offered(state), [NotificationAction.done])
        ChecklistAfterSuccess.handled(&state, acted: acted([1]))
        XCTAssertNil(offered(state), "Cancel must not move under a quick second tap")
        _ = ChecklistAfterSuccess.reloaded(&state, with: read([2, 3]))
        XCTAssertEqual(offered(state), [NotificationAction.done])
        ChecklistAfterSuccess.handled(&state, acted: acted([2]))
        _ = ChecklistAfterSuccess.reloaded(&state, with: nil)
        XCTAssertFalse(state.isRefreshing, "Try again is offered, not a spinner")
        XCTAssertEqual(offered(state), [NotificationAction.cancel])
        state.setRefreshing(true)
        XCTAssertEqual(offered(state), [NotificationAction.cancel], "during Try again too")
    }

    func testNCL7_onlyTheNewestReadOfItsOwnListCounts() {
        var old = ChecklistReads()
        var new = ChecklistReads()
        let opening = new.begin()
        // The old view's press returns and reads its own list.
        old.discard()
        let reload = old.begin()
        XCTAssertTrue(old.isNewest(reload))
        XCTAssertTrue(new.isNewest(opening), "the reopened view's read still lands")
        // The same view: a press makes the opening read out of date.
        new.discard()
        XCTAssertFalse(new.isNewest(opening))
    }

    func testNCL7_theMenuIsLeftAloneWhileTheViewIsClosing() {
        var state = list(1)
        ChecklistAfterSuccess.handled(&state, acted: acted([1]))
        XCTAssertEqual(ChecklistAfterSuccess.reloaded(&state, with: read([])), .close)
        XCTAssertNil(ChecklistAfterSuccess.offered([], for: state))
    }

    // MARK: - NCL-7 the open banner

    func testNCL7_anOlderVerdictNeverUndoesANewerOne() {
        var verdicts = ChecklistVerdicts()
        let first = verdicts.ask()
        let second = verdicts.ask()
        XCTAssertTrue(verdicts.takes(second, answered: true))
        XCTAssertFalse(verdicts.takes(first, answered: true), "came back late")
        let third = verdicts.ask()
        let fourth = verdicts.ask()
        XCTAssertTrue(verdicts.takes(fourth, answered: false), "no answer: what the press itself knows")
        XCTAssertTrue(verdicts.takes(third, answered: true), "and the older answer still counts")
    }

    func testNCL7_theServersWordOnThePressedBanner() {
        let asked: [[String: Any]] = [["id": "slot-4"], ["id": "reminder-7"]]
        XCTAssertEqual(BannerReconcile.isStale("slot-4", stale: ["slot-4"], asked: asked), true)
        XCTAssertEqual(BannerReconcile.isStale("slot-4", stale: ["reminder-7"], asked: asked), false)
        XCTAssertNil(BannerReconcile.isStale("summary", stale: [], asked: asked), "not asked about")
    }
}
