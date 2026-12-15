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
    ///   action buttons, not even Cancel (NCL-6 does not apply). A body tap
    ///   opens the Due page in the app, as before.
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
        /// "Coming due" / "Open window" over the first row of its group, only
        /// while both groups have rows (the web's `deadlineGroupBefore`).
        let heading: String?

        var checklistKey: String { "d:\(id)" }
    }

    typealias State = ChecklistState<Row>

    /// Before the fetch: nothing listed, loading, read-only.
    static func opening() -> State {
        State(rows: [], load: .loading, isReadOnly: true)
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
        let waiting = segments.first { $0.horizon == SegmentKind.deadlinesRaw }?
            .tasks.filter { $0.state == .waiting } ?? []
        let byId = Dictionary((projects ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let bothGroups = waiting.contains(where: \.openWindow) && waiting.contains { !$0.openWindow }
        return waiting.enumerated().map { index, row in
            let startsGroup = index == 0 || waiting[index - 1].openWindow != row.openWindow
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
                heading: bothGroups && startsGroup ? (row.openWindow ? openWindowTitle : comingDueTitle) : nil
            )
        }
    }
}
