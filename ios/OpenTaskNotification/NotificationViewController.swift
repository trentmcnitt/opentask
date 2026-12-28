import UIKit
import SwiftUI
import UserNotifications
import UserNotificationsUI
import os

/// The long-press's sizes in the device log (2026-11-21): the height the view
/// asks for and the height iOS gives it, so a phone can say how tall the
/// expanded notification may get before it clips. Read with
/// `idevicesyslog -p OpenTaskNotification -m "long-press size"` (time-bounded).
private let sizeLog = Logger(subsystem: "io.mcnitt.opentask.notification", category: "size")

/// Notification Content Extension — displays the interactive snooze grid
/// when the user long-presses a task notification.
///
/// Handles these notification categories (the named pushes REMINDER_NAG and
/// QUOTA_NAG, with their _LAST twins, open the push checklist too):
/// - **TASK_REMINDER**: the overdue checklist (2026-11-21, `OverdueChecklist`,
///   TNC-1…10) over the grid — the pressed task first and checked, the user's
///   other overdue tasks under it; Done and every time act on the checked
///   set; with more than one listed, "All → Next period" and "All +1 hour"
///   sweep every overdue task (TNC-10). The grid counts from the task's own
///   time.
/// - **TASK_SUMMARY**: the same checklist with no held row and nothing
///   checked, the All rows with it. The grid counts from now.
/// - **SLOT_REMINDER**: a §6 period — the period checklist (`PeriodChecklist`,
///   `PeriodChecklistView`) instead of the grid, committed with one bulk
///   request, or moved to a later period today with one
///   `POST /api/reminders/move` (2026-12-05). Both checklists are the shared
///   one (`NotificationChecklist`).
/// - **DEADLINES_NAG** (2026-12-15): today's Due page, read-only
///   (`DeadlinesNagList`, `DeadlinesListView`, RULE DUE-LONGPRESS) — the
///   shared checklist in its read-only mode, no action buttons; a body tap
///   is forwarded to the app, which opens the Due page.
///
/// Communication flow:
/// 1. User long-presses notification → iOS calls didReceive(_:) with payload
/// 2. User taps grid button / checklist row → the staged state updates the action
///    buttons via extensionContext (staging only — a SwiftUI button NEVER commits)
/// 3. User taps action button → didReceive(_:completionHandler:) fires API call
/// 4. Whatever the list, the answer goes through one place (`settle`, RULE
///    NCL-7, 2026-12-27): after a success the view stays open with what still
///    waits, the list and buttons rebuilt from the server and the delivered
///    banners reconciled, and closes by itself once nothing does; a failure
///    stays open and says so
class NotificationViewController: UIViewController, UNNotificationContentExtension {

    /// Typed as the base class because the root view differs by category
    /// (snooze grid vs. reminder checklist); only `view` is used from here.
    private var hostingController: UIViewController?

    /// The grid's base: the held task's own time, or now on a summary (TNC-9).
    private var dueAt: String = ""
    /// The time picked in the grid, for the checked set; nil = none picked.
    private var selectedDueAt: String?
    private var hasReceivedInitialNotification = false

    /// True when displaying a TASK_SUMMARY notification (no held task).
    private var isBulkMode = false

    /// The overdue checklist (TASK_REMINDER and TASK_SUMMARY).
    private var overdueModel: OverdueChecklistModel?

    // §6.1 batch checklist state
    /// An action's request is out (`didReceive(_:completionHandler:)`).
    private var actionInFlight = false
    private var checklistModel: PeriodChecklistModel?
    /// The checklist on a named reminder or quota-prompt push (`NagChecklist`).
    private var nagModel: NagChecklistModel?
    /// The deadlines nag's read-only list (`DEADLINES_NAG`, RULE DUE-LONGPRESS).
    private var deadlinesModel: DeadlinesListModel?
    /// The open notification's identifier, nil once the view has closed:
    /// `ChecklistMemory`'s key, and the banner nothing may remove meanwhile.
    private var openId: String?
    /// The pressed banner no longer stands (its item was handled, or the
    /// server calls it stale) while other rows still wait: it goes when the
    /// view closes, not before — removing the banner a long-press is open on
    /// could take the view down with it (NCL-7).
    private var ownBannerSpent = false
    /// Which read of the list is the newest: an older one's answer (the
    /// opening fetch, landing after a press acted) is thrown away, or it
    /// would put handled rows back.
    private var listRead = 0

    // MARK: - Lifecycle

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        // Content taller than the granted height clips at the bottom rather
        // than drawing past the extension's bounds (see `install(hosting:)`).
        view.clipsToBounds = true
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if ownBannerSpent, let openId { removeBanner(openId) }
        ownBannerSpent = false
        openId = nil
        listRead += 1

        // Reset state so the next long-press rebuilds the grid and action buttons fresh.
        // iOS reuses the extension instance for the same notification, so without this
        // the custom action buttons (e.g., "+3hr") persist even though the grid resets.
        hasReceivedInitialNotification = false
        isBulkMode = false
        overdueModel = nil
        selectedDueAt = nil

        // Staged check-marks are discarded with the view: an unseen checklist
        // must never commit rows the user staged in a previous expansion —
        // the overdue checklist's checks included (`overdueModel`, above).
        // The next expansion's `didReceive` rebuilds the view and its action
        // list from scratch.
        checklistModel = nil
        nagModel = nil
        deadlinesModel = nil
    }

    // MARK: - UNNotificationContentExtension

    /// Called when the notification is expanded (long-press) and again for each
    /// subsequent notification that arrives while the extension is visible.
    /// We lock to the first notification so the UI stays stable while the user
    /// is interacting with it — a burst of incoming notifications must not
    /// swap the task out from under them.
    func didReceive(_ notification: UNNotification) {
        if hasReceivedInitialNotification { return }
        hasReceivedInitialNotification = true

        openId = notification.request.identifier
        ownBannerSpent = false
        let userInfo = notification.request.content.userInfo
        let title = notification.request.content.title
        // A last-period twin (`REMINDER_NAG_LAST`, `QUOTA_NAG_LAST`,
        // 2026-12-14) opens the same push checklist as its twin.
        let categoryId = NotificationCategory.twin(notification.request.content.categoryIdentifier)

        isBulkMode = categoryId == NotificationCategory.taskSummary

        // Remove existing hosting controller if re-receiving
        hostingController?.view.removeFromSuperview()
        hostingController?.removeFromParent()

        if categoryId == NotificationCategory.slotReminder {
            presentSlotChecklist(userInfo: userInfo, fallbackTitle: title)
            return
        }
        if categoryId == NotificationCategory.reminderNag || categoryId == NotificationCategory.quotaNag {
            presentNagChecklist(userInfo: userInfo, isPrompt: categoryId == NotificationCategory.quotaNag)
            return
        }
        if categoryId == NotificationCategory.deadlinesNag {
            presentDeadlinesList()
            return
        }

        presentOverdueChecklist(userInfo: userInfo, title: title)
    }

    /// Pin a SwiftUI hosting controller to the extension's top and sides.
    ///
    /// The BOTTOM pin is deliberately below required priority (2026-09-24,
    /// the grouped-checklist overlap): a required top+bottom pin forces the
    /// SwiftUI view to exactly the extension's CURRENT height, and whenever
    /// that lagged the content — the live fetch landing, a stacked/grouped
    /// notification expanding at a different width, large Dynamic Type —
    /// SwiftUI compressed the checklist and its rows drew over each other.
    /// Now the hosting view keeps its own (intrinsic) height and the
    /// extension's frame follows `preferredContentSize`; a transient
    /// mismatch clips at the bottom instead of overlapping.
    private func install(hosting: UIViewController) {
        hosting.view.translatesAutoresizingMaskIntoConstraints = false
        hosting.view.backgroundColor = .clear
        if let swiftUIHost = hosting as? any SizingHost {
            swiftUIHost.enableContentSizing()
        }

        addChild(hosting)
        view.addSubview(hosting.view)
        hosting.didMove(toParent: self)

        let bottom = hosting.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        // Just BELOW the hosting view's default vertical content hugging
        // (250): if iOS grants MORE height than the content needs, the view
        // keeps its content height pinned to the top instead of stretching
        // (which would centre the fixed-size checklist with gaps).
        bottom.priority = UILayoutPriority(UILayoutPriority.defaultLow.rawValue - 1)
        NSLayoutConstraint.activate([
            hosting.view.topAnchor.constraint(equalTo: view.topAnchor),
            hosting.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            hosting.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bottom,
        ])

        hostingController = hosting
    }

    /// The hosting controller reports a new ideal size whenever its SwiftUI
    /// content changes (`sizingOptions` includes `.preferredContentSize`) —
    /// re-measure then, rather than only when a caller remembers to.
    override func preferredContentSizeDidChange(forChildContentContainer container: UIContentContainer) {
        super.preferredContentSizeDidChange(forChildContentContainer: container)
        updatePreferredContentSize()
    }

    // MARK: - Slot Checklist (§6.1)

    /// Build the period checklist for a SLOT_REMINDER notification
    /// (`PeriodChecklist`, on the shared checklist, NCL-1…7).
    ///
    /// The push carries only the period's identity and a count — the rows are
    /// fetched live here, because between "period opened" and "user
    /// long-pressed" the set can change, and a checklist that completes a
    /// stale row is the exact failure this surface exists to avoid.
    private func presentSlotChecklist(userInfo: [AnyHashable: Any], fallbackTitle: String) {
        let slotId = userInfo[SlotReminderKey.slotId] as? Int ?? -1
        let label = userInfo[SlotReminderKey.slotLabel] as? String ?? fallbackTitle
        let expected = userInfo[SlotReminderKey.reminderCount] as? Int ?? 0

        let model = PeriodChecklistModel(slotId: slotId, slotLabel: label, expectedCount: expected)
        checklistModel = model
        open(model, onScreen: { $0.checklistModel }, setActions: { $0.setSlotActions() }) {
            UIHostingController(rootView: PeriodChecklistView(model: model))
        }
    }

    // MARK: - Every checklist that acts: opening and reading

    /// Wire a checklist up, put back what was kept for this notification,
    /// show it, and read its list. `onScreen`: this kind's model on screen now
    /// (iOS reuses this controller, and a request can outlive a view).
    private func open<List: LongPressChecklist>(
        _ model: List,
        onScreen: @escaping (NotificationViewController) -> List?,
        setActions: @escaping (NotificationViewController) -> Void,
        view: () -> UIViewController
    ) {
        model.onChange = { [weak self, weak model] in
            guard let self, let model, onScreen(self) === model else { return }
            setActions(self)
            updatePreferredContentSize()
            rememberChecklist(marks: model.list.marks, page: model.list.page)
        }
        model.onRetry = { [weak self, weak model] in
            if let model { self?.retry(model) }
        }
        if let kept = recallChecklist() { model.edit { $0.restore(marks: kept.marks, page: kept.page) } }
        install(hosting: view())
        setActions(self)
        listRead += 1
        let read = listRead
        Task {
            do {
                let rows = try await model.fetch()
                if read == listRead { model.edit { $0.apply(fetched: rows) } }
            } catch {
                print("[OpenTask] Checklist load error: \(error)")
                if read == listRead { model.edit { $0.fetchFailed() } }
            }
        }
    }

    /// Read the list again after a press, and what that means for the view
    /// (`ChecklistAfterSuccess.reloaded`). Superseded by a newer read or a
    /// closed view: nothing to change.
    private func reload<List: LongPressChecklist>(_ model: List) async -> ChecklistAfterSuccess.Next {
        listRead += 1
        let read = listRead
        var rows: [List.Item]?
        do {
            rows = try await model.fetch()
        } catch {
            print("[OpenTask] Checklist refresh error: \(error)")
        }
        guard read == listRead else { return .stay }
        var next = ChecklistAfterSuccess.Next.stay
        model.edit { next = ChecklistAfterSuccess.reloaded(&$0, with: rows) }
        return next
    }

    /// "Try again" on a stale list: a read, never a request that acts. The
    /// one-at-a-time guard covers it too.
    private func retry<List: LongPressChecklist>(_ model: List) {
        guard !actionInFlight, let id = openId else { return }
        actionInFlight = true
        Task {
            let next = await reload(model)
            actionInFlight = false
            if next == .close {
                finish(id)
                extensionContext?.dismissNotificationContentExtension()
            }
        }
    }

    /// The action list for what is marked (`PeriodChecklist.actions`):
    /// Consider / Did / Log (N), → <period> (N), Consider all, Cancel.
    private func setSlotActions() {
        guard let model = checklistModel else { return }
        let target = PeriodChecklist.moveTarget(
            slotId: model.slotId, slots: TimeSlotStore.cachedSlots, now: Date(), day: DayStartStore.current
        )
        offer(PeriodChecklist.actions(for: model.state, moveTo: target), for: model.list)
    }

    /// The live menu for a list: only Cancel while it is stale
    /// (`ChecklistAfterSuccess.offered`).
    private func offer<Item>(_ rows: [TaskNotificationList.Row], for list: ChecklistState<Item>) {
        extensionContext?.notificationActions = notificationActions(ChecklistAfterSuccess.offered(rows, for: list))
    }

    /// Called when the user taps an action button while the extension is visible.
    ///
    /// Each checklist says what its button sends (`pressPeriod`, `pressNag`,
    /// `pressOverdue`); `settle` does the rest. None is forwarded to the app: the
    /// extension made the call, and `.dismissAndForwardAction` would make the
    /// AppDelegate run it a second time.
    func didReceive(
        _ response: UNNotificationResponse,
        completionHandler originalCompletion: @escaping (UNNotificationContentExtensionResponseOption) -> Void
    ) {
        // One action at a time: a second tap while a commit (and the
        // reconcile and reload after it) is still out is answered `.doNotDismiss` and
        // sends nothing — the overdue checklist's unloaded-list shortcut
        // would otherwise send the same Done twice and step a repeating task
        // two occurrences.
        guard !actionInFlight else {
            originalCompletion(.doNotDismiss)
            return
        }
        actionInFlight = true
        // The only place iOS is answered, once per press.
        Task {
            let option = await answer(response)
            actionInFlight = false
            originalCompletion(option)
        }
    }

    private func answer(_ response: UNNotificationResponse) async -> UNNotificationContentExtensionResponseOption {
        let bodyTap = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        if let model = checklistModel {
            // A body tap opens the app; forwarding is safe because nothing
            // was sent here (the push checklist and the Due page too).
            if bodyTap { return .dismissAndForwardAction }
            return await settle(model, response) { try await self.pressPeriod(response.actionIdentifier, model) }
        }
        if let model = nagModel {
            if bodyTap { return .dismissAndForwardAction }
            return await settle(model, response) { try await self.pressNag(response.actionIdentifier, model) }
        }
        if deadlinesModel != nil {
            // Read-only (RULE DUE-LONGPRESS): no buttons, nothing to send. The
            // app opens the Due page (`NotificationActionRunner`'s
            // `.openDeadlines`).
            return bodyTap ? .dismissAndForwardAction : .doNotDismiss
        }
        if let model = overdueModel {
            // Not forwarded (as before the checklist).
            if bodyTap { return .dismiss }
            return await settle(model, response) { try await self.pressOverdue(response, model) }
        }
        // A button with no checklist behind it: nothing was sent, so nothing
        // may look handled.
        return bodyTap ? .dismiss : .doNotDismiss
    }

    // MARK: - After a press (RULE NCL-7)

    /// One press on any checklist, from its request to iOS's answer. Never
    /// more than one request that acts: nothing after `press` sends it again.
    ///
    /// Anything short of the server acting keeps the view open: a failure
    /// must never look like a success. After a success the acted rows leave
    /// at once; then the other banners go, and the reconcile and the reload
    /// run together, both awaited (once iOS has its answer the extension can
    /// be suspended). The reconcile catches a banner this left stale
    /// ELSEWHERE (the Bedtime banner, Trent 12-07): a commit here never
    /// foregrounds the app, and the silent `dismiss` push is budgeted.
    private func settle<List: LongPressChecklist>(
        _ model: List, _ response: UNNotificationResponse, press: () async throws -> ChecklistPress<List.Item>
    ) async -> UNNotificationContentExtensionResponseOption {
        let request = response.notification.request
        let id = request.identifier
        model.edit { $0.say(nil) }
        let result: ChecklistPress<List.Item>
        do {
            result = try await press()
        } catch {
            print("[OpenTask] Checklist commit error: \(error)")
            model.edit { $0.say(ChecklistAfterSuccess.failed) }
            return .doNotDismiss
        }

        var next = ChecklistAfterSuccess.Next.stay
        switch result {
        case .nothing:
            return .doNotDismiss
        case .cancel:
            // NCL-6, TNC-8: close and remove this banner; nothing sent.
            next = .close
        case .nothingLeft(let rows):
            listRead += 1
            model.edit {
                $0.say(ChecklistAfterSuccess.nothingSent)
                next = ChecklistAfterSuccess.reloaded(&$0, with: rows)
            }
        case .refused:
            model.edit { $0.say(ChecklistAfterSuccess.nothingSent) }
            next = await reload(model)
        case .acted(let acted):
            // A read that started before the request is out of date now.
            listRead += 1
            // Even if the view has closed: no mark comes back on reopening
            // (still open, the edit keeps the page again).
            ChecklistMemory.forget(id)
            model.edit { ChecklistAfterSuccess.handled(&$0, acted: acted) }
            if openId == id { resetGrid() }
            _ = await removeDeliveredNotifications(
                forTaskIds: acted.taskIds, promptKeys: acted.promptKeys, keeping: id
            )
            async let stale = reconcileDeliveredBanners(keeping: request)
            next = await reload(model)
            let spent = await stale ?? (acted.spendsOwnBanner || ownBannerSpent)
            if openId == id {
                ownBannerSpent = spent
            } else if spent {
                // Closed by hand meanwhile: nothing left to hold it for.
                removeBanner(id)
            }
        }
        guard next == .close else { return .doNotDismiss }
        finish(id)
        return .dismiss
    }

    /// The view is closing with nothing left (or on Cancel): its banner goes,
    /// by identifier rather than left to `.dismiss`, and nothing is kept.
    private func finish(_ id: String) {
        if openId == id { ownBannerSpent = false }
        removeBanner(id)
        ChecklistMemory.forget(id)
    }

    private func removeBanner(_ id: String) {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
    }

    // MARK: - The deadlines nag (DEADLINES_NAG, 2026-12-15)

    /// Today's Due page, read-only (`DeadlinesNagList`, RULE DUE-LONGPRESS):
    /// present, load, done. No action buttons, ever. The page on screen is
    /// kept like every list's (`ChecklistMemory`; a read-only list has no
    /// marks to keep). "Open the Due page" asks iOS for the notification's
    /// default action — the body tap, which the app turns into
    /// `.openDeadlines` — because with user interaction on, a tap on the
    /// view itself never reaches the app. (Untested on a device.)
    private func presentDeadlinesList() {
        let model = DeadlinesListModel()
        // Restored before `onChange` is set: before the list loads the state
        // still reads page 0, and remembering that would overwrite the kept
        // page should the fetch then fail.
        if let kept = recallChecklist() { model.update { $0.restore(marks: [:], page: kept.page) } }
        model.onChange = { [weak self, weak model] in
            self?.updatePreferredContentSize()
            if let state = model?.state { self?.rememberChecklist(marks: [:], page: state.page) }
        }
        model.onOpen = { [weak self] in self?.extensionContext?.performNotificationDefaultAction() }
        deadlinesModel = model
        install(hosting: UIHostingController(rootView: DeadlinesListView(model: model)))
        extensionContext?.notificationActions = notificationActions(DeadlinesNagList.actions)
        Task { await loadDeadlinesList(model) }
    }

    /// The page as the apps read it (`APIClient.remindersPath`), and the
    /// projects for the rows' names; without the projects the rows still list.
    private func loadDeadlinesList(_ model: DeadlinesListModel) async {
        async let projects = try? APIClient.shared.fetchProjects()
        do {
            let payload = try await APIClient.shared.fetchReminders()
            let rows = DeadlinesNagList.rows(payload.taskSegments, projects: await projects, now: Date())
            model.update { $0.apply(fetched: rows) }
        } catch {
            print("[OpenTask] Deadlines list load error: \(error)")
            model.update { $0.fetchFailed() }
        }
    }

    // MARK: - The push checklist (REMINDER_NAG, QUOTA_NAG; 2026-11-21)

    /// Build the checklist for a named reminder or quota-prompt push: the
    /// pushed item marked (its key from the payload), every waiting item of
    /// today's opened periods fetched live (`NagChecklist`).
    private func presentNagChecklist(userInfo: [AnyHashable: Any], isPrompt: Bool) {
        let key: String
        if isPrompt, let promptKey = userInfo[QuotaNagKey.promptKey] as? String, !promptKey.isEmpty {
            key = promptKey
        } else if let taskId = userInfo["taskId"] as? Int {
            key = NagChecklist.reminderKey(taskId)
        } else {
            key = ""
        }
        let model = NagChecklistModel(heldKey: key)
        nagModel = model
        open(model, onScreen: { $0.nagModel }, setActions: { $0.setNagActions() }) {
            UIHostingController(rootView: NagChecklistView(model: model))
        }
    }

    /// Consider / Did / Log (N), → <period> (N), Cancel (`NagChecklist.actions`).
    private func setNagActions() {
        guard let model = nagModel else { return }
        offer(
            NagChecklist.actions(
                for: model.state, slots: TimeSlotStore.cachedSlots, now: Date(), day: DayStartStore.current
            ),
            for: model.list
        )
    }

    /// The push checklist's buttons: the commit or the move, re-checked and
    /// sent in one request; Cancel.
    private func pressNag(
        _ button: String, _ model: NagChecklistModel
    ) async throws -> ChecklistPress<NagChecklist.Item> {
        let intent: NagChecklist.Intent
        switch button {
        case NotificationAction.cancel: return .cancel
        case NotificationAction.completeChecked: intent = .commit
        case NotificationAction.moveNextPeriod: intent = .move
        default: return .nothing
        }
        let marks = model.state.marks
        switch try await NagChecklist.commit(
            intent, state: model.state, slots: TimeSlotStore.cachedSlots, now: Date(),
            day: DayStartStore.current, api: APIClient.shared
        ) {
        case .sent(let reminderIds, let promptKeys, let spendsOwn):
            return .acted(.reminders(reminderIds, promptKeys, intent: intent, marks: marks, spendsOwnBanner: spendsOwn))
        case .nothingMarked:
            return .nothing
        case .nothingLeft(let groups):
            return .nothingLeft(NagChecklist.items(groups, now: Date(), day: DayStartStore.current))
        case .refused:
            return .refused
        }
    }

    /// The period checklist's buttons: the commit, the one-day move
    /// (2026-12-05), Consider all, Cancel.
    private func pressPeriod(
        _ button: String, _ model: PeriodChecklistModel
    ) async throws -> ChecklistPress<PeriodChecklist.Item> {
        let state = model.state
        switch button {
        case NotificationAction.cancel:
            return .cancel
        case NotificationAction.completeChecked, NagChecklist.moveIdentifier:
            let intent: NagChecklist.Intent = button == NagChecklist.moveIdentifier ? .move : .commit
            switch try await PeriodChecklist.commit(
                intent, state: state, slotId: model.slotId, slots: TimeSlotStore.cachedSlots,
                now: Date(), day: DayStartStore.current, api: APIClient.shared
            ) {
            case .sent(let reminderIds, let promptKeys, let periodEmpty):
                return .acted(.reminders(
                    reminderIds, promptKeys, intent: intent, marks: state.marks, spendsOwnBanner: periodEmpty
                ))
            case .nothingMarked:
                return .nothing
            case .nothingLeft(let current):
                return .nothingLeft(PeriodChecklist.items(current))
            case .refused:
                return .refused
            }
        case NotificationAction.completeAll:
            // Consider all: every reminder considered for today but the High
            // and Urgent ones (RULE REM-BULK-SKIPS-HIGH) — those ticked here
            // go too — and every waiting prompt considered, except any marked
            // DID here first, which keep their +1 (`completeSlotReminders`' doc).
            let didKeys = Set(state.marked.compactMap { entry -> String? in
                if case .prompt(let prompt) = entry.item, entry.mark == .did { return prompt.promptKey }
                return nil
            })
            do {
                let result = try await APIClient.shared.completeSlotReminders(
                    slotId: model.slotId, didKeys: didKeys, ticked: PeriodChecklist.ticked(state)
                )
                // Nothing acted on and nothing left for him: the period
                // changed elsewhere, so read it again.
                guard result.affected > 0 || !result.stays.isEmpty else { return .refused }
                return .acted(.considerAll(result, state: state, withDid: !didKeys.isEmpty))
            } catch APIError.serverError(let code) where (400..<500).contains(code) {
                return .refused
            }
        default:
            return .nothing
        }
    }

    // MARK: - Kept marks (ChecklistMemory, 2026-11-25)

    /// The marks and page this notification's checklist had when it closed
    /// earlier today, if any.
    private func recallChecklist() -> ChecklistMemory.Entry? {
        guard let openId else { return nil }
        return ChecklistMemory.recall(openId, today: DayStartStore.current.openTaskDay(of: Date()))
    }

    private func rememberChecklist(marks: [String: ChecklistMark], page: Int) {
        guard let openId else { return }
        ChecklistMemory.remember(
            openId, marks: marks, page: page, today: DayStartStore.current.openTaskDay(of: Date())
        )
    }

    // MARK: - Size Management

    /// Re-measure the SwiftUI hosting controller and update preferredContentSize
    /// so the notification extension expands to fit its content.
    ///
    /// THREE THINGS THIS HAS TO GET RIGHT:
    ///
    /// 1. MEASURE AFTER SwiftUI HAS LAID OUT. Every caller runs at the moment
    ///    the model changes — the slot checklist's live fetch resolving, a grid
    ///    selection — but SwiftUI does not rebuild until the next layout pass.
    ///    Measuring first returns the height of the PREVIOUS content (for the
    ///    checklist, the little "loading" state), so iOS reserves too little
    ///    room and the expanded checklist draws over the notifications stacked
    ///    below it. So this also re-runs from `preferredContentSizeDidChange`,
    ///    which the hosting controller fires AFTER SwiftUI has rebuilt.
    ///
    /// 2. DON'T MEASURE A ZERO-WIDTH VIEW. `didReceive` can run before the
    ///    extension's view has bounds; a fitting size against width 0 is
    ///    meaningless. `viewDidLayoutSubviews` re-runs this once bounds are
    ///    real, which is also what makes the initial render correct — until now
    ///    nothing sized the view except user interaction.
    ///
    /// 3. (2026-09-24) ASK SwiftUI, DON'T REVERSE-ENGINEER AUTO LAYOUT. The
    ///    height used to come from `systemLayoutSizeFitting` on the hosting
    ///    view — which, with the view pinned top AND bottom to the extension,
    ///    reflected the constraints as much as the content, and under-reported
    ///    a tall checklist (wrapped rows, XXX Large text, a grouped
    ///    notification's expansion): the rows then overlapped. It is now the
    ///    hosting controller's own `sizeThatFits(in:)` — SwiftUI's ideal
    ///    height for the content at this exact width, unbounded vertically.
    private func updatePreferredContentSize() {
        guard let hosting = hostingController as? any SizingHost else { return }
        let width = view.bounds.width
        guard width > 0 else { return }

        let fittingHeight = hosting.idealHeight(forWidth: width)

        // Assigning preferredContentSize triggers a layout pass, and this is
        // called FROM one — without this guard the two feed each other.
        let newSize = CGSize(width: width, height: ceil(fittingHeight))
        guard abs(newSize.height - preferredContentSize.height) > 0.5
            || abs(newSize.width - preferredContentSize.width) > 0.5
        else { return }

        preferredContentSize = newSize
        sizeLog.notice("long-press size: asked \(Int(newSize.height), privacy: .public) pt, granted \(Int(self.view.bounds.height), privacy: .public) pt, width \(Int(width), privacy: .public)")
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updatePreferredContentSize()
        if view.bounds.height > 0, abs(view.bounds.height - preferredContentSize.height) > 0.5 {
            sizeLog.notice("long-press size: asked \(Int(self.preferredContentSize.height), privacy: .public) pt, granted \(Int(self.view.bounds.height), privacy: .public) pt")
        }
    }

    // MARK: - Overdue Checklist (2026-11-21, TNC-1…10)

    /// Build the overdue checklist for a task notification or a summary.
    ///
    /// The held row comes from the payload, checked, so Done and the times
    /// work at once (TNC-2); the user's other overdue tasks are fetched live
    /// and fill in under it (TNC-1). The grid below keeps #499's grid; it
    /// counts from the held task's own time, or from now on a summary (TNC-9).
    private func presentOverdueChecklist(userInfo: [AnyHashable: Any], title: String) {
        let state: OverdueChecklist.State
        let gridMode: SnoozeMode
        if !isBulkMode, let taskId = userInfo["taskId"] as? Int {
            let taskDueAt = userInfo["dueAt"] as? String ?? ""
            dueAt = taskDueAt
            state = .held(OverdueChecklist.Row(
                id: taskId, title: title, priority: userInfo["priority"] as? Int ?? 0,
                dueAt: taskDueAt.isEmpty ? nil : taskDueAt, fromPayload: true
            ))
            gridMode = .individual(taskTitle: title, originalDueAt: taskDueAt)
        } else {
            dueAt = DateHelpers.formatISO(Date())
            state = .summary()
            gridMode = .bulk(taskCount: 0)
        }

        let model = OverdueChecklistModel(state, gridMode: gridMode)
        overdueModel = model
        let onDirty: (Bool) -> Void = { [weak self] isDirty in
            if !isDirty {
                self?.selectedDueAt = nil
                self?.setChecklistActions()
            }
            self?.updatePreferredContentSize()
        }
        open(model, onScreen: { $0.overdueModel }, setActions: { $0.setChecklistActions() }) {
            UIHostingController(rootView: OverdueLongPressView(
                model: model,
                onGridSelection: { [weak self] newDueAt in self?.handleGridSelection(newDueAt) },
                onDirtyStateChanged: onDirty
            ))
        }
    }

    /// After a success the time picked in the grid is spent: a fresh grid,
    /// counting from now once the pressed task has left the list (TNC-9).
    private func resetGrid() {
        guard let model = overdueModel else { return }
        selectedDueAt = nil
        if model.resetGrid() { dueAt = DateHelpers.formatISO(Date()) }
        setChecklistActions()
    }

    /// The action list for what is on screen (`OverdueChecklist.actions`):
    /// the checked set's rows, "(N)" from two up, Cancel last.
    private func setChecklistActions() {
        guard let model = overdueModel else { return }
        offer(
            OverdueChecklist.actions(
                for: model.state, picked: selectedDueAt.flatMap(DateHelpers.parseISO),
                now: Date(), slots: TimeSlotStore.cachedSlots
            ),
            for: model.list
        )
    }

    /// The overdue checklist's buttons: Done or a time on the checked set, in
    /// ONE request (TNC-4) after the re-check (TNC-6); the All rows; Cancel.
    private func pressOverdue(
        _ response: UNNotificationResponse, _ model: OverdueChecklistModel
    ) async throws -> ChecklistPress<OverdueChecklist.Row> {
        let state = model.state
        let intent = OverdueChecklist.intent(
            for: response.actionIdentifier, picked: selectedDueAt.flatMap(DateHelpers.parseISO),
            now: Date(), slots: TimeSlotStore.cachedSlots
        )
        switch intent {
        case .none:
            return .nothing
        case .cancel:
            return .cancel
        case .sweep:
            // "All → Next period" or "All +1 hour" (TNC-10): the ordinary
            // sweep of every overdue task, whatever is checked. Always the
            // summary's (`OverdueChecklist.sweepCategory`): nothing forced
            // in, so a pressed task that was handled elsewhere, or an
            // unchecked Urgent one, isn't sent with it. The moved tasks'
            // banners go in `settle`, all but this one.
            let outcome = try await NotificationActionRunner.perform(
                category: OverdueChecklist.sweepCategory,
                action: .button(response.actionIdentifier),
                userInfo: response.notification.request.content.userInfo,
                customDueAt: nil,
                api: APIClient.shared,
                dismissAfterSweep: { _ in }
            )
            guard case .swept(let result) = outcome else { return .nothing }
            return .acted(.sweep(result, heldId: state.heldId))
        case .complete, .snooze:
            switch try await OverdueChecklist.commit(intent, state: state, api: APIClient.shared) {
            case .sent(let acted, let clearBanners, let spendsOwn):
                return .acted(ChecklistActed(
                    keys: Set(acted.map(OverdueChecklist.Row.key)),
                    said: intent == .complete
                        ? ChecklistAfterSuccess.done(acted.count) : ChecklistAfterSuccess.deferred(acted.count),
                    taskIds: clearBanners,
                    spendsOwnBanner: spendsOwn
                ))
            case .nothingChecked:
                return .nothing
            case .nothingLeft(let current):
                return .nothingLeft(OverdueChecklist.rows(current))
            case .refused:
                return .refused
            }
        }
    }

    // MARK: - Grid Selection Handler (see also `SizingHost` below)

    /// Called when the user taps a grid button: the action list names the
    /// picked time for the checked set (TNC-9). Back at the grid's own base
    /// (e.g. +1hr then -1hr), the list goes back to its named rows.
    private func handleGridSelection(_ newDueAt: String) {
        selectedDueAt = newDueAt
        if let base = DateHelpers.parseISO(dueAt), let picked = DateHelpers.parseISO(newDueAt),
           Int(picked.timeIntervalSince(base) / 60) == 0 {
            selectedDueAt = nil
        }
        setChecklistActions()
    }
}

/// The two things `NotificationViewController` needs from its SwiftUI host,
/// whatever its root view type (snooze grid or checklist): content-driven
/// sizing, and SwiftUI's ideal height at a given width.
protocol SizingHost: UIViewController {
    func enableContentSizing()
    func idealHeight(forWidth width: CGFloat) -> CGFloat
}

extension UIHostingController: SizingHost {
    /// `.intrinsicContentSize` so the hosting view keeps its content's height
    /// when the bottom pin yields; `.preferredContentSize` so SwiftUI tells
    /// the parent when that height changes (`preferredContentSizeDidChange`).
    func enableContentSizing() {
        sizingOptions = [.intrinsicContentSize, .preferredContentSize]
    }

    func idealHeight(forWidth width: CGFloat) -> CGFloat {
        sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
    }
}
