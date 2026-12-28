import UIKit
import UserNotifications
import WatchConnectivity
import WidgetKit

/// Handles APNs registration, notification permission, and push handling.
///
/// Notification categories are registered here so action buttons appear
/// even without the content extension (Phase 3 fallback).
///
/// Also manages WatchConnectivity to sync credentials to the Watch app.
/// The Watch has its own keychain (separate device), so credentials must
/// be transferred via WCSession.updateApplicationContext().
class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate, WCSessionDelegate {

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Migrate keychain items to kSecAttrAccessibleAfterFirstUnlock so they're
        // readable from lock screen notification actions and background contexts.
        KeychainHelper.migrateAccessibility(keys: ["serverURL", "bearerToken"])

        UNUserNotificationCenter.current().delegate = self
        registerNotificationCategories()
        requestNotificationPermission(application)
        activateWatchSession()

        // Refresh the cached time slots (fire-and-forget) so the slot-snooze
        // notification actions catch up to any change made elsewhere, without
        // blocking the initial (cache-only) category registration above on a
        // network round trip.
        Task { await refreshSlotActions() }

        return true
    }

    // MARK: - WatchConnectivity

    /// Activate WCSession so we can send credentials to the Watch app.
    /// Also sends current credentials if already configured (handles the case
    /// where the Watch app is installed after initial iPhone setup).
    private func activateWatchSession() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// Send credentials to Watch via application context.
    /// Called from AppConfig.configure() and on session activation.
    func sendCredentialsToWatch() {
        guard WCSession.isSupported(),
              WCSession.default.activationState == .activated,
              WCSession.default.isPaired,
              WCSession.default.isWatchAppInstalled else { return }

        guard let url = KeychainHelper.read(key: "serverURL"),
              let token = KeychainHelper.read(key: "bearerToken") else { return }

        do {
            try WCSession.default.updateApplicationContext([
                "serverURL": url,
                "bearerToken": token,
            ])
            print("[OpenTask] Sent credentials to Watch")
        } catch {
            print("[OpenTask] Failed to send credentials to Watch: \(error)")
        }
    }

    // MARK: - WCSessionDelegate

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        if let error = error {
            print("[OpenTask] WCSession activation failed: \(error)")
            return
        }
        // Send credentials on activation (in case Watch app was installed after setup)
        if activationState == .activated && AppConfig.shared.isConfigured {
            sendCredentialsToWatch()
        }
    }

    /// The watch app's "reconcile your banners" (2026-12-08,
    /// `WatchMessage.reconcileBanners`): a tap there landed, and a banner
    /// here may be stale — a period it emptied. The message wakes this app
    /// in the background; the reconcile runs under a background task, as on
    /// going to the background.
    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        guard message[WatchMessage.reconcileBanners] as? Bool == true else { return }
        DispatchQueue.main.async { self.reconcileBannersOnBackground() }
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) {
        // Re-activate for session switching (e.g., when user switches Watch)
        WCSession.default.activate()
    }

    /// Clear Watch credentials by sending empty context.
    /// Called during disconnect to ensure the Watch app resets to "Not Connected".
    func clearWatchCredentials() {
        guard WCSession.isSupported(),
              WCSession.default.activationState == .activated,
              WCSession.default.isPaired,
              WCSession.default.isWatchAppInstalled else { return }

        do {
            try WCSession.default.updateApplicationContext([
                "serverURL": "",
                "bearerToken": "",
            ])
            print("[OpenTask] Cleared Watch credentials")
        } catch {
            print("[OpenTask] Failed to clear Watch credentials: \(error)")
        }
    }

    // MARK: - Home Screen Quick Actions
    //
    // The scene's delegate class is `QuickActionSceneDelegate`, which receives
    // quick actions on cold launch (`connectionOptions.shortcutItem`) and warm
    // launch (`performActionFor`) — see its doc.

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        config.delegateClass = QuickActionSceneDelegate.self
        return config
    }

    /// Clear this device's delivered notifications when the app comes to the
    /// foreground — and, ONLY when there were some, the other devices' too.
    ///
    /// Why the cross-device part exists (e4d5a7c, 2026-02): a notification
    /// burst lands on every device at once (phone, Watch, web). Opening the
    /// app to deal with it should silence the copies everywhere, not leave
    /// the Watch chiming through the rest of the burst.
    ///
    /// Why it's narrowed (2026-09-24): it used to call `dismiss-all` on EVERY
    /// activation — every app open, every return from the app switcher,
    /// Control Center, a system alert — so merely glancing at the phone app
    /// wiped the Watch's and the web's notifications, including ones the user
    /// hadn't seen or dealt with. Now it fires only when THIS device had
    /// delivered notifications at the moment it became active: that is the
    /// "the user is responding to the burst" signal the feature was built on.
    /// No delivered notifications here means this device isn't the one the
    /// user is answering, so there is nothing to tell the others. A repeat
    /// activation (Control Center pulled down and back) finds the list already
    /// cleared by the first one and stays local.
    ///
    /// The local clear stays unconditional. (The macOS app never calls
    /// `dismiss-all` at all — see `MacAppDelegate`. The web app's own
    /// visibility-change `dismiss-all` in `AppLayout.tsx` skips itself inside
    /// either native shell, so this is the ONE place the phone app decides.)
    ///
    /// The badge is NOT zeroed here any more (2026-09-29). It used to be, on
    /// every activation, so opening the app — even for a second — wiped the
    /// badge while tasks were still overdue, and nothing put it back until the
    /// next push. Now activation asks the server for the Tasks page's own
    /// overdue count (`refreshBadgeFromServer()`, `GET /api/tasks/counts`)
    /// and shows that: the badge the user sees on leaving the app matches the
    /// red pill they were just looking at.
    func applicationDidBecomeActive(_ application: UIApplication) {
        let center = UNUserNotificationCenter.current()
        // Every banner goes below; a record left by a killed extension too.
        OpenLongPress.clear()
        Task { await refreshBadgeFromServer() }

        // Refresh the slot-snooze action list on every foreground too, not
        // just launch — slots are user-configurable and this app can stay
        // backgrounded for a long time.
        Task { await refreshSlotActions() }

        center.getDeliveredNotifications { delivered in
            center.removeAllDeliveredNotifications()

            guard !delivered.isEmpty, APIClient.shared.isConfigured else { return }
            Task {
                do {
                    try await APIClient.shared.dismissAllNotifications()
                } catch {
                    print("[OpenTask] Dismiss-all API error: \(error)")
                }
            }
        }
    }

    /// Going to the background: reconcile the banners delivered while the
    /// app was in front (`BannerReconcile`) — handled in the app, they are
    /// stale now, and no silent push may come to say so. Coming forward
    /// already cleared every older one. A background task keeps the request
    /// alive past the suspension. Called from `OpenTaskApp`'s scenePhase
    /// `.background` (the SwiftUI lifecycle's signal; not the UIKit callback,
    /// which a scene-based app may not get).
    func reconcileBannersOnBackground() {
        let application = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        task = application.beginBackgroundTask(withName: "BannerReconcile") {
            application.endBackgroundTask(task)
            task = .invalid
        }
        Task {
            await reconcileDeliveredBanners()
            if task != .invalid { application.endBackgroundTask(task) }
        }
    }

    // MARK: - Notification Permission

    private func requestNotificationPermission(_ application: UIApplication) {
        UNUserNotificationCenter.current().requestAuthorization(
            options: [.alert, .badge, .sound, .criticalAlert]
        ) { granted, error in
            if let error = error {
                print("[OpenTask] Notification permission error: \(error)")
                return
            }
            if granted {
                DispatchQueue.main.async {
                    application.registerForRemoteNotifications()
                }
            }
        }
    }

    // MARK: - APNs Token

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        let token = deviceToken.map { String(format: "%02.2hhx", $0) }.joined()
        #if DEBUG
        print("[OpenTask] APNs token: \(token)")
        #endif

        AppConfig.shared.deviceToken = token

        // Inject token into live WebView so the web app can register it via session cookie.
        // This handles the case where APNs token arrives after WebView has already loaded.
        // The CustomEvent wakes up the PreferencesProvider listener if it already mounted.
        DispatchQueue.main.async {
            let js = WebBridge.deviceInfoJS(token: token)
                + "window.dispatchEvent(new CustomEvent('opentask-device-token'));"
            WebViewManager.shared.webView?.evaluateJavaScript(js)
        }
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        print("[OpenTask] APNs registration failed: \(error)")
    }

    // MARK: - Notification Categories (delegated to Shared/NotificationConstants.swift)

    // MARK: - Silent Push (Background Notification)

    /// Called when a silent push arrives (content-available: 1).
    /// Used for server-initiated notification dismissal when tasks are snoozed/completed
    /// from another device or the web UI.
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        guard let type = userInfo["type"] as? String else {
            completionHandler(.noData)
            return
        }

        // Legacy: servers before 2026-09-29 sent the badge as a SILENT push
        // with the count in `badge`. Current servers send an alert-type push
        // carrying only `aps.badge`, which iOS applies itself and which never
        // reaches this method. Kept so this build still works against an
        // older server.
        if type == "badge-update", let badge = userInfo["badge"] as? Int {
            UNUserNotificationCenter.current().setBadgeCount(badge)
            print("[OpenTask] Badge updated to \(badge)")
            completionHandler(.newData)
            return
        }

        // Dismiss-all: user opened the app on another device, clear everything
        if type == "dismiss-all" {
            Task {
                await removeAllBanners()
                print("[OpenTask] Dismiss-all: cleared all delivered notifications")
                completionHandler(.newData)
            }
            return
        }

        // Dismiss specific tasks (and, when listed, specific quota prompts),
        // then reconcile every other delivered banner with the server
        // (`BannerReconcile`): iOS lets only some silent pushes through, so
        // the one that arrives cleans up for the ones that didn't.
        guard type == "dismiss" else {
            completionHandler(.noData)
            return
        }
        let taskIds = userInfo["taskIds"] as? [Int] ?? []
        let promptKeys = userInfo[QuotaNagKey.dismissPromptKeys] as? [String]

        Task {
            let removed = await removeDeliveredNotifications(forTaskIds: taskIds, promptKeys: promptKeys)
            if removed > 0 {
                print("[OpenTask] Dismissed \(removed) notifications for tasks \(taskIds)")
            }
            let reconciled = await reconcileDeliveredBanners()
            completionHandler(removed + reconciled == 0 ? .noData : .newData)
        }
    }

    // MARK: - Handle Notification Actions

    /// Called when user taps a notification action button (from lock screen or
    /// notification center), or the notification's body.
    ///
    /// Which server call each action makes, and which delivered banners go,
    /// is `NotificationActionRunner` (shared with the Mac, the Watch and the
    /// content extension). This keeps the phone's own part: opening the
    /// dashboard or the task in the web view on a body tap, and re-reading
    /// the badge from the server after a summary or task action (even a
    /// failed one) — not after a slot action, and not for a task push with no
    /// `taskId`. `SNOOZE_CUSTOM`/`SNOOZE_ALL_CUSTOM` never reach here: the
    /// content extension makes that call itself and dismisses without
    /// forwarding. A slot's "Complete checked" doesn't either — it only
    /// exists in the expanded checklist, which commits it itself.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let userInfo = response.notification.request.content.userInfo
        let categoryId = response.notification.request.content.categoryIdentifier

        // Handle silent dismiss pushes (shouldn't reach here, but guard anyway)
        if let type = userInfo["type"] as? String, type == "dismiss" {
            completionHandler()
            return
        }

        Task {
            var outcome: NotificationActionRunner.Outcome?
            do {
                let result = try await NotificationActionRunner.handle(response)
                outcome = result
                switch result {
                case .openDashboard:
                    WebViewManager.shared.navigate(path: "/")
                case .openSlot(let slotId):
                    // A period push: the dashboard, its Reminders card paged
                    // to that period (2026-11-09, src/lib/panel-lift.ts).
                    WebViewManager.shared.navigate(path: DeepLinkRouter.notificationSlotPath(slotId: slotId))
                case .openTask(let taskId):
                    // /?task=<id>: DashboardClient brings the row into view
                    // and selects it (no editor).
                    WebViewManager.shared.navigateToTask(taskId)
                case .openDeadlines:
                    // The deadlines nag: the Tasks card on the deadlines page.
                    WebViewManager.shared.navigate(path: DeepLinkRouter.notificationDeadlinesPath)
                case .openPrompt(let promptKey):
                    // A quota-prompt push: the dashboard, the prompt lifted
                    // to the top of its period in the Reminders card.
                    WebViewManager.shared.navigate(path: DeepLinkRouter.notificationPromptPath(promptKey: promptKey))
                case .promptDid:
                    // The app can't write the widget cache (WidgetStore lives
                    // in the widget extension), so ask WidgetKit to rebuild
                    // the timelines from the server — what every app-side
                    // change does (`QuickActionHandler`, leaving the app).
                    // The server's widget push follows too, but it is
                    // budgeted and can be skipped (ios/AGENTS.md § Widgets).
                    WidgetCenter.shared.reloadAllTimelines()
                case .promptDidStale(let promptKey):
                    // Nothing was logged: say so, as the web does.
                    postLocalNotice(
                        NotificationActionRunner.staleDidMessage, identifier: "prompt-stale-\(promptKey)"
                    )
                case .noPeriodLeft(let label):
                    // "→ Next period" on an item already in the day's last
                    // period: nothing sent, never past it (2026-12-10).
                    // Silent, like every local notice. `.nothingToMove`
                    // (no longer waiting) falls to `default`: quiet.
                    postLocalNotice(NotificationActionRunner.alreadyInLastMessage(label), identifier: "no-period-left")
                default:
                    break
                }
            } catch {
                print("[OpenTask] Notification action error (\(categoryId)): \(error)")
                if response.actionIdentifier == NotificationAction.moveNextPeriod {
                    postLocalNotice(NotificationActionRunner.moveFailedMessage, identifier: "move-failed")
                }
            }
            // The reconcile runs alongside the badge refresh, so the two
            // requests don't queue up inside iOS's background-action time.
            let acted = outcome
            async let reconciled: Void = NotificationActionRunner.reconcileAfter(acted)
            // A quota is never in the badge, so its push skips the refresh,
            // as a slot's does.
            if categoryId != NotificationCategory.slotReminder,
               NotificationCategory.twin(categoryId) != NotificationCategory.quotaNag,
               outcome != .missingTaskId {
                await refreshBadgeFromServer()
            }
            await reconciled
            completionHandler()
        }
    }

    /// Called when a notification arrives while the app is in the foreground.
    /// Suppresses all notifications when the app is open — the user is already looking
    /// at their task list. This also prevents the remaining notifications from a cron
    /// batch from chiming after the user opens the app from the first one.
    ///
    /// `.badge` is the one option kept: in the foreground iOS applies a push's
    /// `aps.badge` only if this handler asks for it. Without it, the server's
    /// badge-only push (and the badge on an overdue alert) would be dropped
    /// whenever the app is open, and the icon would keep a stale number.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.badge])
    }
}
