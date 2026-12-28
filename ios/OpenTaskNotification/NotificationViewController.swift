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
    /// `ChecklistMemory`'s key. `OpenLongPress` has it too, so no process
    /// removes that banner meanwhile.
    private var openId: String?
    /// The acting list on screen. iOS reuses this controller, and a press can
    /// outlive its view: whatever comes back late compares its own list to
    /// this one before touching the menu, the size, the kept marks or the view.
    private var openList: AnyObject?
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
        if let openId, let held = OpenLongPress.end(openId) { removeHeldBanner(held) }
        openId = nil
        openList = nil

        // Reset state so the next long-press rebuilds the grid and action buttons fresh.
        // iOS reuses the extension instance for the same notification, so without this
        // the custom action buttons (e.g., "+3hr") persist even though the grid resets.
        hasReceivedInitialNotification = false
        isBulkMode = false
        overdueModel = nil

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

        let id = notification.request.identifier
        openId = id
        if let orphan = OpenLongPress.begin(id) { removeHeldBanner(orphan) }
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
        open(model, setActions: { $0.setSlotActions() }) {
            UIHostingController(rootView: PeriodChecklistView(model: model))
        }
    }

    // MARK: - Every checklist that acts: opening and reading

    /// Wire a checklist up, put back what was kept for this notification,
    /// show it, and read its list.
    private func open<List: LongPressChecklist>(
        _ model: List, setActions: @escaping (NotificationViewController) -> Void, view: () -> UIViewController
    ) {
        openList = model
        model.onChange = { [weak self, weak model] in
            guard let self, let model, openList === model else { return }
            setActions(self)
            updatePreferredContentSize()
            rememberChecklist(marks: model.list.marks, page: model.list.page)
        }
        model.onRetry = { [weak self, weak model] in
            if let model { self?.retry(model) }
        }
        let kept = recallChecklist()
        if let kept { model.edit { $0.restore(marks: kept.marks, page: kept.page) } }
        // A press from an earlier view is still out, or got no answer: it may
        // have been about these very rows.
        if actionInFlight || kept?.unconfirmed == true { model.edit { $0.requireRead() } }
        install(hosting: view())
        setActions(self)
        let read = model.reads.begin()
        Task {
            do {
                let fetched = try await model.fetch()
                guard model.reads.isNewest(read) else { return }
                model.edit { $0.apply(fetched: fetched.rows, unfinished: fetched.unfinished) }
                // Not while a press is out: this read may be older than it.
                if openList === model, let openId, !actionInFlight { setUnconfirmed(openId, false) }
            } catch {
                print("[OpenTask] Checklist load error: \(error)")
                if model.reads.isNewest(read) { model.edit { $0.fetchFailed() } }
            }
        }
    }

    /// Read the list again after a press, and what that means for the view
    /// (`ChecklistAfterSuccess.reloaded`). The list is the press's own, on
    /// screen or not.
    private func reload<List: LongPressChecklist>(_ model: List) async -> ChecklistAfterSuccess.Next {
        let read = model.reads.begin()
        model.edit { $0.setRefreshing(true) }
        var fetched: ChecklistRead<List.Item>?
        do {
            fetched = try await model.fetch()
        } catch {
            print("[OpenTask] Checklist refresh error: \(error)")
        }
        guard model.reads.isNewest(read) else { return .stay }
        var next = ChecklistAfterSuccess.Next.stay
        model.edit { next = ChecklistAfterSuccess.reloaded(&$0, with: fetched) }
        return next
    }

    /// "Try again" on a stale list: a read, never a request that acts. Not an
    /// action in flight, so Cancel, the only button meanwhile, works.
    private func retry<List: LongPressChecklist>(_ model: List) {
        guard !actionInFlight, !model.list.isRefreshing, let id = openId else { return }
        Task {
            guard await reload(model) == .close else { return }
            if conclude(model, id) == .dismiss { extensionContext?.dismissNotificationContentExtension() }
        }
    }

    /// Nothing is left in `model`. On screen: close, and its banner goes.
    /// Closed by hand meanwhile: the banner still goes, by the shared way,
    /// which spares it if the same notification has been opened again.
    private func conclude(_ model: AnyObject, _ id: String) -> UNNotificationContentExtensionResponseOption {
        guard openList === model else {
            removeBanners([id])
            return .doNotDismiss
        }
        // By identifier, rather than left to `.dismiss`. The one removal of
        // an open banner: the view is on its way out.
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
        ChecklistMemory.forget(id)
        return .dismiss
    }

    /// The action list for what is marked (`PeriodChecklist.actions`):
    /// Consider / Did / Log (N), → <period> (N), Consider all, Cancel.
    private func setSlotActions() {
        guard let model = checklistModel else { return }
        let moveTo = PeriodChecklist.moveTarget(
            for: model.state, slotId: model.slotId, slots: TimeSlotStore.cachedSlots,
            now: Date(), day: DayStartStore.current
        )
        if offer(PeriodChecklist.actions(for: model.state, moveTo: moveTo), for: model.list) { model.moveTo = moveTo }
    }

    /// The live menu for a list (`ChecklistAfterSuccess.offered`: only Cancel
    /// while it is stale, untouched while it is read again after a press).
    /// Returns whether the menu was written.
    @discardableResult
    private func offer<Item>(_ rows: [TaskNotificationList.Row], for list: ChecklistState<Item>) -> Bool {
        guard let offered = ChecklistAfterSuccess.offered(rows, for: list) else { return false }
        extensionContext?.notificationActions = notificationActions(offered)
        return true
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
        // reload after it) is still out is answered `.doNotDismiss` and
        // sends nothing — the overdue checklist's unloaded-list shortcut
        // would otherwise send the same Done twice and step a repeating task
        // two occurrences.
        // Cancel too: a quick second tap must not clear a banner with rows
        // still waiting. ("Try again" is no action, so Cancel works then.)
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
            // The period the pressed row named, before anything redraws it.
            let moveTo = model.moveTo
            return await settle(model, response) {
                try await self.pressPeriod(response.actionIdentifier, model, moveTo: moveTo)
            }
        }
        if let model = nagModel {
            if bodyTap { return .dismissAndForwardAction }
            let moveTo = model.moveTo
            return await settle(model, response) {
                try await self.pressNag(response.actionIdentifier, model, moveTo: moveTo)
            }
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
            return await settle(model, response) { try await self.pressOverdue(response.actionIdentifier, model) }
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
    /// run together. The reconcile catches a banner this left stale
    /// ELSEWHERE (the Bedtime banner, Trent 12-07): a commit here never
    /// foregrounds the app, and the silent `dismiss` push is budgeted.
    private func settle<List: LongPressChecklist>(
        _ model: List, _ response: UNNotificationResponse, press: () async throws -> ChecklistPress<List.Item>
    ) async -> UNNotificationContentExtensionResponseOption {
        let request = response.notification.request
        let id = request.identifier
        // NCL-6, TNC-8: close and remove this banner; nothing sent.
        if response.actionIdentifier == NotificationAction.cancel { return conclude(model, id) }
        // A stale list offers only Cancel; a button from the menu before it
        // sends nothing.
        if model.list.isStale { return .doNotDismiss }
        model.edit { $0.say(nil) }
        setUnconfirmed(id, true)
        let result: ChecklistPress<List.Item>
        do {
            result = try await press()
        } catch {
            print("[OpenTask] Checklist commit error: \(error)")
            model.edit { ChecklistAfterSuccess.unconfirmed(&$0) }
            return .doNotDismiss
        }
        noteConfirmed(model, id)

        var next = ChecklistAfterSuccess.Next.stay
        switch result {
        case .nothing:
            return .doNotDismiss
        case .nothingLeft(let fetched):
            model.reads.discard()
            model.edit {
                $0.say(ChecklistAfterSuccess.nothingSent)
                next = ChecklistAfterSuccess.reloaded(&$0, with: fetched)
            }
        case .refused:
            model.edit { $0.say(ChecklistAfterSuccess.nothingSent) }
            next = await reload(model)
        case .acted(let acted):
            // A read that started before the request is out of date now.
            model.reads.discard()
            // Even if the view has closed: no mark comes back on reopening
            // (still open, the edit keeps the page again). Not when it is
            // already open again: those marks are the new view's.
            if openList === model || openId != id { ChecklistMemory.forget(id) }
            model.edit { ChecklistAfterSuccess.handled(&$0, acted: acted) }
            model.clearStaging()
            _ = await removeDeliveredNotifications(forTaskIds: acted.taskIds, promptKeys: acted.promptKeys)
            let judging = judge(model, request, spendsOwnBanner: acted.spendsOwnBanner)
            next = await reload(model)
            // Closing ends the extension's time, so the other banners are
            // cleared first. Staying open, the press is over: the buttons
            // work again and the reconcile finishes behind them.
            if next == .close { await judging.value }
        }
        noteConfirmed(model, id)
        return next == .close ? conclude(model, id) : .doNotDismiss
    }

    /// Reconcile the delivered banners after a success, and settle what the
    /// server says of the pressed one: `removeBanners` holds it while a view
    /// is open on it and removes it otherwise. Not waited for unless the view
    /// is closing; if it is closed by hand meanwhile, the system is asked for
    /// time to finish.
    private func judge<List: LongPressChecklist>(
        _ model: List, _ request: UNNotificationRequest, spendsOwnBanner: Bool
    ) -> Task<Void, Never> {
        let id = request.identifier
        let number = model.verdicts.ask()
        let judging = Task {
            let stale = await reconcileDeliveredBanners(asking: request)
            guard model.verdicts.takes(number, answered: stale != nil) else { return }
            if stale ?? spendsOwnBanner {
                removeBanners([id])
            } else if stale == false, openList === model {
                OpenLongPress.release(id)
            }
        }
        runWithExpiringActivity(reason: "Clearing stale banners") { await judging.value }
        return judging
    }

    /// The press has its answer; an EARLIER one that got none stays noted
    /// until this list has been read.
    private func noteConfirmed<List: LongPressChecklist>(_ model: List, _ id: String) {
        if !model.list.isUnconfirmed { setUnconfirmed(id, false) }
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
        open(model, setActions: { $0.setNagActions() }) {
            UIHostingController(rootView: NagChecklistView(model: model))
        }
    }

    /// Consider / Did / Log (N), → <period> (N), Cancel (`NagChecklist.actions`).
    private func setNagActions() {
        guard let model = nagModel else { return }
        let moveTo = NagChecklist.moveTarget(
            for: model.state, slots: TimeSlotStore.cachedSlots, now: Date(), day: DayStartStore.current
        )
        if offer(NagChecklist.actions(for: model.state, moveTo: moveTo), for: model.list) { model.moveTo = moveTo }
    }

    /// The push checklist's buttons: the commit or the move, re-checked and
    /// sent in one request. (Cancel is `settle`'s.)
    private func pressNag(
        _ button: String, _ model: NagChecklistModel, moveTo: TimeSlotDTO?
    ) async throws -> ChecklistPress<NagChecklist.Item> {
        let intent: NagChecklist.Intent
        switch button {
        case NotificationAction.completeChecked: intent = .commit
        case NotificationAction.moveNextPeriod:
            guard let moveTo else { return .nothing }
            intent = .move(to: moveTo)
        default: return .nothing
        }
        let marks = model.state.marks
        switch try await NagChecklist.commit(
            intent, state: model.state, now: Date(), day: DayStartStore.current, api: APIClient.shared
        ) {
        case .sent(let reminderIds, let promptKeys, let spendsOwn):
            return .acted(.reminders(reminderIds, promptKeys, intent: intent, marks: marks, spendsOwnBanner: spendsOwn))
        case .nothingMarked:
            return .nothing
        case .nothingLeft(let groups):
            return .nothingLeft(NagChecklist.read(groups, now: Date(), day: DayStartStore.current))
        case .refused:
            return .refused
        }
    }

    /// The period checklist's buttons: the commit, the one-day move
    /// (2026-12-05), Consider all. (Cancel is `settle`'s.)
    private func pressPeriod(
        _ button: String, _ model: PeriodChecklistModel, moveTo: TimeSlotDTO?
    ) async throws -> ChecklistPress<PeriodChecklist.Item> {
        let state = model.state
        switch button {
        case NotificationAction.completeChecked, NagChecklist.moveIdentifier:
            let intent: NagChecklist.Intent
            if button == NagChecklist.moveIdentifier {
                guard let moveTo else { return .nothing }
                intent = .move(to: moveTo)
            } else {
                intent = .commit
            }
            switch try await PeriodChecklist.commit(
                intent, state: state, slotId: model.slotId, api: APIClient.shared
            ) {
            case .sent(let reminderIds, let promptKeys, let periodEmpty):
                return .acted(.reminders(
                    reminderIds, promptKeys, intent: intent, marks: state.marks, spendsOwnBanner: periodEmpty
                ))
            case .nothingMarked:
                return .nothing
            case .nothingLeft(let groups):
                return .nothingLeft(PeriodChecklist.read(groups, slotId: model.slotId))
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

    private func setUnconfirmed(_ id: String, _ unconfirmed: Bool) {
        ChecklistMemory.setUnconfirmed(
            id, unconfirmed, today: DayStartStore.current.openTaskDay(of: Date())
        )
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
        let gridBase: Date?
        if !isBulkMode, let taskId = userInfo["taskId"] as? Int {
            let taskDueAt = userInfo["dueAt"] as? String ?? ""
            gridBase = DateHelpers.parseISO(taskDueAt)
            state = .held(OverdueChecklist.Row(
                id: taskId, title: title, priority: userInfo["priority"] as? Int ?? 0,
                dueAt: taskDueAt.isEmpty ? nil : taskDueAt, fromPayload: true
            ))
            gridMode = .individual(taskTitle: title, originalDueAt: taskDueAt)
        } else {
            gridBase = Date()
            state = .summary()
            gridMode = .bulk(taskCount: 0)
        }

        let model = OverdueChecklistModel(state, gridMode: gridMode, gridBase: gridBase)
        overdueModel = model
        let onDirty: (Bool) -> Void = { [weak self, weak model] isDirty in
            if !isDirty { model?.pick(nil) }
            self?.updatePreferredContentSize()
        }
        open(model, setActions: { $0.setChecklistActions() }) {
            UIHostingController(rootView: OverdueLongPressView(
                model: model,
                onGridSelection: { [weak model] time in model?.pick(DateHelpers.parseISO(time)) },
                onDirtyStateChanged: onDirty
            ))
        }
    }

    /// The action list for what is on screen (`OverdueChecklist.actions`):
    /// the checked set's rows, "(N)" from two up, Cancel last.
    private func setChecklistActions() {
        guard let model = overdueModel else { return }
        offer(
            OverdueChecklist.actions(
                for: model.state, picked: model.picked,
                now: Date(), slots: TimeSlotStore.cachedSlots
            ),
            for: model.list
        )
    }

    /// The overdue checklist's buttons: Done or a time on the checked set, in
    /// ONE request (TNC-4) after the re-check (TNC-6); the All rows. (Cancel is
    /// `settle`'s.)
    private func pressOverdue(
        _ button: String, _ model: OverdueChecklistModel
    ) async throws -> ChecklistPress<OverdueChecklist.Row> {
        let state = model.state
        let intent = OverdueChecklist.intent(
            for: button, picked: model.picked,
            now: Date(), slots: TimeSlotStore.cachedSlots
        )
        switch intent {
        case .none, .cancel:
            return .nothing
        case .sweep:
            // "All → Next period" or "All +1 hour" (TNC-10): every overdue
            // task, whatever is checked. The moved tasks' banners go in
            // `settle`.
            switch try await OverdueChecklist.sweep(button, state: state, api: APIClient.shared) {
            case .swept(let result): return .acted(.sweep(result, heldId: state.heldId))
            case .changed(let current): return .nothingLeft(ChecklistRead(rows: OverdueChecklist.rows(current)))
            case .none: return .nothing
            }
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
                return .nothingLeft(ChecklistRead(rows: OverdueChecklist.rows(current)))
            case .refused:
                return .refused
            }
        }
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
