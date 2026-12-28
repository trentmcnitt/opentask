import Foundation

/// THE NOTIFICATION CHECKLIST — one list model for every long-press
/// (2026-11-21, Trent: "consistent visually and on the code side").
///
/// A notification's expanded view lists what is waiting — a task push its
/// overdue tasks (`OverdueChecklist`), a period push its period's reminders
/// and quota prompts (`PeriodChecklist`) — and its action buttons act on the
/// rows marked here. This file is the part they share; each kind brings its
/// rows, its order and its actions. Foundation-only, pinned by
/// `NotificationChecklistTests`.
///
/// The rules, each a `RULE NCL-n:` block at the code it governs (registered
/// in `src/lib/rule-registry.ts`, pinned by `NotificationChecklistTests` and
/// `NagChecklistTests`): NCL-1 one component (`ChecklistState`), NCL-2 pages
/// (`pageSize`), NCL-3 the held row (`apply(fetched:)`), NCL-4 one request
/// (`marked`), NCL-6 Cancel (`NotificationWords.cancel`); NCL-5 the re-check
/// in `PeriodChecklist`, NCL-7 after a success in `ChecklistAfterSuccess`,
/// NCL-8 period names in `NagChecklist`, NCL-9 Check all (`checkAllWord`).
enum NotificationChecklist {
    /// RULE NCL-2: PAGES. At most `pageSize` (6) rows on a page. Under the list,
    ///   "Previous" at the left, "Next" at the right and the page ("2 of 3")
    ///   centred between them: the first page shows Next only, the last
    ///   Previous only, a middle page both, a single page none of the three.
    ///   Marks survive paging, and the header counts every page ("2 of 20
    ///   checked"). A page is padded to the page size with one-line spacers
    ///   while there is more than one page. (Trent, 2026-11-25: "Show more /
    ///   Show less" was wrong for paging.)
    /// Why: the links stay put while paging; the phone scrolls the whole
    ///   expanded notification (measured 2026-11-21), so a page never clips.
    /// Ruling: Trent 2026-11-21: 6, "so we're not pushing it too far".
    static let pageSize = 6
}

/// What a row is marked with: the circle (a task or reminder selected, a
/// prompt considered) or the square (a prompt done).
enum ChecklistMark: String, Hashable, Codable {
    case check
    case did
}

enum ChecklistLoad: Equatable {
    /// Only what the payload drew so far.
    case loading
    case loaded
    /// The fetch failed; what is drawn still works.
    case failed
}

/// A row the checklist can hold: anything with a stable key.
protocol ChecklistItem: Hashable {
    var checklistKey: String { get }
    /// A reminder row's priority; nil for any other row (a task, a quota
    /// prompt). What Check all reads (`bulkCheckable`, RULE
    /// REM-BULK-SKIPS-HIGH): only reminders are ever left out.
    var reminderPriority: Int? { get }
}

extension ChecklistItem {
    var reminderPriority: Int? { nil }

    /// Whether Check all marks this row: every row but a High or Urgent
    /// reminder (`BulkConsider.takes`).
    var bulkCheckable: Bool { reminderPriority.map(BulkConsider.takes(priority:)) ?? true }
}

/// The list on screen: rows, marks, the page, and whether it has loaded.
///
/// RULE NCL-1: ONE COMPONENT. One state (`ChecklistState`), one set of words
///   (`NotificationWords`), one look (`ChecklistChrome` in the content
///   extension) for every notification checklist. Row kinds: a task or
///   reminder row has a circle; a quota prompt row has a circle (consider)
///   and a square (did), one choice per row (`ChecklistMark`).
/// Why: each kind of push brings only its rows, order and actions.
/// Ruling: Trent 2026-11-21: "consistent visually and on the code side".
struct ChecklistState<Item: ChecklistItem>: Equatable {
    private(set) var rows: [Item]
    private(set) var marks: [String: ChecklistMark]
    private(set) var page = 0
    private(set) var load: ChecklistLoad
    /// A page restored from `ChecklistMemory`, taken (and clamped) when the
    /// fetched list lands: before that only the payload's row is listed.
    private var restoredPage: Int?
    /// The pushed item's key (NCL-3); nil for a push about a whole list.
    let heldKey: String?
    /// A list that only shows (the deadlines nag's long-press, RULE
    /// DUE-LONGPRESS in `DeadlinesNagList.swift`): no row can be marked, so
    /// there is no Check all and nothing for an action to act on. Paging
    /// works as on every list.
    let isReadOnly: Bool
    /// The list couldn't be read again after a success (NCL-7,
    /// `ChecklistAfterSuccess`): the rows are what was left of the old one.
    /// Nothing can be marked and only Cancel is offered until it is read.
    private(set) var isStale = false
    /// A read is out after a press or "Try again"; the menu waits for it
    /// (`ChecklistAfterSuccess.offered`).
    private(set) var isRefreshing = false
    /// A press may have reached the server without an answer, or one from an
    /// earlier view is still out: the pressed row can't be sent on the
    /// notification's word alone until the list has been read (TNC-6).
    private(set) var isUnconfirmed = false
    /// The day's unfinished periods, from the same read as the rows, for the
    /// "→ <period>" row (RULE RM-MOVE-NEXT); nil before the first read, and
    /// on a list of tasks.
    private(set) var unfinished: NagChecklist.UnfinishedPeriods?
    /// The line under the list: what the last press did ("Considered 3"),
    /// or why it didn't. The next press clears it.
    private(set) var notice: String?

    init(
        rows: [Item], marks: [String: ChecklistMark] = [:], load: ChecklistLoad, heldKey: String? = nil,
        isReadOnly: Bool = false
    ) {
        self.rows = rows
        self.marks = isReadOnly ? [:] : marks
        self.load = load
        self.heldKey = heldKey
        self.isReadOnly = isReadOnly
    }

    // MARK: Rows

    /// RULE NCL-3: HELD ROW. A push about one item shows it first, marked, a
    ///   step stronger in tint; a period push has none and starts with nothing
    ///   marked.
    /// Why: the push was about that item; a period push is about the whole
    ///   period.
    /// Ruling: none recorded (the design session, 2026-11-21).
    ///
    /// The fetched list landed, in its kind's order. The held row goes
    /// first while listed and drops off once it isn't; marks stay on rows
    /// still listed.
    mutating func apply(fetched ordered: [Item], unfinished: NagChecklist.UnfinishedPeriods? = nil) {
        self.unfinished = unfinished
        let held = heldKey.flatMap { key in ordered.first { $0.checklistKey == key } }
        rows = (held.map { [$0] } ?? []) + ordered.filter { $0.checklistKey != heldKey }
        let live = Set(rows.map(\.checklistKey))
        marks = marks.filter { live.contains($0.key) }
        load = .loaded
        isStale = false
        if isUnconfirmed {
            // A marked row may be one the lost press already handled (a
            // repeating task, now on its next occurrence): mark it again to
            // act on it again.
            marks = [:]
            isUnconfirmed = false
        }
        if let restoredPage {
            page = restoredPage
            self.restoredPage = nil
        }
        clampPage()
    }

    private mutating func clampPage() { page = min(page, max(pageCount - 1, 0)) }

    // MARK: After a press (NCL-7, `ChecklistAfterSuccess`)

    /// Rows the server just acted on leave, and every mark with them.
    mutating func drop(_ keys: Set<String>) {
        rows.removeAll { keys.contains($0.checklistKey) }
        marks = [:]
        clampPage()
    }

    /// The read after a success failed: the rows left are old.
    mutating func refreshFailed() {
        isStale = true
        marks = [:]
    }

    mutating func say(_ words: String?) { notice = words }
    mutating func setRefreshing(_ refreshing: Bool) { isRefreshing = refreshing }
    mutating func requireRead() { isUnconfirmed = true }

    /// Put back what `ChecklistMemory` kept for this notification: its marks
    /// at once (any row the fetch no longer lists drops them), its page once
    /// the list has landed.
    mutating func restore(marks: [String: ChecklistMark], page: Int) {
        if !isReadOnly { self.marks = marks }
        if load == .loaded {
            self.page = min(max(page, 0), max(pageCount - 1, 0))
        } else {
            restoredPage = max(page, 0)
        }
    }

    mutating func fetchFailed() {
        if load == .loading { load = .failed }
    }

    /// Nothing waiting at all, once loaded.
    var isEmpty: Bool { load == .loaded && rows.isEmpty }

    // MARK: Pages (NCL-2)

    var pageCount: Int {
        rows.isEmpty ? 0 : (rows.count + NotificationChecklist.pageSize - 1) / NotificationChecklist.pageSize
    }

    var pageRows: [Item] {
        guard !rows.isEmpty else { return [] }
        let start = page * NotificationChecklist.pageSize
        return Array(rows[start ..< min(start + NotificationChecklist.pageSize, rows.count)])
    }

    /// One-line spacers that pad this page to the page size (only while
    /// there is more than one page).
    var pageSpacers: Int { pageCount > 1 ? NotificationChecklist.pageSize - pageRows.count : 0 }

    /// "2 of 3" between Previous and Next; nil on a single page.
    var pageLabel: String? { pageCount > 1 ? NotificationWords.page(page + 1, of: pageCount) : nil }

    var showsLess: Bool { page > 0 }
    var showsMore: Bool { page < pageCount - 1 }

    mutating func showMore() { if showsMore { page += 1 } }
    mutating func showLess() { if showsLess { page -= 1 } }

    // MARK: Marks (NCL-1, NCL-4)

    func mark(of key: String) -> ChecklistMark? { marks[key] }

    /// The circle: on, or off again.
    mutating func toggle(_ key: String) {
        choose(key, .check)
    }

    /// One choice per row: the same mark again clears it, the other switches.
    mutating func choose(_ key: String, _ mark: ChecklistMark) {
        guard !isReadOnly, !isStale, rows.contains(where: { $0.checklistKey == key }) else { return }
        marks[key] = marks[key] == mark ? nil : mark
    }

    /// RULE NCL-9: CHECK ALL. Loaded with two or more rows, the header has a
    ///   link right of its count ("1 of 7 checked · Check all"): it marks
    ///   every unmarked row on every page with the circle (a square stays),
    ///   but not a High/Urgent REMINDER (`bulkCheckable`; tasks: every row).
    ///   Once those are all marked it reads "Uncheck all", which clears every
    ///   mark. The ordinary actions then act on the lot ("Done (7)").
    /// Why: with 7 overdue over two pages, acting on all of them meant
    ///   checking each row by hand on each page.
    /// Ruling: Trent 2026-12-01 ("Why aren't there any buttons to just snooze
    ///   all … It's annoying to have to select every one of the items here,
    ///   especially on multiple pages"); the link's place and words, the
    ///   design session, 2026-12-01; the High and Urgent exception, Trent
    ///   2026-12-10.
    ///
    /// Since 2026-12-10 (RULE REM-BULK-SKIPS-HIGH, Trent) "every row" means
    /// every row Check all may take (`bulkCheckable`): on the period and push
    /// checklists a High or Urgent reminder is left unmarked, "Uncheck all"
    /// shows once every other row is marked, and a line under the header
    /// says what was left ("2 High left for you", `checkAllNote`). A High
    /// row marked by hand, or the held row, keeps its mark until Uncheck all.
    var checkAllWord: String? {
        guard !isReadOnly, !isStale, load == .loaded, rows.count >= 2, rows.contains(where: \.bulkCheckable) else { return nil }
        return everyRowMarked ? NotificationWords.uncheckAll : NotificationWords.checkAll
    }

    /// Every row Check all marks carries a mark (either kind). With no such
    /// row, never "all".
    var everyRowMarked: Bool {
        let checkable = rows.filter(\.bulkCheckable)
        return !checkable.isEmpty && checkable.allSatisfy { marks[$0.checklistKey] != nil }
    }

    /// The header link (NCL-9): "Check all" fills every unmarked row it
    /// takes with the circle, "Uncheck all" clears every mark.
    mutating func checkAllOrNone() {
        guard !isReadOnly, !isStale else { return }
        if everyRowMarked {
            marks = [:]
        } else {
            for row in rows where row.bulkCheckable && marks[row.checklistKey] == nil {
                marks[row.checklistKey] = .check
            }
        }
    }

    /// The High and Urgent reminder rows still unmarked once every other row
    /// is (what Check all left): the header's "2 High left for you".
    var leftByCheckAll: BulkConsider.Stays {
        guard load == .loaded, everyRowMarked else { return BulkConsider.Stays() }
        return BulkConsider.Stays.of(rows.compactMap { row in
            marks[row.checklistKey] == nil ? row.reminderPriority : nil
        })
    }

    /// RULE NCL-4: ONE REQUEST. Each action covers every marked row, on any
    ///   page, in one request and one undo entry, and titles end in "(N)" from
    ///   two up (`NotificationWords.counted`). Nothing marked: the acting rows
    ///   are absent.
    /// Why: one press is one action and one Undo; iOS can't disable a button.
    /// Ruling: none recorded (the design session, 2026-11-21).
    ///
    /// Every marked row, in list order, on any page.
    var marked: [(item: Item, mark: ChecklistMark)] {
        rows.compactMap { item in marks[item.checklistKey].map { (item, $0) } }
    }

    var markedCount: Int { marks.count }

    /// "2 of 20 checked"; "20 <noun>" with nothing marked; before the list
    /// has loaded, "1 checked" or nothing. A stale list counts nothing.
    func headerCount(noun: String) -> String? {
        guard !isStale else { return nil }
        guard load == .loaded else { return marks.isEmpty ? nil : "\(marks.count) checked" }
        if rows.isEmpty { return nil }
        if marks.isEmpty { return "\(rows.count) \(noun)" }
        return "\(marks.count) of \(rows.count) checked"
    }

    /// The line under the header after a Check all that left High or Urgent
    /// reminders (NCL-9): "2 High left for you"; nil otherwise. Its own line,
    /// so the one-line header ("10 of 12 checked · Uncheck all") never cuts it.
    var checkAllNote: String? { BulkConsider.leftForYou(leftByCheckAll) }
}

/// Every word a notification's buttons say, in one place (2026-11-21,
/// Trent's ruling: imperative — "Consider (N)" and "Did (N)" on every
/// notification). Change a word here and every surface follows.
enum NotificationWords {
    /// A task is done.
    static let done = "Done"
    /// A reminder or a quota prompt is considered for today.
    static let consider = "Consider"
    /// A quota prompt was done (+1).
    static let did = "Did"
    /// A mixed set — some rows considered, some done — in one request. The
    /// word is provisional until Trent names it.
    static let log = "Log"
    /// The period push's whole-period button: every reminder considered for
    /// today, every waiting prompt considered (the app's "Consider all").
    static let considerAll = "Consider all"
    /// The pager under the list (NCL-2, Trent 2026-11-25).
    static let previous = "Previous"
    static let next = "Next"
    static func page(_ number: Int, of count: Int) -> String { "\(number) of \(count)" }
    /// The header's link (NCL-9, 2026-12-01).
    static let checkAll = "Check all"
    static let uncheckAll = "Uncheck all"
    /// RULE NCL-6: CANCEL. Always the last row of a checklist that acts. It
    ///   closes the view and removes that banner; nothing is sent. A
    ///   read-only list has no buttons at all (RULE DUE-LONGPRESS).
    /// Why: a way out that also clears what was seen (as TNC-8).
    /// Ruling: none recorded (the design session, 2026-11-21).
    static let cancel = "Cancel"

    /// "Done (3)" from two up; a single one plain.
    static func counted(_ title: String, _ count: Int) -> String {
        count > 1 ? "\(title) (\(count))" : title
    }

    /// The commit button for a set of reminder/prompt marks: "Consider" when
    /// every mark is the circle, "Did" when every one is the square, "Log"
    /// for a mix; nil with nothing marked.
    static func commitVerb(_ marks: [ChecklistMark]) -> String? {
        guard let first = marks.first else { return nil }
        guard marks.allSatisfy({ $0 == first }) else { return log }
        return first == .check ? consider : did
    }
}

/// WHICH REMINDERS A BULK CONSIDER TAKES (2026-12-10) — the native twin of
/// `src/lib/bulk-consider.ts`, word for word. Called by every native sweep
/// over reminders: the period push's Consider all (the banner button through
/// `APIClient.completeSlotReminders`, the long-press list's row in
/// `PeriodChecklist.actions`) and the period and push checklists' Check all
/// (`ChecklistItem.bulkCheckable`). The overdue checklist lists tasks, not
/// reminders, and is left alone. A row ticked by hand still commits, High or
/// not.
///
/// (restates RULE REM-BULK-SKIPS-HIGH, home: src/lib/bulk-consider.ts)
/// Consider all and Check all leave out High and Urgent reminders (priority
/// 3 and 4): they stay at the top of their period, waiting, to be considered
/// one by one. Medium and below are swept; quota prompts are never left out.
/// Trent 2026-12-10: "when you consider all, high-priority things can't be
/// bulk considered like that. They'd have to be manually checked off."
enum BulkConsider {
    /// High (3) and Urgent (4): the web's `HIGH_PRIORITY_THRESHOLD` and
    /// `URGENT_PRIORITY`.
    static let highPriority = 3
    static let urgentPriority = 4

    /// Whether a sweep takes a reminder of this priority.
    static func takes(priority: Int) -> Bool { priority < highPriority }

    /// How many High and Urgent reminders a sweep leaves.
    struct Stays: Equatable {
        var urgent = 0
        var high = 0

        var total: Int { urgent + high }
        var isEmpty: Bool { total == 0 }

        /// The High and Urgent among these priorities.
        static func of(_ priorities: [Int]) -> Stays {
            var stays = Stays()
            for priority in priorities where !BulkConsider.takes(priority: priority) {
                if priority >= BulkConsider.urgentPriority { stays.urgent += 1 } else { stays.high += 1 }
            }
            return stays
        }
    }

    /// "2 High", "1 Urgent and 2 High"; nil when none.
    private static func names(_ stays: Stays) -> String? {
        var parts: [String] = []
        if stays.urgent > 0 { parts.append("\(stays.urgent) Urgent") }
        if stays.high > 0 { parts.append("\(stays.high) High") }
        return parts.isEmpty ? nil : parts.joined(separator: " and ")
    }

    /// "2 High stay for you", "1 High stays for you"; nil when none stay.
    static func staysForYou(_ stays: Stays) -> String? {
        names(stays).map { "\($0) \(stays.total == 1 ? "stays" : "stay") for you" }
    }

    /// Check all's note once it has checked the rest: "2 High left for you".
    static func leftForYou(_ stays: Stays) -> String? {
        names(stays).map { "\($0) left for you" }
    }

    /// What a period's Consider all sends: its reminders below High (and any
    /// ticked by hand, `ticked`), every waiting prompt — considered, or did
    /// when staged as did (`didKeys`) — and what it leaves waiting.
    struct SlotSweep: Equatable {
        let ids: [Int]
        let prompts: [APIClient.PromptCommit]
        let stays: Stays

        var isEmpty: Bool { ids.isEmpty && prompts.isEmpty }
        /// How many rows it acts on.
        var count: Int { ids.count + prompts.count }
    }

    static func slotSweep(
        _ group: ReminderGroupDTO?, didKeys: Set<String> = [], ticked: Set<Int> = []
    ) -> SlotSweep {
        let reminders = group?.reminders ?? []
        let goes = { (task: TaskDTO) in takes(priority: task.priority) || ticked.contains(task.id) }
        return SlotSweep(
            ids: reminders.filter(goes).map(\.id),
            prompts: (group?.waitingPrompts ?? []).map {
                APIClient.PromptCommit(key: $0.promptKey, did: didKeys.contains($0.promptKey))
            },
            stays: Stays.of(reminders.filter { !goes($0) }.map(\.priority))
        )
    }

    /// What the period push's Consider all did (`APIClient.completeSlotReminders`):
    /// how many rows the server acted on, and what it left. `affected` 0 with
    /// something left means only High and Urgent were waiting: nothing to
    /// send, and the period banner is stale (`NotificationActionRunner.slotOutcome`).
    struct SlotSweepResult: Equatable {
        let affected: Int
        let stays: Stays
    }

    /// The long-press list's Consider all row: "Consider all" when nothing
    /// stays; when some do, the web's words shortened to fit an action row
    /// ("Consider 12 · 2 High stay", "Consider 12 · 1 Urgent, 2 High stay";
    /// the web's dialog says "… stay for you"). The registered banner
    /// button's title is fixed, so only this live menu can say it.
    static func considerAllTitle(count: Int, stays: Stays) -> String {
        var parts: [String] = []
        if stays.urgent > 0 { parts.append("\(stays.urgent) Urgent") }
        if stays.high > 0 { parts.append("\(stays.high) High") }
        guard !parts.isEmpty else { return NotificationWords.considerAll }
        let verb = stays.total == 1 ? "stays" : "stay"
        return "\(NotificationWords.consider) \(count) \u{00B7} \(parts.joined(separator: ", ")) \(verb)"
    }
}
