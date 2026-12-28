import Foundation
import UserNotifications

/**
 * THE BANNER RECONCILE (2026-11-10): ask the server which of this device's
 * delivered banners no longer stand, and remove those.
 *
 * Why: the server's `dismiss` silent push names only the tasks its own
 * mutation touched, and iOS budgets silent pushes to a few an hour, keeping
 * only the newest pending one. Twenty considers in ten seconds sent twenty
 * dismisses; at most one arrived, so most banners stayed on the lock screen
 * (Trent, 11-10). Now every `dismiss` that does arrive — and every move to
 * the background — makes the device send what each delivered banner carries
 * to `POST /api/notifications/stale` and remove what comes back, so one
 * arrival cleans every stale banner, however and wherever it was handled.
 * The rules are the server's (`src/core/notifications/stale.ts`).
 *
 * Also after every notification action that changed something (2026-12-08):
 * the app delegates' action buttons (`NotificationActionRunner.handle`) and
 * every long-press checklist commit in the content extension; and after a
 * check-off on a widget, the watch app or its Smart Stack card
 * (`kickBannerReconcile`, `WatchMessage`, coalesced by `ReconcileCoalescer`). Checking off a
 * period from another notification's checklist left that period's banner up
 * all evening (the Bedtime banner, Trent 12-07): the extension never brings
 * the app forward, and the dismiss push didn't arrive.
 *
 * Not on coming forward: the iPhone and the Mac already clear every banner
 * then. An older server (404) or no network: nothing is removed.
 */
enum BannerReconcile {
    /// The most banners one request asks about (the server's own cap).
    static let maxBanners = 100

    /// What the server's rules read from one banner, or nil for a banner
    /// they can't judge (no task, prompt, kind or period: a summary).
    static func descriptor(identifier: String, userInfo: [AnyHashable: Any]) -> [String: Any]? {
        var out: [String: Any] = ["id": identifier]
        if let taskId = userInfo["taskId"] as? Int { out["task_id"] = taskId }
        if let key = userInfo[QuotaNagKey.promptKey] as? String { out["prompt_key"] = key }
        if let icon = userInfo["icon"] as? String { out["icon"] = icon }
        if let kind = userInfo["kind"] as? String { out["kind"] = kind }
        if let slotId = userInfo["slot_id"] as? Int { out["slot_id"] = slotId }
        let judgeable = out["task_id"] != nil || out["prompt_key"] != nil
            || out["slot_id"] != nil || out["kind"] != nil
        return judgeable ? out : nil
    }

    /// The request's banners, in delivered order, capped.
    static func descriptors(_ delivered: [(identifier: String, userInfo: [AnyHashable: Any])]) -> [[String: Any]] {
        Array(delivered.compactMap { descriptor(identifier: $0.identifier, userInfo: $0.userInfo) }
            .prefix(maxBanners))
    }

    /// The identifiers to remove: the server's answer, limited to banners
    /// this device asked about (an answer never removes anything else).
    static func removable(_ stale: [String], asked banners: [[String: Any]]) -> [String] {
        let asked = Set(banners.compactMap { $0["id"] as? String })
        return stale.filter { asked.contains($0) }
    }

    /// What the server said of one banner; nil when it wasn't asked about.
    static func isStale(_ id: String, stale: [String], asked banners: [[String: Any]]) -> Bool? {
        banners.contains { $0["id"] as? String == id } ? stale.contains(id) : nil
    }
}

/// Remove delivered banners by identifier — every clean-up's one way to do
/// it, in every process. A banner a long-press is open on is spared and held
/// for the view's close (`OpenLongPress`, RULE NCL-7). Returns how many went.
@discardableResult
func removeBanners(_ ids: [String]) -> Int {
    let going = OpenLongPress.sparing(ids)
    if !going.isEmpty {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: going)
    }
    return going.count
}

/// A long-press closed with its banner's removal held: remove it now, unless
/// a newer push has taken its place. Asks for time to finish, since the
/// extension can be suspended once its view is gone.
func removeHeldBanner(_ held: OpenLongPress.Held) {
    runWithExpiringActivity(reason: "Clearing a handled banner") {
        let due = await UNUserNotificationCenter.current().deliveredNotifications().contains {
            $0.request.identifier == held.id && held.covers(deliveredAt: $0.date)
        }
        if due { removeBanners([held.id]) }
    }
}

/// Reconcile this device's delivered banners with the server; returns how
/// many were removed. Never throws: a failure removes nothing.
@discardableResult
func reconcileDeliveredBanners() async -> Int {
    await reconcile(asking: nil).removed
}

/// The reconcile after a press in a long-press on `pressed`: also whether
/// that banner is stale (nil: no answer, or one the server can't judge). It
/// is asked about even when it isn't in Notification Center yet (a banner
/// expanded as it came in).
func reconcileDeliveredBanners(asking pressed: UNNotificationRequest) async -> Bool? {
    await reconcile(asking: pressed).pressedIsStale
}

private func reconcile(asking pressed: UNNotificationRequest?) async -> (removed: Int, pressedIsStale: Bool?) {
    guard APIClient.shared.isConfigured else { return (0, nil) }
    var requests = await UNUserNotificationCenter.current().deliveredNotifications().map(\.request)
    if let pressed {
        requests.removeAll { $0.identifier == pressed.identifier }
        requests.insert(pressed, at: 0)
    }
    let banners = BannerReconcile.descriptors(requests.map {
        (identifier: $0.identifier, userInfo: $0.content.userInfo)
    })
    guard !banners.isEmpty else { return (0, nil) }
    do {
        let stale = try await APIClient.shared.staleBanners(banners)
        let removed = removeBanners(BannerReconcile.removable(stale, asked: banners))
        if removed > 0 { print("[OpenTask] Reconcile removed \(removed) of \(banners.count) banner(s)") }
        return (removed, pressed.flatMap { BannerReconcile.isStale($0.identifier, stale: stale, asked: banners) })
    } catch {
        print("[OpenTask] Reconcile failed: \(error)")
        return (0, nil)
    }
}

// MARK: - The watch's message (2026-12-08)

/// The key of the one WatchConnectivity message the watch app sends after a
/// tap of its own landed: "reconcile your banners". The phone answers it
/// in `AppDelegate.session(_:didReceiveMessage:)`; the watch sends it from
/// `askPhoneToReconcileBanners()`.
enum WatchMessage {
    static let reconcileBanners = "reconcileBanners"
}

// MARK: - Coalescing (2026-12-08)

/// One reconcile at a time, and at most one more after it: a burst of
/// check-offs (five taps on a widget, a run of watch taps) asks once while a
/// reconcile is out and once again when it finishes, never five times. A
/// request that arrives while one is running returns at once; the run in
/// progress repeats once to cover it, so the last change is always seen.
/// Foundation-only, so `ReconcileCoalescerTests` drives it with a stub.
actor ReconcileCoalescer {
    private let work: @Sendable () async -> Void
    private var running = false
    private var again = false

    init(_ work: @escaping @Sendable () async -> Void) {
        self.work = work
    }

    func request() async {
        if running {
            again = true
            return
        }
        running = true
        repeat {
            again = false
            await work()
        } while again
        running = false
    }
}

/// This process's coalesced reconcile.
let bannerReconcile = ReconcileCoalescer { await reconcileDeliveredBanners() }

/// The reconcile after a check-off in an app EXTENSION (a widget intent,
/// the Watch's Smart Stack card) — started, not awaited: intents run one at
/// a time, and a tap must not wait on a second request. As
/// `kickWidgetOutbox` does for its sends, it asks the system for time to
/// finish (`performExpiringActivity`; an activity assertion on macOS); cut
/// off, nothing is lost but this one cleanup — the next reconcile point
/// (a dismiss push, the app going to the background) still comes.
///
/// Whether iOS lets a widget extension read the app's delivered banners is
/// not proven (2026-12-08): if it can't, `deliveredNotifications()` comes
/// back empty and nothing is sent.
func kickBannerReconcile() {
    runWithExpiringActivity(reason: "Clearing stale banners") { await bannerReconcile.request() }
}

/// Start `work` detached, WITHOUT waiting for it, and ask the system for
/// time to finish it — an app extension's way (there is no
/// `beginBackgroundTask` in one). `performExpiringActivity`'s block runs on a
/// background queue and holds the assertion until `work` finishes; it is
/// called with `expired == true` straight away when the system can't grant
/// the time, so `work` starts unconditionally and the activity only asks
/// not to be suspended. macOS has no `performExpiringActivity`: an activity
/// assertion keeps the extension from being napped instead. Shared by the
/// widget outbox's drain (`kickWidgetOutbox`) and the reconcile.
func runWithExpiringActivity(reason: String, _ work: @escaping @Sendable () async -> Void) {
    #if os(macOS)
    Task.detached {
        let activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated], reason: reason)
        await work()
        ProcessInfo.processInfo.endActivity(activity)
    }
    #else
    let run = Task.detached { await work() }
    ProcessInfo.processInfo.performExpiringActivity(withReason: reason) { expired in
        guard !expired else { return }
        let finished = DispatchSemaphore(value: 0)
        Task.detached {
            await run.value
            finished.signal()
        }
        finished.wait()
    }
    #endif
}
