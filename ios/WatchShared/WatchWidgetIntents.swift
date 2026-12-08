import AppIntents
import Foundation
import WidgetKit

// The Smart Stack card's interactive buttons (`Button(intent:)`). Interactive
// widgets are supported in EVERY watchOS widget family from watchOS 11 on
// (WWDC24 "What's new in watchOS 11": "All watchOS widget families support
// interactivity") — note Apple's "Adding interactivity to widgets" page lists
// accessoryCircular/Rectangular "on iPhone and iPad" only, which is the iOS
// Lock Screen rule (inert while locked), not a watchOS restriction. Below
// watchOS 11 (this target's deployment floor is 10) the buttons still draw
// but do nothing; the whole-card `widgetURL` keeps the card useful there.
//
// Compiled into BOTH watch targets (see `WatchWidgetState`'s doc). They run
// in the widget extension's process — none sets `openAppWhenRun` — so there
// are no haptics here (`WKInterfaceDevice` is the app's, not the
// extension's). When `perform()` returns, WidgetKit guarantees a timeline
// reload (free, not budgeted), which is how the card advances: every intent
// finishes its server call and its App Group writes BEFORE returning.

/// ✓ — consider (check off) the reminder on the card. Same server call the
/// watch app's tap-to-consider makes (`APIClient.markDone` → `POST
/// /api/notifications/actions` `done`), so the two surfaces can't disagree
/// about what "considered" means.
struct ConsiderReminderIntent: AppIntent {
    static var title: LocalizedStringResource = "Check Off Reminder"
    static var isDiscoverable: Bool { false }

    @Parameter(title: "Reminder ID")
    var taskId: Int

    /// The card's items in order, as drawn (`ReminderCard.remainingKeys`):
    /// where a tap on a card that is already behind goes (`CardConsider`).
    @Parameter(title: "Card Order", default: [])
    var remainingKeys: [String]

    init() {}

    init(taskId: Int, remainingKeys: [String] = []) {
        self.taskId = taskId
        self.remainingKeys = remainingKeys
    }

    func perform() async throws -> some IntentResult {
        await CardConsider.perform(
            tapped: WatchWidgetState.itemKey(reminderId: taskId), remainingKeys: remainingKeys
        )
        return .result()
    }
}

/// The consider family of the card's buttons — ✓ on a reminder, ✓ on a
/// prompt, ○ on a segment row — acting on the item
/// `WatchWidgetState.considerTarget` names: the tapped one, or, when the
/// card hadn't repainted since the tapped item's own tap, the item after it
/// (2026-11-20; a repeat used to send done for the same reminder again, and
/// a repeating reminder advanced twice). Each verb is optimistic: tombstone
/// first and repaint from cache, so the card advances at once; the server
/// call; a write-through to the cache (so a reload whose own fetch fails
/// still shows the advance after the tombstone's TTL); a failure clears the
/// tombstone and the item honestly comes back on the post-perform reload.
enum CardConsider {
    static func perform(tapped: String, remainingKeys: [String]) async {
        WatchCache.installUndoRecorder()
        guard let key = WatchWidgetState.considerTarget(tapped: tapped, remainingKeys: remainingKeys)
        else { return }
        if key.hasPrefix("r:"), let id = Int(key.dropFirst(2)) {
            await considerReminder(id)
        } else if key.hasPrefix("s:"), let id = Int(key.dropFirst(2)) {
            await considerSegmentRow(id)
        } else {
            await considerPrompt(key)
        }
        if #available(watchOS 11.0, *) {
            WidgetCenter.shared.invalidateRelevance(ofKind: WatchWidgetState.kind)
        }
    }

    /// Same server call as the watch app's tap-to-consider (`markDone`).
    private static func considerReminder(_ taskId: Int) async {
        let claim = "consider-\(taskId)"
        guard WatchWidgetState.tryClaim(claim) else { return }
        defer { WatchWidgetState.releaseClaim(claim) }
        WatchWidgetState.stagePendingDone(taskId: taskId)
        WidgetCenter.shared.reloadTimelines(ofKind: WatchWidgetState.kind)
        do {
            try await APIClient.shared.markDone(taskId: taskId)
            WatchCache.markReminderConsidered(taskId: taskId)
            kickBannerReconcile()
        } catch {
            WatchWidgetState.clearPendingDone(taskId: taskId)
        }
    }

    /// A prompt considered (never `markDone`: the server refuses a done on
    /// a quota).
    static func considerPrompt(_ promptKey: String) async {
        let claim = "prompt-\(promptKey)"
        guard WatchWidgetState.tryClaim(claim) else { return }
        defer { WatchWidgetState.releaseClaim(claim) }
        await ActOnPromptCardIntent.act(promptKey: promptKey, did: false)
    }

    /// A segment row considered — `POST /api/task-segments/consider`,
    /// staged under its `s:<id>` key in the prompt map
    /// (`ReminderStackTimeline.applyingPending` reads it).
    private static func considerSegmentRow(_ taskId: Int) async {
        let key = "s:\(taskId)"
        guard WatchWidgetState.tryClaim(key) else { return }
        defer { WatchWidgetState.releaseClaim(key) }
        WatchWidgetState.stagePendingPrompt(key: key, did: false)
        WidgetCenter.shared.reloadTimelines(ofKind: WatchWidgetState.kind)
        do {
            try await APIClient.shared.considerSegmentTasks(ids: [taskId])
            WatchCache.editSegmentRow(taskId: taskId) { $0.consideredByTap() }
            kickBannerReconcile()
        } catch {
            WatchWidgetState.clearPendingPrompt(key: key)
        }
    }
}

/// ✓ (and ☐) on a quota PROMPT card (quota reminders, 2026-09-24). ✓ is
/// CONSIDERED — handled for today, no progress, the same verb ✓ is on a
/// reminder — and ☐ is DID IT (+1 and considered). Never `markDone`: the
/// server refuses a done on a quota. Keyed by `prompt_key`. Same optimistic
/// discipline as `ConsiderReminderIntent`: tombstone, repaint, server call,
/// write-through, clear on failure.
struct ActOnPromptCardIntent: AppIntent {
    static var title: LocalizedStringResource = "Quota Reminder"
    static var isDiscoverable: Bool { false }

    @Parameter(title: "Prompt Key")
    var promptKey: String

    @Parameter(title: "Did It", default: false)
    var did: Bool

    /// The card's items in order, as drawn (`CardConsider`).
    @Parameter(title: "Card Order", default: [])
    var remainingKeys: [String]

    init() {}

    init(promptKey: String, did: Bool, remainingKeys: [String] = []) {
        self.promptKey = promptKey
        self.did = did
        self.remainingKeys = remainingKeys
    }

    func perform() async throws -> some IntentResult {
        // ✓ is the consider family: a tap on a card that is behind goes on
        // to the next item (`CardConsider`).
        guard did else {
            await CardConsider.perform(tapped: promptKey, remainingKeys: remainingKeys)
            return .result()
        }
        WatchCache.installUndoRecorder()
        // ☐ on a card that is behind: this prompt's tap is still drawn, so
        // the tap is dropped rather than logging one more (2026-11-20).
        guard !WatchWidgetState.isPending(itemKey: promptKey) else { return .result() }
        let claim = "prompt-\(promptKey)"
        guard WatchWidgetState.tryClaim(claim) else { return .result() }
        defer { WatchWidgetState.releaseClaim(claim) }
        await Self.act(promptKey: promptKey, did: true)
        if #available(watchOS 11.0, *) {
            WidgetCenter.shared.invalidateRelevance(ofKind: WatchWidgetState.kind)
        }
        return .result()
    }

    /// Stage, send, write through; the caller holds the prompt's claim.
    static func act(promptKey: String, did: Bool) async {
        WatchWidgetState.stagePendingPrompt(key: promptKey, did: did)
        WidgetCenter.shared.reloadTimelines(ofKind: WatchWidgetState.kind)

        do {
            let result = did
                ? try await APIClient.shared.didPrompts(keys: [promptKey], source: .watch)
                : try await APIClient.shared.considerPrompts(keys: [promptKey])
            WatchCache.markPromptHandled(key: promptKey, did: did)
            // The quotas the server returned, into the cached task list the
            // watch app's Quotas page falls back to — server-true counts.
            if !result.tasks.isEmpty, let cached = WatchCache.loadTasks() {
                let byId = Dictionary(result.tasks.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
                WatchCache.saveTasks(cached.tasks.map { byId[$0.id] ?? $0 }, projects: cached.projects)
            }
            kickBannerReconcile()
        } catch {
            // Likeliest: a key from before midnight. The tombstone goes, and
            // the post-perform reload fetches today's prompts.
            WatchWidgetState.clearPendingPrompt(key: promptKey)
        }
    }
}

/// The circle on a TASK SEGMENT card (2026-10-10): "I saw it" — `POST
/// /api/task-segments/consider`, never a completion. Staged under the row's
/// `s:<id>` key in the prompt map (`ReminderStackTimeline.applyingPending`
/// reads it), so the card moves to the next row at once; a failure clears
/// it and the row comes back.
struct ConsiderSegmentCardIntent: AppIntent {
    static var title: LocalizedStringResource = "Consider Task"
    static var isDiscoverable: Bool { false }

    @Parameter(title: "Task ID")
    var taskId: Int

    /// The card's items in order, as drawn (`CardConsider`).
    @Parameter(title: "Card Order", default: [])
    var remainingKeys: [String]

    init() {}

    init(taskId: Int, remainingKeys: [String] = []) {
        self.taskId = taskId
        self.remainingKeys = remainingKeys
    }

    func perform() async throws -> some IntentResult {
        await CardConsider.perform(tapped: "s:\(taskId)", remainingKeys: remainingKeys)
        return .result()
    }
}

/// ☐ on a TASK SEGMENT card (2026-10-10): done — the ordinary completion
/// (`markDone`), `ConsiderReminderIntent`'s discipline: tombstone, repaint,
/// server call, write-through, clear on failure.
struct CompleteSegmentCardIntent: AppIntent {
    static var title: LocalizedStringResource = "Complete Task"
    static var isDiscoverable: Bool { false }

    @Parameter(title: "Task ID")
    var taskId: Int

    init() {}

    init(taskId: Int) {
        self.taskId = taskId
    }

    func perform() async throws -> some IntentResult {
        WatchCache.installUndoRecorder()
        // A card that is behind: this row's own tap is still drawn, so the
        // tap is dropped rather than sent twice (2026-11-20).
        guard !WatchWidgetState.isPending(itemKey: "s:\(taskId)") else { return .result() }
        let claim = "segment-done-\(taskId)"
        guard WatchWidgetState.tryClaim(claim) else { return .result() }
        defer { WatchWidgetState.releaseClaim(claim) }

        WatchWidgetState.stagePendingDone(taskId: taskId)
        WidgetCenter.shared.reloadTimelines(ofKind: WatchWidgetState.kind)
        do {
            try await APIClient.shared.markDone(taskId: taskId)
            WatchCache.editSegmentRow(taskId: taskId) { $0.left == nil ? $0.leaving(.done) : $0 }
            kickBannerReconcile()
        } catch {
            WatchWidgetState.clearPendingDone(taskId: taskId)
        }
        if #available(watchOS 11.0, *) {
            WidgetCenter.shared.invalidateRelevance(ofKind: WatchWidgetState.kind)
        }
        return .result()
    }
}

/// ⏭ — show the slot's next item (reminder or quota prompt) WITHOUT acting
/// on this one. Pure local state (`WatchWidgetState.skip`), no server call;
/// resets on its own when the slot or the day changes.
struct SkipReminderIntent: AppIntent {
    static var title: LocalizedStringResource = "Skip Reminder"
    static var isDiscoverable: Bool { false }

    /// The card item's key — `WatchWidgetState.itemKey(reminderId:)` for a
    /// reminder, the `prompt_key` for a quota prompt.
    @Parameter(title: "Item")
    var itemKey: String

    /// The on-screen slot's id (-1 for "Anytime") — the skip list is scoped
    /// to it.
    @Parameter(title: "Slot")
    var slotKey: Int

    /// Every still-waiting item key in that slot, in card order, so a skip
    /// that would leave nothing unskipped can wrap instead (see
    /// `WatchWidgetState.skip`). Passed in rather than re-read from cache so
    /// the decision is made against exactly what the user was looking at.
    @Parameter(title: "Remaining")
    var remainingKeys: [String]

    init() {}

    init(itemKey: String, slotKey: Int, remainingKeys: [String]) {
        self.itemKey = itemKey
        self.slotKey = slotKey
        self.remainingKeys = remainingKeys
    }

    func perform() async throws -> some IntentResult {
        WatchWidgetState.skip(itemKey: itemKey, slotKey: slotKey, remainingKeys: remainingKeys)
        return .result()
    }
}

/// "Snooze all → next period": the overdue sweep, exactly the call the watch
/// app's bulk sheet makes (`APIClient.snoozeOverdue(slot: "next")` → `POST
/// /api/tasks/bulk/snooze-overdue` with `slot: "next"`, resolved server-side;
/// P3 only once nothing lower is left, P4 never — docs/TASK-MODEL.md). The
/// server's real counts are recorded for the card's result view.
struct SnoozeOverdueNextPeriodIntent: AppIntent {
    static var title: LocalizedStringResource = "Defer Overdue to Next Period"
    static var isDiscoverable: Bool { false }

    /// The card's name for the target period ("Midday") at tap time, echoed
    /// back in the result so it can say where things went. Display only —
    /// the server resolves the actual time.
    @Parameter(title: "Target", default: "")
    var targetLabel: String

    init() {}

    init(targetLabel: String) {
        self.targetLabel = targetLabel
    }

    func perform() async throws -> some IntentResult {
        WatchCache.installUndoRecorder()
        await OverdueSweep.run(label: targetLabel.isEmpty ? nil : targetLabel) {
            try await APIClient.shared.snoozeOverdue(slot: "next", notify: false)
        }
        return .result()
    }
}

/// "+1h": the same overdue sweep, one hour from now snapped to the hour
/// (`delta_minutes: 60` on `POST /api/tasks/bulk/snooze-overdue` — the
/// server's "from now" for overdue tasks, the watch bulk sheet's "+1 hour").
/// The card's default action (Trent, 2026-09-28: "when things are overdue,
/// the default thing should be +1 hour"), beside ⏭ next period.
struct SnoozeOverduePlusHourIntent: AppIntent {
    static var title: LocalizedStringResource = "Defer Overdue One Hour"
    static var isDiscoverable: Bool { false }

    init() {}

    func perform() async throws -> some IntentResult {
        WatchCache.installUndoRecorder()
        await OverdueSweep.run(label: nil) {
            try await APIClient.shared.snoozeOverdue(deltaMinutes: 60, notify: false)
        }
        return .result()
    }
}

/// What both overdue-sweep intents do around their one API call: claim the
/// sweep so a double tap can't send two, record the server's real counts for
/// the card's result view, and drop what moved from the cache. Both intents
/// send `notify: false`: the card shows that result itself, so the server's
/// feedback push would repeat it (src/core/notifications/sweep-feedback.ts).
private enum OverdueSweep {
    static func run(label: String?, _ call: () async throws -> APIClient.BulkSnoozeResult) async {
        let claim = "snooze-overdue"
        guard WatchWidgetState.tryClaim(claim) else { return }
        defer { WatchWidgetState.releaseClaim(claim) }

        do {
            let result = try await call()
            WatchWidgetState.recordSnoozeResult(.init(
                at: Date(),
                tasksAffected: result.tasksAffected,
                snoozedHigh: result.snoozedHigh,
                skippedHigh: result.skippedHigh,
                skippedUrgent: result.skippedUrgent,
                targetLabel: label,
                queued: result.queued,
                queuedUntil: result.queuedUntil
            ))
            // Take what the sweep moved out of the cached task list, so a
            // reload whose own fetch fails can't fall back to the pre-snooze
            // overdue set and flip the card straight back into overdue mode.
            // Exactly the server's `moved_ids`; from an older server, the
            // guess from the counts (`BulkSnoozeResult.tasksLeft(after:)`).
            WatchCache.removeSweptOverdueTasks(after: result)
            // The moved tasks' delivered banners, and only theirs.
            await dismissNotificationsAfterSweep(result)
        } catch {
            // No result recorded: the card simply stays in overdue mode with
            // the buttons live for a retry.
        }
        if #available(watchOS 11.0, *) {
            WidgetCenter.shared.invalidateRelevance(ofKind: WatchWidgetState.kind)
        }
    }
}
