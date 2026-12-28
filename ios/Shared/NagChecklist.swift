import Foundation

/// THE CHECKLIST ON A REMINDER OR QUOTA PUSH (`REMINDER_NAG`, `QUOTA_NAG`;
/// 2026-11-21, rules NCL-1…8 of `NotificationChecklist`).
///
/// Trent: "anything that's currently not done or nagging has the ability to
/// defer. It would need to list which period it's from in case there's
/// something from early morning and from morning that I hadn't finished
/// with." Long-pressing a named reminder (or quota-prompt) push shows every
/// reminder and quota prompt waiting today in a period that has OPENED (never
/// Anytime): the pushed one first and checked, then the rest grouped by
/// period in day order, each wearing a small grey period label while the
/// rows span more than one period (NCL-8). The buttons:
/// - the commit — "Consider (N)", "Did (N)" (every mark a prompt's square)
///   or "Log (N)" for a mix (`NotificationWords.commitVerb`): ONE
///   `bulk/complete` with reminder `ids` and prompt `prompts`;
/// - the one-day move — "→ Afternoon · 4:00 PM (N)": to the first UNFINISHED
///   period after every checked row's own (`firstPeriod`): the earliest open
///   one that still has something waiting, else the next to open (Trent,
///   2026-12-27); with none, the day's last period ("→ Bedtime · 8:00 PM",
///   Trent 2026-12-10: "Only up to the last period"), the checked rows already
///   in it staying put; absent when every checked row is already in the last
///   period (a Bedtime reminder alone shows only the commit and Cancel);
/// - Cancel, last.
/// Foundation-only; `NagChecklistTests` pins it.
enum NagChecklist {

    /// One row: a reminder or prompt, and the period it is in today.
    struct Item: ChecklistItem {
        let item: PeriodChecklist.Item
        let slot: TimeSlotDTO

        var checklistKey: String { item.checklistKey }
        var isPrompt: Bool { item.isPrompt }
        var reminderPriority: Int? { item.reminderPriority }
    }

    typealias State = ChecklistState<Item>

    /// The pushed item's key: "r:<task id>" for a reminder, its `prompt_key`
    /// for a quota prompt.
    static func reminderKey(_ taskId: Int) -> String { "r:\(taskId)" }

    /// Opening: nothing listed yet, the pushed item marked (NCL-3); its row
    /// comes in with the list and keeps its mark while it is still waiting.
    static func opening(heldKey: String) -> State {
        State(rows: [], marks: [heldKey: .check], load: .loading, heldKey: heldKey)
    }

    // MARK: - Rows

    /// Every reminder, then every waiting prompt, of each period that has
    /// opened (within the OpenTask day), in day order; Anytime never.
    static func items(_ groups: [ReminderGroupDTO], now: Date, day: OpenTaskDay) -> [Item] {
        let opened = groups.compactMap { group -> (TimeSlotDTO, ReminderGroupDTO)? in
            guard let slot = group.slot, let start = slot.startMinutes,
                  day.minutesIntoDay(start) <= day.minutesIntoDay(of: now) else { return nil }
            return (slot, group)
        }
        .sorted { day.minutesIntoDay($0.0.startMinutes ?? 0) < day.minutesIntoDay($1.0.startMinutes ?? 0) }
        return opened.flatMap { slot, group in
            PeriodChecklist.items(group).map { Item(item: $0, slot: slot) }
        }
    }

    /// The day's groups as one read of this list.
    static func read(_ groups: [ReminderGroupDTO], now: Date, day: OpenTaskDay) -> ChecklistRead<Item> {
        ChecklistRead(rows: items(groups, now: now, day: day), unfinished: UnfinishedPeriods(groups))
    }

    /// RULE NCL-8: PERIOD NAMES. Rows from more than one period each end in a
    ///   small grey period label ("· Morning"), grouped in period order; rows
    ///   of one period carry none.
    /// Why: a reminder left over from an earlier period should say so.
    /// Ruling: Trent 2026-11-21: "It would need to list which period it's
    ///   from in case there's something from early morning and from morning
    ///   that I hadn't finished with."
    static func showsPeriodLabels(_ state: State) -> Bool {
        Set(state.rows.map(\.slot.id)).count > 1
    }

    // MARK: - The move's period (RM-MOVE-NEXT)

    /// The day's unfinished periods: those with anything this checklist would
    /// list, a High or Urgent reminder included (`PeriodChecklist.items`; the
    /// web's `unfinishedPeriods`). Its own type, so no caller can pass a
    /// stand-in for `firstPeriod`'s.
    struct UnfinishedPeriods: Equatable {
        private let ids: Set<Int>

        /// From the day's groups (`GET /api/reminders`): all of them, never
        /// one period's and never this list's rows. Periods still to open
        /// count too: one can open while the view is up, and must not read
        /// as finished then.
        init(_ groups: [ReminderGroupDTO]) {
            ids = Set(groups.filter { !PeriodChecklist.items($0).isEmpty }.compactMap(\.slot?.id))
        }

        func contains(_ slot: TimeSlotDTO) -> Bool { ids.contains(slot.id) }
    }

    /// Where the move row sends the marked rows (`firstPeriod`). Nil with
    /// nothing marked or every marked row already in the last period.
    /// Over the whole day's unfinished periods, from the same read as the
    /// rows (`State.unfinished`); nil before the first one.
    static func moveTarget(
        for state: State, slots: [TimeSlotDTO], now: Date, day: OpenTaskDay
    ) -> TimeSlotDTO? {
        let marked = state.marked
        guard !marked.isEmpty, let unfinished = state.unfinished else { return nil }
        return firstPeriod(
            after: marked.map(\.item.slot), slots: slots, unfinished: unfinished, now: now, day: day
        )
    }

    /// The first UNFINISHED period after the latest of `own`, within the
    /// OpenTask day: (1) the earliest that has already opened and still has
    /// something waiting; (2) with none, the next still to open; (3) with
    /// none, once the day's LAST period (the latest to open within the
    /// OpenTask day) has opened, that last period, unless every one of `own`
    /// is in it already — never past it, never tomorrow. Trent, 2026-12-27:
    /// "it goes to the next unfinished period, not to the next period that
    /// has not happened yet"; 2026-12-10: "You can't move things past the
    /// last period. Only up to the last period." The one rule behind this
    /// list's move row, the period checklist's (`PeriodChecklist.moveTarget`,
    /// 2026-12-05) and the banner button's
    /// (`NotificationActionRunner.moveToNextPeriod`). With `own` empty (a
    /// period this device doesn't know): only a period opening after now.
    /// (restates RULE RM-MOVE-NEXT, home: src/lib/reminder-move.ts)
    static func firstPeriod(
        after own: [TimeSlotDTO], slots: [TimeSlotDTO], unfinished: UnfinishedPeriods, now: Date, day: OpenTaskDay
    ) -> TimeSlotDTO? {
        let nowInto = day.minutesIntoDay(of: now)
        let latestOwn = own.compactMap { $0.startMinutes.map(day.minutesIntoDay) }.max() ?? nowInto
        let later = slots
            .compactMap { slot in slot.startMinutes.map { (slot: slot, into: day.minutesIntoDay($0)) } }
            .filter { $0.into > latestOwn }
            .sorted { $0.into < $1.into }
        // THE FLIP POINT: to prefer the current period over the next to open
        // when every opened one is finished, fall back to
        // `later.last(where: { $0.into <= nowInto })` here (and in
        // `nextPeriodMove`, src/lib/reminder-move.ts).
        if let open = later.first(where: { $0.into <= nowInto && unfinished.contains($0.slot) }) { return open.slot }
        if let next = later.first(where: { $0.into > nowInto }) { return next.slot }
        guard let last = lastPeriod(slots: slots, day: day),
              let lastInto = last.startMinutes.map(day.minutesIntoDay), nowInto >= lastInto,
              !own.isEmpty, !own.allSatisfy({ $0.id == last.id })
        else { return nil }
        return last
    }

    /// The day's last period: the one that opens latest within the OpenTask
    /// day (a 01:00 period after a 03:00 day start is the last). Nil with no
    /// timed period.
    static func lastPeriod(slots: [TimeSlotDTO], day: OpenTaskDay) -> TimeSlotDTO? {
        slots
            .compactMap { slot in slot.startMinutes.map { (slot, day.minutesIntoDay($0)) } }
            .max { $0.1 < $1.1 }?
            .0
    }

    /// Whether the named pushes offer "→ Next period" at all: while the day
    /// has two periods or more. A list registered after the last period
    /// opened still moves a leftover into it (2026-12-10); one already in the
    /// last period sends nothing and says so
    /// (`NotificationActionRunner.alreadyInLastMessage`).
    static func offersMove(slots: [TimeSlotDTO]) -> Bool {
        slots.filter { $0.startMinutes != nil }.count > 1
    }

    /// The registered buttons of a named push's category (the banner's
    /// fixed list, not this checklist): a reminder's Consider (the `DONE`
    /// identifier), a prompt's Consider and Did, then "→ Next period" while
    /// `offersMove` — except on the last-period twins (`REMINDER_NAG_LAST`,
    /// `QUOTA_NAG_LAST`, 2026-12-14, RULE NAMED-PUSH-LAST in
    /// `src/core/notifications/apns.ts`), which never carry it: the server
    /// sends them only for an item already in the day's last period. Empty
    /// for any other category. Foundation-only, so the logic tests pin it;
    /// `registerNotificationCategories` turns it into actions.
    static func registeredActions(category: String, offersMove: Bool) -> [TaskNotificationList.Row] {
        let move = TaskNotificationList.Row(identifier: moveIdentifier, title: "\u{2192} Next period")
        let consider = TaskNotificationList.Row(identifier: NotificationAction.done, title: NotificationWords.consider)
        let promptRows = [
            TaskNotificationList.Row(identifier: NotificationAction.considered, title: NotificationWords.consider),
            TaskNotificationList.Row(identifier: NotificationAction.didIt, title: NotificationWords.did),
        ]
        switch category {
        case NotificationCategory.reminderNag: return [consider] + (offersMove ? [move] : [])
        case NotificationCategory.quotaNag: return promptRows + (offersMove ? [move] : [])
        case NotificationCategory.reminderNagLast: return [consider]
        case NotificationCategory.quotaNagLast: return promptRows
        default: return []
        }
    }

    // MARK: - The action rows (NCL-4, NCL-6)

    static let moveIdentifier = NotificationAction.moveNextPeriod

    /// The commit, the move while `moveTo` (`moveTarget`) names a period, Cancel.
    static func actions(
        for state: State, moveTo target: TimeSlotDTO?
    ) -> [TaskNotificationList.Row] {
        let cancel = TaskNotificationList.Row(identifier: NotificationAction.cancel, title: NotificationWords.cancel)
        let marked = state.marked
        guard let verb = NotificationWords.commitVerb(marked.map(\.mark)) else { return [cancel] }
        var rows = [TaskNotificationList.Row(
            identifier: NotificationAction.completeChecked,
            title: NotificationWords.counted(verb, marked.count)
        )]
        if let target {
            // The rows already in the target stay put (into the day's last
            // period, 2026-12-10), so the count is the ones that go.
            let going = marked.filter { $0.item.slot.id != target.id }.count
            rows.append(TaskNotificationList.Row(
                identifier: moveIdentifier,
                title: NotificationWords.counted(moveTitle(target), going)
            ))
        }
        return rows + [cancel]
    }

    /// "→ Afternoon · 4:00 PM".
    static func moveTitle(_ slot: TimeSlotDTO) -> String {
        "\u{2192} \(slot.label) \u{00B7} \(clock(slot))"
    }

    /// A period's start as the app writes a time ("4:00 PM").
    static func clock(_ slot: TimeSlotDTO) -> String {
        guard let minutes = slot.startMinutes,
              let date = Calendar.current.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: Date())
        else { return slot.startTime }
        return DateHelpers.formatShortTime(date)
    }

    // MARK: - The commit (NCL-4, NCL-5)

    enum Intent: Equatable {
        case commit
        /// The one-day move, to the period its row NAMED when it was pressed:
        /// the destination is worked out once, for the title, so a period
        /// that opened or was finished since can't send the rows anywhere
        /// the button didn't say.
        case move(to: TimeSlotDTO)
    }

    enum CommitOutcome {
        /// The server acted; clear these banners. `removesOwnBanner`: the
        /// pushed item was one of them, so the pressed banner no longer
        /// stands (it goes when the view closes, NCL-7).
        case sent(reminderIds: [Int], promptKeys: [String], removesOwnBanner: Bool)
        case nothingMarked
        /// The re-check left nothing to send: reload with `groups`, stay open.
        case nothingLeft(groups: [ReminderGroupDTO])
        /// A refused batch (4xx): reload, stay open.
        case refused
    }

    /// The marked rows, re-checked against today's periods as they are now,
    /// in ONE request: the commit's `bulk/complete`, or the move.
    /// (restates RULE NCL-5, home: ios/Shared/PeriodChecklist.swift)
    static func commit(
        _ intent: Intent, state: State, now: Date, day: OpenTaskDay, api: NagChecklistAPI
    ) async throws -> CommitOutcome {
        let marked = state.marked
        guard !marked.isEmpty else { return .nothingMarked }
        do {
            let groups = try await api.fetchReminderGroups()
            let live = Dictionary(
                items(groups, now: now, day: day).map { ($0.checklistKey, $0) }, uniquingKeysWith: { a, _ in a }
            )
            var send = marked.compactMap { entry in live[entry.item.checklistKey].map { ($0, entry.mark) } }
            guard !send.isEmpty else { return .nothingLeft(groups: groups) }
            // A row already in the move's period (the day's last, 2026-12-10,
            // or moved there elsewhere) stays where it is: the server refuses
            // the whole move for it. So does one moved PAST it on another
            // device: Next period never takes an item back.
            if case .move(let target) = intent {
                let into = { (slot: TimeSlotDTO) in slot.startMinutes.map(day.minutesIntoDay) ?? 0 }
                send = send.filter { $0.0.slot.id != target.id && into($0.0.slot) < into(target) }
                guard !send.isEmpty else { return .nothingLeft(groups: groups) }
            }

            var ids: [Int] = []
            var prompts: [APIClient.PromptCommit] = []
            for (item, mark) in send {
                switch item.item {
                case .reminder(let task): ids.append(task.id)
                case .prompt(let prompt): prompts.append(APIClient.PromptCommit(key: prompt.promptKey, did: mark == .did))
                }
            }
            let keys = prompts.map(\.key)
            let own = state.heldKey.map { held in send.contains { $0.0.checklistKey == held } } ?? false

            switch intent {
            case .commit:
                let affected = try await api.completeChecklist(ids: ids, prompts: prompts)
                guard affected > 0 else { return .nothingLeft(groups: groups) }
            case .move(let target):
                _ = try await api.moveForToday(ids: ids, promptKeys: keys, slotId: target.id)
            }
            return .sent(reminderIds: ids, promptKeys: keys, removesOwnBanner: own)
        } catch APIError.serverError(let code) where (400..<500).contains(code) {
            return .refused
        }
    }
}

/// The calls the push checklist makes — `APIClient`'s, behind a protocol so
/// `NagChecklistTests` can record them with a stub.
protocol NagChecklistAPI {
    /// Today's period groups from `GET /api/reminders`.
    func fetchReminderGroups() async throws -> [ReminderGroupDTO]
    func completeChecklist(ids: [Int], prompts: [APIClient.PromptCommit]) async throws -> Int
    /// `POST /api/reminders/move`.
    func moveForToday(ids: [Int], promptKeys: [String], slotId: Int) async throws -> APIClient.MoveResult
}

extension APIClient: NagChecklistAPI {
    func fetchReminderGroups() async throws -> [ReminderGroupDTO] {
        try await fetchReminders().groups
    }
}
