import Foundation

/// THE OVERDUE CHECKLIST — a task notification's long-press (2026-11-21).
///
/// Trent: "I can snooze all, but I can't complete multiple." Long-pressing a
/// `TASK_REMINDER` (or a `TASK_SUMMARY`) shows the user's overdue tasks as a
/// checklist over the snooze grid, and Done and every time act on the
/// CHECKED set. This file is the whole rule set, Foundation-only so
/// `OpenTaskLogicTests` pins it (`OverdueChecklistTests`); the content
/// extension (`NotificationViewController`, `OverdueChecklistView`) only
/// draws it and sends what it says. It replaced #499's This task / All
/// overdue switch.
///
/// The rules, each a `RULE TNC-n:` block at the code it governs (registered
/// in `src/lib/rule-registry.ts`, pinned by `OverdueChecklistTests`): TNC-1
/// rows and order (`ordered`), TNC-2 the held marker (`State.held`), TNC-3
/// pages (`pageSize`), TNC-4 one request (`commit`), TNC-5 nothing checked
/// and TNC-8 Cancel (`actions`), TNC-6 the re-check (`toSend`), TNC-7 banners
/// (`removesOwnBanner`), TNC-9 the grid (`intent(for:)`), TNC-10 the All
/// rows (`allRows`).
enum OverdueChecklist {

    /// RULE TNC-3: PAGES. Never more than 6 rows on a page: page 1 is the held
    ///   task and 5 more, later pages up to 6. Under the list, NCL-2's pager:
    ///   "Previous" (left), "Next" (right), "2 of 3" between them ("Show
    ///   less" / "Show more" until 2026-11-25); checks survive paging, and the header
    ///   ("2 of 20 checked") and every "(N)" count all pages (the shared
    ///   checklist's paging, NCL-2).
    /// Why: a long overdue list must not make the expanded notification
    ///   unusable, and a check on page 3 must still be sent.
    /// Ruling: Trent 2026-11-21: 6, not 8, "so we're not pushing it too far".
    static var pageSize: Int { NotificationChecklist.pageSize }

    /// One row: what the list draws and what the re-check compares.
    struct Row: ChecklistItem {
        let id: Int
        let title: String
        let priority: Int
        /// The target as the list saw it, compared by instant at the
        /// re-check (TNC-6) — parsed the one way `TaskDTO.dueDate` parses.
        let dueDate: Date?
        /// Drawn from the notification's payload, not the fetched list: its
        /// time is the notifier's (`effective_due_at`), which for a repeating
        /// task need not equal the stored `due_at` the list carries, so the
        /// re-check compares only that it is still overdue (TNC-6).
        let fromPayload: Bool

        init(id: Int, title: String, priority: Int, dueAt: String?, fromPayload: Bool = false) {
            self.id = id
            self.title = title
            self.priority = priority
            self.dueDate = dueAt.flatMap(DateHelpers.parseISO)
            self.fromPayload = fromPayload
        }

        init(_ task: TaskDTO) {
            self.init(id: task.id, title: task.title, priority: task.priority, dueAt: task.dueAt)
        }

        var checklistKey: String { Self.key(id) }
        static func key(_ id: Int) -> String { "t:\(id)" }
    }

    typealias Load = ChecklistLoad

    /// The overdue list on screen: the shared checklist state
    /// (`ChecklistState`, NCL-1…6), addressed by task id.
    struct State: Equatable {
        private(set) var list: ChecklistState<Row>
        /// The pressed notification's task; nil on a summary.
        let heldId: Int?

        /// RULE TNC-2: HELD MARKER. The held row (the task whose notification
        ///   was pressed) is checked when the view opens and tinted a step
        ///   apart from the other rows (gray unchecked, green checked); no icon.
        ///   It is drawn from the payload at once, so its actions work before
        ///   (and without) the fetch; a held task missing from the fetched list
        ///   was handled elsewhere and drops off. Once a press got no answer,
        ///   its actions wait for the list (TNC-6).
        /// Why: the push was about this task, so Done must act on it even when
        ///   the list never loads.
        /// Ruling: none recorded (the design session approved TNC-1…9 on
        ///   2026-11-21).
        static func held(_ row: Row) -> State {
            State(
                list: ChecklistState(rows: [row], marks: [row.checklistKey: .check], load: .loading, heldKey: row.checklistKey),
                heldId: row.id
            )
        }

        /// A summary: no held row, nothing checked.
        static func summary() -> State {
            State(list: ChecklistState(rows: [], load: .loading), heldId: nil)
        }

        var isSummary: Bool { heldId == nil }
        var rows: [Row] { list.rows }
        var load: Load { list.load }
        var page: Int { list.page }

        // MARK: Rows and pages (TNC-1, TNC-3)

        /// The fetched overdue list landed (on open, after a refused batch,
        /// or when a re-check left nothing to send), in TNC-1's order. Checked
        /// rows that are still listed stay checked; the held row keeps its
        /// place first while listed, and drops off (unchecked) once it isn't.
        mutating func apply(fetched tasks: [TaskDTO]) {
            list.apply(fetched: OverdueChecklist.rows(tasks))
        }

        mutating func fetchFailed() { list.fetchFailed() }

        /// The shared state's own changes (`ChecklistAfterSuccess`).
        mutating func edit(_ change: (inout ChecklistState<Row>) -> Void) { change(&list) }

        /// `ChecklistMemory`'s put-back (the shared state's).
        mutating func restore(marks: [String: ChecklistMark], page: Int) {
            list.restore(marks: marks, page: page)
        }
        var marks: [String: ChecklistMark] { list.marks }

        var pageCount: Int { list.pageCount }
        var pageRows: [Row] { list.pageRows }
        var pageSpacers: Int { list.pageSpacers }
        var showsLess: Bool { list.showsLess }
        var showsMore: Bool { list.showsMore }
        mutating func showMore() { list.showMore() }
        mutating func showLess() { list.showLess() }

        // MARK: Checking (TNC-2, TNC-4)

        var checked: Set<Int> { Set(list.marked.map(\.item.id)) }
        func isChecked(_ id: Int) -> Bool { list.mark(of: Row.key(id)) != nil }
        mutating func toggle(_ id: Int) { list.toggle(Row.key(id)) }
        /// The header's Check all / Uncheck all (NCL-9, the shared state's).
        mutating func checkAllOrNone() { list.checkAllOrNone() }

        /// Every checked row, in list order, on any page.
        var checkedRows: [Row] { list.marked.map(\.item) }

        /// "2 of 20 checked"; "20 overdue" with nothing checked.
        var headerCount: String? { list.headerCount(noun: TaskWording.overdueLower) }

        /// Nothing overdue at all (the held task too was handled first).
        var isEmpty: Bool { list.isEmpty }
    }

    /// RULE TNC-1: ROWS. The badge's overdue set (`GET /api/tasks?overdue=true`,
    ///   no reminders or quotas), fetched live when the view opens. The held
    ///   task first; the rest by priority, highest first, then the most overdue
    ///   (earliest target) first; undated last, then by id so the order is
    ///   total.
    /// Why: the rows are the badge's own set, so the number on the icon and
    ///   the list agree; what costs most to miss comes first.
    /// Ruling: none recorded (the design session, 2026-11-21).
    static func ordered(_ a: Row, _ b: Row) -> Bool {
        if a.priority != b.priority { return a.priority > b.priority }
        switch (a.dueDate, b.dueDate) {
        case let (x?, y?) where x != y: return x < y
        case (.some, nil): return true
        case (nil, .some): return false
        default: return a.id < b.id
        }
    }

    /// The fetched overdue list as rows, in order.
    static func rows(_ tasks: [TaskDTO]) -> [Row] { tasks.map(Row.init).sorted(by: ordered) }

    // MARK: - The action rows (TNC-4, TNC-5, TNC-8)

    /// RULE TNC-8: CANCEL. Always the last row. It closes the view and removes
    ///   this notification's banner. Nothing is sent; the next nag is
    ///   unchanged.
    /// Why: a way out of the list that also clears what was seen.
    /// Ruling: Trent (relayed for #499): "I want Cancel to mark it as seen and
    ///   get rid of the banner".
    ///
    /// RULE TNC-5: NOTHING CHECKED. The rows that act on the checked set are
    ///   absent; the All rows (TNC-10) stay when the list has them, then
    ///   Cancel.
    /// Why: iOS can't disable an action button, so a button with nothing to
    ///   act on must not be there — but a sweep acts on every overdue task,
    ///   checked or not.
    /// Ruling: none recorded (the design session, 2026-11-21); the All rows
    ///   with nothing checked, Trent 2026-12-09 (TNC-10).
    static let cancel = TaskNotificationList.Row(identifier: NotificationAction.cancel, title: NotificationWords.cancel)

    /// The action list for the state on screen.
    ///
    /// Checked: Done, the All rows (TNC-10), the next period by name,
    /// +1 hour, the periods after it (two, or one with the All rows),
    /// Cancel — or, with a time picked in the grid, Done, the All rows, that
    /// time, Cancel. With two or more checked, each title acting on the
    /// checked set ends in "(N)". Nothing checked: the All rows, Cancel
    /// (TNC-5). No cached period: no period rows.
    static func actions(
        for state: State, picked: Date?, now: Date, slots: [TimeSlotDTO], calendar: Calendar = .current
    ) -> [TaskNotificationList.Row] {
        let count = state.checked.count
        let all = allRows(for: state, slots: slots)
        guard count > 0 else { return all + [cancel] }
        let row = { (identifier: String, title: String) in
            TaskNotificationList.Row(identifier: identifier, title: NotificationWords.counted(title, count))
        }
        var rows = [row(NotificationAction.done, NotificationWords.done)] + all
        if let picked {
            rows.append(row(NotificationAction.snoozeCustom, DateHelpers.formatShortTime(picked)))
            return rows + [cancel]
        }
        let periods = TaskNotificationList.upcoming(dueAtISO: nil, now: now, slots: slots, calendar: calendar)
        if let next = periods.first {
            rows.append(row(
                NotificationAction.snoozeNextPeriod,
                TaskNotificationList.named(next.slot.label, next.at, now: now, calendar: calendar)
            ))
        }
        rows.append(row(
            NotificationAction.snooze1hr,
            TaskNotificationList.named("+1 hour", DateHelpers.snapToNextHour(now: now), now: now, calendar: calendar)
        ))
        let after = all.isEmpty ? namedPeriodsAfterNext : namedPeriodsAfterNext - 1
        rows += periods.dropFirst().prefix(after).map { period in
            row(
                NotificationAction.snoozeSlotIdentifier(startTime: period.slot.startTime),
                TaskNotificationList.named(period.slot.label, period.at, now: now, calendar: calendar)
            )
        }
        return rows + [cancel]
    }

    /// The periods named after the next one: two, so a full list is six rows
    /// with Cancel (the mockup's Done · next · +1 hour · two more · Cancel).
    static let namedPeriodsAfterNext = 2

    /// After an All row's sweep: the pressed banner no longer stands when the
    /// sweep moved its task, or when the server didn't say what moved (an
    /// older server). A pressed task the sweep held back (High one per press,
    /// Urgent never) is still overdue, so its banner stays (TNC-7). A summary
    /// names no task: its banner stays while its list has rows (NCL-7).
    static func sweepRemovesOwnBanner(heldId: Int?, result: APIClient.BulkSnoozeResult) -> Bool {
        guard let heldId else { return false }
        guard let moved = result.movedIds else { return true }
        return moved.contains(heldId)
    }

    /// RULE TNC-10: ALL ROWS. When the list holds more than one overdue task
    ///   (a summary: any), "All → Next period" and "All +1 hour" come right
    ///   after Done (with nothing checked, before Cancel). Each is the
    ///   ordinary overdue sweep (`snooze-overdue`: High moves one per press,
    ///   Urgent never, the queue's landing) — the summary's, with no task
    ///   forced in — whatever is checked. With them the list names one
    ///   period after the next instead of two, so the menu is at most seven
    ///   rows. The view says what the sweep did, so no feedback push follows;
    ///   after a press that got no answer it is sent only if the overdue list
    ///   is still the one on screen.
    /// Why: three tasks went overdue at once, and moving them all meant
    ///   Check all and then a time.
    /// Ruling: Trent 2026-12-09: "I need a bulk snooze option, at least
    ///   one, in the action buttons list."
    ///
    /// The sweep is always the SUMMARY's (`sweep(_:state:api:)`): no task is
    /// forced in, not even the pressed one — a task notification's own
    /// "All" button adds it (`include_task_ids`), which here would move an
    /// unchecked Urgent task, or fail the whole sweep when the pressed task
    /// was done elsewhere. The pressed banner goes only when the sweep moved
    /// its task (`sweepRemovesOwnBanner`, TNC-7).
    static func allRows(for state: State, slots: [TimeSlotDTO]) -> [TaskNotificationList.Row] {
        let several = state.isSummary ? !state.rows.isEmpty : state.rows.count > 1
        guard several else { return [] }
        var rows: [TaskNotificationList.Row] = []
        if !slots.isEmpty { rows.append(TaskNotificationList.allNextPeriod) }
        rows.append(TaskNotificationList.allPlusHour)
        return rows
    }

    // MARK: - What a button does (TNC-4, TNC-8, TNC-9)

    enum Intent: Equatable {
        /// Done on the checked set: `POST /api/tasks/bulk/complete {ids}`.
        case complete
        /// A time for the checked set: `POST /api/tasks/bulk/snooze` with
        /// `ids`, `include_task_ids` and one `until`.
        case snooze(until: Date)
        /// Close and remove this banner; nothing sent.
        case cancel
        /// "All → Next period" or "All +1 hour" (TNC-10): the ordinary
        /// sweep (`sweep(_:state:api:)`), whatever is checked.
        case sweep
        /// Nothing to do (a period that is gone, a custom time with none
        /// picked, an identifier this list never offers).
        case none
    }

    /// RULE TNC-9: GRID. The snooze grid is #499's, unchanged (Next period
    ///   beside Next Hour). A picked time is one absolute time for the whole
    ///   checked set. On a task notification the grid counts from the held
    ///   task's own time while it is listed, on a summary (or once it was
    ///   handled, 2026-12-27) from now; the named action rows count
    ///   from now (every row is overdue, so that is each row's own rule).
    /// Why: `bulk/snooze` takes one `until` for the set, and an overdue row
    ///   has no later time of its own to count from.
    /// Ruling: none recorded (the design session, 2026-11-21).
    ///
    /// The intent of the button pressed. Times are worked out now, from now
    /// (every checked row is overdue), so a list left open still does what
    /// its title says.
    static func intent(
        for identifier: String, picked: Date?, now: Date, slots: [TimeSlotDTO], calendar: Calendar = .current
    ) -> Intent {
        switch identifier {
        case NotificationAction.cancel: return .cancel
        case NotificationAction.done: return .complete
        case NotificationAction.snooze1hr: return .snooze(until: DateHelpers.snapToNextHour(now: now))
        case NotificationAction.snoozeCustom: return picked.map { .snooze(until: $0) } ?? .none
        case TaskNotificationList.allNextPeriod.identifier, TaskNotificationList.allPlusHour.identifier:
            return .sweep
        default:
            let target = TaskNotificationList.singleTarget(
                for: identifier, dueAtISO: nil, now: now, slots: slots, calendar: calendar
            )
            return target.map { .snooze(until: $0) } ?? .none
        }
    }

    // MARK: - The re-check (TNC-6)

    /// RULE TNC-6: RE-CHECK. Right before sending, the overdue list is fetched
    ///   again and only checked rows still overdue AT THE SAME TIME are sent.
    ///   Nothing left: the list reloads and the view stays open. After a
    ///   press that got no answer, nothing is sent without this check.
    /// Why: a repeating task done elsewhere would otherwise advance twice, a
    ///   task deferred elsewhere be moved again.
    /// Ruling: none recorded (the design session, 2026-11-21).
    ///
    /// The checked rows to send, in list order: those the fresh overdue list
    /// still holds at the SAME target instant as the list showed. A row whose
    /// target moved (a repeating task done elsewhere, a task deferred
    /// elsewhere) or that left the list is dropped.
    /// A payload row (the list never loaded) is sent while it is still
    /// overdue at all — but after a press nobody could confirm
    /// (`unconfirmed`) its time must match too, since the lost Done may have
    /// stepped it to a next occurrence that is overdue as well.
    static func toSend(checked: [Row], current: [TaskDTO], unconfirmed: Bool = false) -> [Int] {
        let now = Dictionary(current.map { ($0.id, $0.dueDate) }, uniquingKeysWith: { first, _ in first })
        return checked.compactMap { row in
            guard let fresh = now[row.id] else { return nil }
            guard (row.fromPayload && !unconfirmed) || fresh == row.dueDate else { return nil }
            return row.id
        }
    }

    // MARK: - The commit (TNC-4, TNC-6, TNC-7)

    enum CommitOutcome {
        /// The server acted. Clear `clearBanners`; the pressed banner goes
        /// when the view closes (NCL-7), if `removesOwnBanner`.
        case sent(acted: [Int], clearBanners: [Int], removesOwnBanner: Bool)
        /// Nothing checked: nothing sent, the view stays.
        case nothingChecked
        /// The re-check left nothing to send: reload with `current`, stay.
        case nothingLeft(current: [TaskDTO])
        /// The server refused the batch (4xx: a sent id was done or deleted
        /// between the re-check and the request): reload, stay.
        case refused
    }

    /// RULE TNC-4: ONE REQUEST. Done and every time act on every checked row, on
    ///   any page, in one request (`bulk/complete`, `bulk/snooze` with `ids`)
    ///   and one undo entry. With two or more checked, each title ends in
    ///   "(N)".
    /// Why: one press is one action, and one Undo takes it all back.
    /// Ruling: none recorded. The ask, Trent 2026-11-21: "I can snooze all,
    ///   but I can't complete multiple."
    ///
    /// Done or a time on the checked set: the re-check, then ONE request.
    ///
    /// The one shortcut: when the list never loaded (still loading, or its
    /// fetch failed) and only the pressed task is checked, it is sent as it
    /// is — the notification is about it, and #499's single-task Done never
    /// needed the list. Not after a press nobody could confirm (`isUnconfirmed`):
    /// it may have landed, so the list is read first. Any other error
    /// propagates (the view stays open).
    static func commit(_ intent: Intent, state: State, api: OverdueChecklistAPI) async throws -> CommitOutcome {
        let checked = state.checkedRows
        guard !checked.isEmpty else { return .nothingChecked }
        do {
            let ids: [Int]
            if state.load != .loaded, !state.list.isUnconfirmed, let held = state.heldId, checked.map(\.id) == [held] {
                ids = [held]
            } else {
                let current = try await api.fetchOverdueTasks()
                ids = toSend(checked: checked, current: current, unconfirmed: state.list.isUnconfirmed)
                guard !ids.isEmpty else { return .nothingLeft(current: current) }
            }
            switch intent {
            case .complete:
                _ = try await api.completeTasks(ids: ids)
                return .sent(
                    acted: ids, clearBanners: bannersToClear(completed: ids),
                    removesOwnBanner: removesOwnBanner(intent: intent, heldId: state.heldId, acted: ids)
                )
            case .snooze(let until):
                let result = try await api.bulkSnooze(ids: ids, until: until)
                let acted = result.movedIds ?? ids
                return .sent(
                    acted: acted, clearBanners: bannersToClear(snoozed: result),
                    removesOwnBanner: removesOwnBanner(intent: intent, heldId: state.heldId, acted: acted)
                )
            case .cancel, .sweep, .none:
                return .nothingChecked
            }
        } catch APIError.serverError(let code) where (400..<500).contains(code) {
            return .refused
        }
    }

    // MARK: - The All rows' sweep (TNC-10)

    enum SweepOutcome {
        case swept(APIClient.BulkSnoozeResult)
        /// After a press nobody could confirm, the list isn't what was on
        /// screen: nothing sent, so a sweep that did land isn't repeated
        /// (a second one takes the High tasks).
        case changed(current: [TaskDTO])
        /// Not a sweep button.
        case none
    }

    /// Send an All row's sweep. Nothing is forced in, whatever is checked,
    /// and the view says what it did, so the server sends no feedback push
    /// (`APIClient.sweepQuietly`).
    static func sweep(_ identifier: String, state: State, api: OverdueChecklistAPI) async throws -> SweepOutcome {
        let target: APIClient.SweepTarget
        switch identifier {
        case TaskNotificationList.allNextPeriod.identifier: target = .nextPeriod
        case TaskNotificationList.allPlusHour.identifier: target = .plusHour
        default: return .none
        }
        if state.list.isUnconfirmed {
            let current = try await api.fetchOverdueTasks()
            let same = state.load == .loaded
                && Dictionary(state.rows.map { ($0.id, $0.dueDate) }, uniquingKeysWith: { first, _ in first })
                == Dictionary(current.map { ($0.id, $0.dueDate) }, uniquingKeysWith: { first, _ in first })
            guard same else { return .changed(current: current) }
        }
        return .swept(try await api.sweepQuietly(target))
    }

    // MARK: - Banners (TNC-7, TNC-8)

    /// The task ids whose banners go after a successful request: the ids
    /// completed, or the ids a snooze moved (`moved_ids`; nil from an older
    /// server, which then clears nothing here — its silent `dismiss` push
    /// still clears them).
    static func bannersToClear(completed: [Int]) -> [Int] { completed }
    static func bannersToClear(snoozed result: APIClient.BulkSnoozeResult) -> [Int] { result.movedIds ?? [] }

    /// RULE TNC-7: BANNERS. After a success the banners of the tasks acted on
    ///   go (the ids completed; a snooze's `moved_ids`, as the sweep does).
    ///   Every other banner stays, the pressed one too when its task was not
    ///   acted on; the pressed one waits for the view to close (NCL-7). A
    ///   summary's banner stays while its list has rows.
    /// Why: a banner stands while what it names is still waiting.
    /// Ruling: Trent 2026-12-27: "The notification, I guess, would stay a
    ///   notification while anything in it is still waiting".
    ///
    /// Whether the pressed notification's own banner is spent: always for
    /// Cancel; on a task notification when its task was acted on (`acted`).
    static func removesOwnBanner(intent: Intent, heldId: Int?, acted: [Int]) -> Bool {
        if intent == .cancel { return true }
        guard let heldId else { return false }
        return acted.contains(heldId)
    }
}

/// The calls the overdue checklist makes — `APIClient`'s, behind a protocol
/// so `OverdueChecklistTests` can record them with a stub.
protocol OverdueChecklistAPI {
    /// `GET /api/tasks?overdue=true`.
    func fetchOverdueTasks() async throws -> [TaskDTO]
    /// `POST /api/tasks/bulk/complete {ids}`: one transaction, one undo entry.
    func completeTasks(ids: [Int]) async throws -> Int
    /// `POST /api/tasks/bulk/snooze` with `ids`, `include_task_ids` and one
    /// `until` (and `cap_at_deadline_ids`): one undo entry.
    func bulkSnooze(ids: [Int], until: Date) async throws -> APIClient.BulkSnoozeResult
    /// `POST /api/tasks/bulk/snooze-overdue` with `notify: false`.
    func sweepQuietly(_ target: APIClient.SweepTarget) async throws -> APIClient.BulkSnoozeResult
}

extension APIClient: OverdueChecklistAPI {
    func bulkSnooze(ids: [Int], until: Date) async throws -> BulkSnoozeResult {
        try await bulkSnoozeTasks(
            ids: ids, until: DateHelpers.formatISO(until), includeTaskIds: ids, capAtDeadlineIds: ids
        )
    }
}
