import Foundation

/// THE PERIOD CHECKLIST — a period push's long-press (`SLOT_REMINDER`, §6.1),
/// on the shared notification checklist since 2026-11-21 (`NotificationChecklist`,
/// NCL-1…7).
///
/// The rows are the period's waiting reminders, then its waiting quota
/// prompts (the web's and the widgets' order), fetched live when the view
/// opens. Nothing is marked to start with (NCL-3: a period push is about the
/// whole period). A reminder row has the circle (consider); a prompt row the
/// circle (consider) and the square (did, +1), one choice per row. The commit
/// is ONE `POST /api/tasks/bulk/complete` — reminder `ids` plus `prompts` with
/// their did keys — one transaction, one undo entry; its button is named for
/// what is marked: "Consider (N)", "Did (N)" or "Log (N)" for a mix
/// (`NotificationWords.commitVerb`). Under it, while something is marked,
/// the one-day move — "→ Afternoon · 4:00 PM (N)", the push checklist's row
/// (`NagChecklist`), to the first unfinished period after this one — an open
/// one that still has something waiting, else the next to open (Trent,
/// 2026-12-27) — or once none opens later the day's last period; absent only
/// for the last period's own push (2026-12-05: Trent's 11-21 "anything that's
/// currently not done or nagging has the ability to defer", applied to the
/// period push; 2026-12-10: "Only up to the last period"). "Consider all"
/// takes the whole period; Cancel is last.
///
/// After a commit or a move the view stays open with what still waits, like
/// every checklist, and closes when nothing does (RULE NCL-7,
/// `ChecklistAfterSuccess`, 2026-12-27; it closed after every commit from
/// 2026-11-21).
enum PeriodChecklist {

    /// One row: a reminder or a waiting quota prompt.
    enum Item: ChecklistItem {
        case reminder(TaskDTO)
        case prompt(QuotaPromptDTO)

        /// A prompt is keyed by `prompt_key`, never its quota's id: a daily
        /// quota's prompts share one.
        var checklistKey: String {
            switch self {
            case .reminder(let task): return "r:\(task.id)"
            case .prompt(let prompt): return prompt.promptKey
            }
        }

        var isPrompt: Bool {
            if case .prompt = self { return true }
            return false
        }

        /// A reminder's priority, which Check all reads (RULE
        /// REM-BULK-SKIPS-HIGH); a prompt has none, whatever its quota's.
        var reminderPriority: Int? {
            if case .reminder(let task) = self { return task.priority }
            return nil
        }
    }

    typealias State = ChecklistState<Item>

    /// A period's rows: its reminders, then its waiting prompts.
    static func items(_ group: ReminderGroupDTO?) -> [Item] {
        (group?.reminders ?? []).map(Item.reminder) + (group?.waitingPrompts ?? []).map(Item.prompt)
    }

    /// The day's groups as one read of the `slotId` period's list.
    static func read(_ groups: [ReminderGroupDTO], slotId: Int) -> ChecklistRead<Item> {
        ChecklistRead(
            rows: items(groups.first { $0.slotKey == slotId }), unfinished: NagChecklist.UnfinishedPeriods(groups)
        )
    }

    /// The list before the fetch lands: nothing marked, nothing listed.
    static func opening() -> State { State(rows: [], load: .loading) }

    // MARK: - The move's period (RM-MOVE-NEXT)

    /// Where the move row sends the marked rows: the first unfinished period
    /// after this one, else the day's last period (`NagChecklist.firstPeriod`,
    /// the push checklist's rule — every row here shares the period).
    /// Over the whole day's unfinished periods, from the same read as the
    /// rows (`State.unfinished`); nil before the first one.
    /// Nil when this is the last period. A period missing from the cache
    /// counts as opened (its push came, so it has), and gets no last-period
    /// fallback (where it sits is unknown).
    static func moveTarget(
        for state: State, slotId: Int, slots: [TimeSlotDTO], now: Date, day: OpenTaskDay
    ) -> TimeSlotDTO? {
        guard let unfinished = state.unfinished else { return nil }
        let own = slots.filter { $0.id == slotId }
        return NagChecklist.firstPeriod(after: own, slots: slots, unfinished: unfinished, now: now, day: day)
    }

    // MARK: - The action rows (NCL-4, NCL-6)

    /// Marked: the commit ("Consider (3)", "Did", "Log (2)"), the move
    /// ("→ Afternoon · 4:00 PM (3)", when `moveTo` names a period), Consider
    /// all, Cancel. Nothing marked: Consider all, Cancel. Nothing waiting:
    /// Cancel. Consider all reads "Consider 10 · 2 High stay" when it leaves
    /// High or Urgent reminders, and is absent when nothing else is left to
    /// take (RULE REM-BULK-SKIPS-HIGH) or when it would take just the marked
    /// rows.
    static func actions(for state: State, moveTo target: TimeSlotDTO?) -> [TaskNotificationList.Row] {
        let cancel = TaskNotificationList.Row(identifier: NotificationAction.cancel, title: NotificationWords.cancel)
        if state.isEmpty { return [cancel] }
        var rows: [TaskNotificationList.Row] = []
        if let verb = NotificationWords.commitVerb(state.marked.map(\.mark)) {
            rows.append(TaskNotificationList.Row(
                identifier: NotificationAction.completeChecked,
                title: NotificationWords.counted(verb, state.markedCount)
            ))
            if let target {
                rows.append(TaskNotificationList.Row(
                    identifier: NagChecklist.moveIdentifier,
                    title: NotificationWords.counted(NagChecklist.moveTitle(target), state.markedCount)
                ))
            }
        }
        // Consider all leaves High and Urgent reminders (RULE
        // REM-BULK-SKIPS-HIGH): it says so once the list has loaded, and is
        // gone when they are all that waits. Before the list lands it is the
        // plain row (the press re-reads the period anyway).
        // Also gone when it would take exactly the marked rows: the commit
        // row above already says that.
        let sweep = considerAllSweep(state)
        if sweep.map({ $0.count > 0 && $0.count != state.markedCount }) ?? true {
            rows.append(TaskNotificationList.Row(
                identifier: NotificationAction.completeAll,
                title: sweep.map { BulkConsider.considerAllTitle(count: $0.count, stays: $0.stays) }
                    ?? NotificationWords.considerAll
            ))
        }
        return rows + [cancel]
    }

    /// What the Consider all row takes, from the list as loaded (nil before):
    /// every row but a High or Urgent reminder — and those too when ticked
    /// here by hand, which `ticked(_:)` sends along — and what stays. The
    /// marked rows are always among what it takes, so the same count means
    /// the same rows.
    static func considerAllSweep(_ state: State) -> (count: Int, stays: BulkConsider.Stays)? {
        guard state.load == .loaded else { return nil }
        let staying = state.rows.filter { !$0.bulkCheckable && state.mark(of: $0.checklistKey) == nil }
        return (state.rows.count - staying.count, BulkConsider.Stays.of(staying.compactMap(\.reminderPriority)))
    }

    /// The reminders ticked here, which Consider all sends whatever their
    /// priority (`APIClient.completeSlotReminders`' `ticked`): a row the user
    /// checked by hand is never left behind.
    static func ticked(_ state: State) -> Set<Int> {
        Set(state.marked.compactMap { entry -> Int? in
            if case .reminder(let task) = entry.item { return task.id }
            return nil
        })
    }

    // MARK: - The commit (NCL-4, NCL-5)

    enum CommitOutcome {
        /// The server acted on these. `periodEmpty`: nothing in the period is
        /// left waiting, so its banner no longer stands. A banner that stays
        /// keeps its old count (accepted: a delivered banner's words can't be
        /// edited, and the period's next push replaces it).
        case sent(reminderIds: [Int], promptKeys: [String], periodEmpty: Bool)
        case nothingMarked
        /// The re-check left nothing to send (or the server acted on
        /// nothing): reload with `groups`, the whole day's (the move row
        /// reads every period), stay open.
        case nothingLeft(groups: [ReminderGroupDTO])
        /// A refused batch (4xx — likeliest a prompt key from before
        /// midnight): reload, stay open.
        case refused
    }

    /// RULE NCL-5: RE-CHECK. Right before sending, the list is fetched again
    ///   and only rows still waiting are sent; nothing left → the list reloads
    ///   and the view stays open.
    /// Why: a row handled elsewhere (considered on another device, a prompt
    ///   from before midnight) must not refuse the batch or act twice.
    /// Ruling: none recorded (the design session, 2026-11-21).
    ///
    /// The marked rows, re-checked against the period as it is now, in ONE
    /// request: the commit's `bulk/complete`, or the move's
    /// `POST /api/reminders/move` to the period its row named. A row that left the period
    /// (considered elsewhere, a yesterday's prompt) is dropped rather than
    /// refusing the batch.
    static func commit(
        _ intent: NagChecklist.Intent, state: State, slotId: Int, api: PeriodChecklistAPI
    ) async throws -> CommitOutcome {
        let marked = state.marked
        guard !marked.isEmpty else { return .nothingMarked }
        do {
            let groups = try await api.fetchReminderGroups()
            let live = Set(items(groups.first { $0.slotKey == slotId }).map(\.checklistKey))
            let send = marked.filter { live.contains($0.item.checklistKey) }
            guard !send.isEmpty else { return .nothingLeft(groups: groups) }

            var ids: [Int] = []
            var prompts: [APIClient.PromptCommit] = []
            for (item, mark) in send {
                switch item {
                case .reminder(let task): ids.append(task.id)
                case .prompt(let prompt): prompts.append(APIClient.PromptCommit(key: prompt.promptKey, did: mark == .did))
                }
            }
            switch intent {
            case .commit:
                let affected = try await api.completeChecklist(ids: ids, prompts: prompts)
                guard affected > 0 else { return .nothingLeft(groups: groups) }
            case .move(let target):
                _ = try await api.moveForToday(ids: ids, promptKeys: prompts.map(\.key), slotId: target.id)
            }
            return .sent(reminderIds: ids, promptKeys: prompts.map(\.key), periodEmpty: live.count == send.count)
        } catch APIError.serverError(let code) where (400..<500).contains(code) {
            return .refused
        }
    }
}

/// The calls the period checklist makes — `APIClient`'s, behind a protocol so
/// `PeriodChecklistTests` can record them with a stub.
protocol PeriodChecklistAPI {
    /// Today's period groups from `GET /api/reminders`.
    func fetchReminderGroups() async throws -> [ReminderGroupDTO]
    /// `POST /api/tasks/bulk/complete` with `ids` and `prompts`; how many
    /// things the server acted on.
    func completeChecklist(ids: [Int], prompts: [APIClient.PromptCommit]) async throws -> Int
    /// `POST /api/reminders/move`.
    func moveForToday(ids: [Int], promptKeys: [String], slotId: Int) async throws -> APIClient.MoveResult
}

extension APIClient: PeriodChecklistAPI {
    func completeChecklist(ids: [Int], prompts: [APIClient.PromptCommit]) async throws -> Int {
        try await completeTasks(ids: ids, prompts: prompts).total
    }
}
