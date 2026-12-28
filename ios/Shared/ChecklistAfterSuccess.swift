import Foundation

/// AFTER A SUCCESS, FOR EVERY LONG-PRESS THAT ACTS (2026-12-27): the period,
/// push and overdue checklists (a summary's included) all come through here,
/// so there is one answer to "what now?" and no copy per kind. The content
/// extension (`NotificationViewController.settle`) does the calls; what the
/// list becomes, and whether the view stays, is decided here.
/// Foundation-only, pinned by `ChecklistAfterSuccessTests`.
///
/// RULE NCL-7: AFTER A SUCCESS the long-press stays open with what still
///   waits: the acted rows leave, the marks clear, the list and the buttons
///   are rebuilt from the server, and a line says what happened ("Considered
///   3"). It closes by itself, and removes its banner, only when nothing in
///   its own list is left waiting (High and Urgent reminders that a Consider
///   all leaves still wait). While it is open its own banner is never
///   removed, by any process (`OpenLongPress`); closed early, the banner goes
///   only if it no longer stands (RULE BANNER-STALE).
/// Why: some rows are considered, some moved and some deferred, in one
///   long-press; and an extra press to say "I'm finished" is one too many.
/// Ruling: Trent 2026-12-27: "I don't want to have to manually do an extra
///   action to say that I'm done, so it closes when nothing's left. The
///   notification, I guess, would stay a notification while anything in it
///   is still waiting". Replaces 2026-11-21's close after every success.
enum ChecklistAfterSuccess {
    enum Next: Equatable {
        /// Stay open with the rows now listed.
        case stay
        /// Nothing is left: close, and remove the view's own banner.
        case close
    }

    /// The server acted: at once, before anything is fetched, the acted rows
    /// leave, every mark clears (saved with the change, so reopening restores
    /// none) and the line says what happened.
    static func handled<Item>(_ state: inout ChecklistState<Item>, acted: ChecklistActed) {
        state.drop(acted.keys)
        state.say(acted.said)
        state.setRefreshing(true)
    }

    /// An error, so whether the request landed isn't known: the list has to
    /// be read before the pressed row can be sent on its own again.
    static func unconfirmed<Item>(_ state: inout ChecklistState<Item>) {
        state.say(failed)
        state.requireRead()
    }

    /// The list read again, or nil when that failed. Read: it is the truth —
    /// an acted row still in it (moved into a period already open) is still
    /// waiting and listed. Failed: what is left of the old list stays drawn,
    /// marked stale, unless the list had loaded and every row of it was
    /// acted on, which leaves nothing known to wait.
    static func reloaded<Item>(_ state: inout ChecklistState<Item>, with fetched: ChecklistRead<Item>?) -> Next {
        if let fetched {
            state.apply(fetched: fetched.rows, unfinished: fetched.unfinished)
        } else if !state.isEmpty {
            state.refreshFailed()
        }
        // About to close: the menu stays as it is until it does.
        state.setRefreshing(state.isEmpty)
        return state.isEmpty ? .close : .stay
    }

    /// The buttons for a list, or nil to leave the menu as it is.
    ///
    /// Its kind's own; only Cancel while the list is stale ("Try again" under
    /// the rows brings the rest back). While the list is read again after a
    /// press, the menu isn't touched: presses are ignored until the read
    /// lands, and with the marks gone Cancel would move up to where the
    /// pressed button was, so a quick second tap would clear a banner with
    /// rows still waiting.
    static func offered<Item>(
        _ rows: [TaskNotificationList.Row], for state: ChecklistState<Item>
    ) -> [TaskNotificationList.Row]? {
        if state.isStale {
            return [TaskNotificationList.Row(identifier: NotificationAction.cancel, title: NotificationWords.cancel)]
        }
        return state.isRefreshing ? nil : rows
    }

    // MARK: - The line under the list

    /// The re-check left nothing to send, or the server refused the batch.
    static let nothingSent = "Nothing sent: the list had changed"
    /// No answer, or an error: whether it landed isn't known, and the next
    /// press re-checks before it sends.
    static let failed = "Couldn\u{2019}t confirm that. Try again."
    static let stale = "Couldn\u{2019}t refresh the list"
    static let retry = "Try again"
    static let refreshing = "Refreshing\u{2026}"

    /// "Considered 3", "Did 2", "Logged 4" for a mix: the commit button's
    /// words (`NotificationWords.commitVerb`), in the past.
    static func committed(_ marks: [ChecklistMark]) -> String {
        switch NotificationWords.commitVerb(marks) {
        case NotificationWords.consider: return "Considered \(marks.count)"
        case NotificationWords.did: return "Did \(marks.count)"
        default: return "Logged \(marks.count)"
        }
    }

    static func moved(_ count: Int) -> String { "Moved \(count)" }
    static func done(_ count: Int) -> String { "Marked \(count) done" }

    /// "Deferred 3"; "Nothing moved" when the server moved none.
    static func deferred(_ count: Int) -> String { count > 0 ? "Deferred \(count)" : "Nothing moved" }

    /// An All row's sweep, with what it queued or left: "Deferred 3 · 1 High
    /// still overdue".
    static func swept(_ result: APIClient.BulkSnoozeResult) -> String {
        let rest = result.summaryLines.compactMap { line -> String? in
            if case .includedHigh = line { return nil }
            return line.text
        }
        return ([deferred(result.tasksAffected)] + rest).joined(separator: " \u{00B7} ")
    }

    /// Consider all: "Considered 10 · 2 High left for you"; "2 High left for
    /// you" when they were all that waited; "Logged 10" when squares went too.
    static func consideredAll(_ result: BulkConsider.SlotSweepResult, withDid: Bool) -> String {
        let did = result.affected > 0 ? "\(withDid ? "Logged" : "Considered") \(result.affected)" : nil
        return [did, BulkConsider.leftForYou(result.stays)].compactMap { $0 }.joined(separator: " \u{00B7} ")
    }
}

/// One read of a list: its rows and, for a list of reminders, the day's
/// unfinished periods from the same answer, so the "→ <period>" row is never
/// worked out from an older day than the rows (RULE RM-MOVE-NEXT, home:
/// src/lib/reminder-move.ts).
struct ChecklistRead<Item: ChecklistItem> {
    let rows: [Item]
    var unfinished: NagChecklist.UnfinishedPeriods?
}

/// Which read of a list counts: only the newest. Each list has its own, so a
/// press returning to a view that has closed can't discard the reads of the
/// view opened after it (iOS reuses the controller, not the list).
struct ChecklistReads {
    private var newest = 0

    /// A read starts; every earlier one is out of date.
    mutating func begin() -> Int {
        newest += 1
        return newest
    }

    /// The server acted, or answered another way: reads still out are old.
    mutating func discard() { newest += 1 }

    func isNewest(_ read: Int) -> Bool { read == newest }
}

/// The server's word on the pressed banner after each press. It isn't waited
/// for while the view stays open, so two can be out at once and come back in
/// either order: a word older than one already taken says nothing.
struct ChecklistVerdicts {
    private var asked = 0
    private var taken = 0

    mutating func ask() -> Int {
        asked += 1
        return asked
    }

    /// Whether to act on the word asked for as `number`. No answer
    /// (`answered` false) leaves the way open for an older one.
    mutating func takes(_ number: Int, answered: Bool) -> Bool {
        guard number > taken else { return false }
        if answered { taken = number }
        return true
    }
}

/// What a successful request acted on, whatever the kind of list.
struct ChecklistActed: Equatable {
    /// The rows' keys (`checklistKey`): dropped at once.
    let keys: Set<String>
    /// The line under the list.
    let said: String
    /// Whose other banners go (`removeDeliveredNotifications`).
    var taskIds: [Int] = []
    var promptKeys: [String] = []
    /// The pressed banner's own item was handled (a period: it is empty).
    /// Used when the server can't be asked whether that banner still stands.
    let spendsOwnBanner: Bool
}

extension ChecklistActed {
    /// The period and push checklists' commit or one-day move: exactly what
    /// was sent (a row the re-check dropped isn't counted).
    static func reminders(
        _ ids: [Int], _ promptKeys: [String], intent: NagChecklist.Intent, marks: [String: ChecklistMark],
        spendsOwnBanner: Bool
    ) -> ChecklistActed {
        let keys = ids.map(NagChecklist.reminderKey) + promptKeys
        return ChecklistActed(
            keys: Set(keys),
            said: intent == .commit
                ? ChecklistAfterSuccess.committed(keys.map { marks[$0] ?? .check })
                : ChecklistAfterSuccess.moved(keys.count),
            taskIds: ids, promptKeys: promptKeys, spendsOwnBanner: spendsOwnBanner
        )
    }

    /// Consider all: every listed row but the High and Urgent reminders left
    /// for him (RULE REM-BULK-SKIPS-HIGH), which still wait.
    static func considerAll(
        _ result: BulkConsider.SlotSweepResult, state: PeriodChecklist.State, withDid: Bool
    ) -> ChecklistActed {
        let taken = result.affected == 0 ? [] : state.rows.filter {
            $0.bulkCheckable || state.mark(of: $0.checklistKey) != nil
        }
        return ChecklistActed(
            keys: Set(taken.map(\.checklistKey)),
            said: ChecklistAfterSuccess.consideredAll(result, withDid: withDid),
            spendsOwnBanner: result.stays.isEmpty
        )
    }

    /// An All row's sweep: the tasks the server says it moved.
    static func sweep(_ result: APIClient.BulkSnoozeResult, heldId: Int?) -> ChecklistActed {
        let moved = result.movedIds ?? []
        return ChecklistActed(
            keys: Set(moved.map(OverdueChecklist.Row.key)),
            said: ChecklistAfterSuccess.swept(result),
            taskIds: moved,
            spendsOwnBanner: OverdueChecklist.sweepRemovesOwnBanner(heldId: heldId, result: result)
        )
    }
}

/// What one button press came to, whatever the kind of list.
enum ChecklistPress<Item: ChecklistItem> {
    case acted(ChecklistActed)
    /// Nothing was sent; the list as the re-check found it.
    case nothingLeft(ChecklistRead<Item>)
    /// The server refused the batch (4xx), or acted on nothing: read again.
    case refused
    /// No request to make (nothing marked, an unknown button).
    case nothing
}
