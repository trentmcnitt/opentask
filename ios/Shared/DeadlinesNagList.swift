import Foundation

/// THE DEADLINES NAG'S LONG-PRESS (2026-12-15) — the Due page, read-only.
///
/// Trent, 2026-12-15: "a user interface is needed for deadlines. You can't
/// figure out which ones are the most pressing, but it would be, I guess,
/// read-only." The deadlines-page nag says only counts ("2 deadlines to plan
/// · nearest Fri"), and until now its long-press showed nothing. Since this
/// change the server sends it with the `DEADLINES_NAG` category, which the
/// content extension takes, and its long-press lists the page.
///
/// It is the shared notification checklist (`ChecklistState`, NCL-1) in its
/// read-only mode, so it pages like every other long-press (NCL-2: 6 rows a
/// page, Previous · "2 of 3" · Next) and draws in the same frame
/// (`ChecklistFrame`). What is its own is only the row (this file's `Row`,
/// drawn by `DeadlineListRow` in the content extension) and where the rows
/// come from. Foundation-only, so `DeadlinesNagListTests` pins it.
enum DeadlinesNagList {
    /// RULE DUE-LONGPRESS: The deadlines nag's long-press lists every row
    ///   waiting on today's Due page in the server's order, with no ranking
    ///   of its own (and the web's "Coming due" / "Open window" headings when
    ///   both groups have rows). It is read-only: no marks, no Check all, no
    ///   action buttons, not even Cancel (NCL-6 does not apply). A body tap,
    ///   or the "Open the Due page" link, opens the page in the app.
    /// Why: the nag names no task, so the user could not tell which deadlines
    ///   it was about; acting on them belongs on the page.
    /// Ruling: Trent 2026-12-15 ("a user interface is needed for deadlines
    ///   … it would be, I guess, read-only").
    ///
    /// The page's order (`GET /api/reminders`, the `deadlines` segment):
    /// Coming due, then Open window, each by priority, then the nearest
    /// deadline, then id (the web's RULE DL-ORDER and START-3).
    ///
    /// The registered category's buttons and the long-press's action menu:
    /// none, ever.
    static let actions: [TaskNotificationList.Row] = []

    /// The header's title: the page's own name (`SegmentKind.titleWord`),
    /// which is also the push's title.
    static let title = "Deadlines"
    /// The header's count noun: "5 on the page". Every waiting row is listed,
    /// which is not the push's count ("2 deadlines to plan"): the nag leaves
    /// out rows whose Nag is off and decked rows outside the safety net
    /// (`countedDeadlineRows`, src/core/notifications/deadline-nags.ts).
    static let countNoun = "on the page"
    /// The link under the header: navigation, not a commit — it opens the
    /// app on the Due page through the body tap's own path.
    static let openWords = "Open the Due page"
    /// The web's group headings (`COMING_DUE_TITLE`, `OPEN_WINDOW_TITLE`,
    /// src/lib/start-date-words.ts).
    static let comingDueTitle = "Coming due"
    static let openWindowTitle = "Open window"

    /// One row of the Due page as the long-press draws it. Dates stay dates:
    /// the words ("Due Sun 9:00 AM") are the widgets' `DueLabel`, which this
    /// Shared file can't call (the watch targets compile Shared without it).
    struct Row: ChecklistItem {
        let id: Int
        let title: String
        /// The task's priority (0–4); the row wears "!" / "!!" for High and
        /// Urgent (`LeanRowStyle.titleWithMark`), nothing below.
        let priority: Int
        let deadline: Date?
        /// The deadline has passed (as of when the list was built).
        let isPassed: Bool
        /// In the page's safety net (`safety_net`: from the day before the
        /// deadline only a target or done takes it off the page).
        let safetyNet: Bool
        let projectName: String?
        /// One of the eight palette names, or nil.
        let projectColor: String?
        /// The row's group ("Coming due" or "Open window") and how many rows
        /// the group holds — set only while BOTH groups have rows (the web's
        /// `deadlineGroupBefore`: a page of one kind needs no heading). Where
        /// a heading is drawn is `headings(_:)`'s.
        let group: Group?

        var checklistKey: String { "d:\(id)" }
    }

    /// A Due-page group and its size, for the heading "Coming due · 3".
    struct Group: Hashable {
        let isOpenWindow: Bool
        let count: Int

        var heading: String {
            "\(isOpenWindow ? openWindowTitle : comingDueTitle) \u{00B7} \(count)"
        }
    }

    typealias State = ChecklistState<Row>

    /// Before the fetch: nothing listed, loading, read-only.
    static func opening() -> State {
        State(rows: [], load: .loading, isReadOnly: true)
    }

    /// The headings on the page on screen, by row key: over the first row of
    /// each group, and over the page's first row whenever it continues a
    /// group from the page before — so a page that starts mid-group still
    /// says which group it is in. None while the page has one group only.
    static func headings(_ state: State) -> [String: String] {
        let page = state.pageRows
        var out: [String: String] = [:]
        for (index, row) in page.enumerated() {
            guard let group = row.group else { continue }
            if index == 0 || page[index - 1].group != group {
                out[row.checklistKey] = group.heading
            }
        }
        return out
    }

    /// The Due page's rows from `GET /api/reminders` (`APIClient.remindersPath`,
    /// the native question: `deadlines=1`, so the page is its own segment)
    /// and the user's projects (nil when they couldn't be fetched: the rows
    /// then go without a project).
    ///
    /// The waiting rows only — the web lists those and keeps the considered
    /// and deferred ones behind "Show N considered" (`waitingRows`) — in the
    /// order they came. No deadlines segment (the task-queue switch off, an
    /// older server): no rows.
    static func rows(_ segments: [TaskSegmentDTO], projects: [ProjectDTO]?, now: Date) -> [Row] {
        let waiting = segments.first { $0.horizon == SegmentKind.deadlinesRaw }?.waitingTasks ?? []
        let byId = Dictionary((projects ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let openCount = waiting.filter(\.openWindow).count
        let bothGroups = openCount > 0 && openCount < waiting.count
        return waiting.map { row in
            let project = byId[row.task.projectId]
            return Row(
                id: row.task.id,
                title: row.task.title,
                priority: row.task.priority,
                deadline: row.task.deadlineDate,
                isPassed: TargetAge.isPastDeadline(row.task, now: now),
                safetyNet: row.safetyNet,
                projectName: project?.name,
                projectColor: project?.color,
                group: bothGroups
                    ? Group(isOpenWindow: row.openWindow, count: row.openWindow ? openCount : waiting.count - openCount)
                    : nil
            )
        }
    }
}
