import Foundation

/// THE BANNER A LONG-PRESS IS OPEN ON (2026-12-27): no process removes it
/// while the view is up (RULE NCL-7, home: ios/Shared/ChecklistAfterSuccess.swift),
/// since that could take the view down with it. The banners are cleaned up
/// from several processes — the content extension, the app (the silent
/// `dismiss` push, a sweep, going to the background, the Watch's request),
/// the notification service extension and the widgets — so what is open is
/// recorded in the App Group, and every shared removal goes through
/// `sparing(_:)` (`removeBanners`, NotificationConstants.swift).
///
/// - `open`: the notification's identifier, written by the content extension
///   when the view opens and deleted when it closes.
/// - `held`: the same identifier and the time, written by whoever wanted that
///   banner gone meanwhile. The extension removes it on closing, but not a
///   newer banner that came in under the same identifier since (`Held`).
///
/// Two files, not two defaults keys: a write is visible to the other
/// processes at once, and the order decides the race with a view closing.
/// The holder writes `held` and then looks at `open` again; the opener writes
/// `open` and the closer deletes it BEFORE reading `held`: one of them always
/// sees the other.
///
/// AN ORPHAN IS HARMLESS (the extension was killed with a view up): it spares
/// one banner, and it ends without a timer — the next long-press replaces it
/// (and removes the banner it held), and the app coming forward deletes it
/// along with every banner. Nothing recorded, or no container: nothing is
/// spared, as before.
enum OpenLongPress {
    /// A removal waiting for the view to close.
    struct Held: Equatable {
        let id: String
        let at: Date

        /// Whether it was about the banner delivered at `date`: a push that
        /// has replaced it since is news, and stays.
        func covers(deliveredAt date: Date) -> Bool { date <= at }
    }

    #if DEBUG
    /// Test seam: the files go here instead of the App Group.
    static var directoryOverride: URL?
    #endif

    private static var directory: URL? {
        #if DEBUG
        if let directoryOverride { return directoryOverride }
        #endif
        #if os(iOS)
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.io.mcnitt.opentask")
        #else
        // Only the iPhone has these long-presses.
        return nil
        #endif
    }

    private static var openFile: URL? { directory?.appendingPathComponent("longpress-open") }
    private static var heldFile: URL? { directory?.appendingPathComponent("longpress-held") }

    private static func read(_ file: URL?) -> String? {
        file.flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    }

    private static func write(_ id: String, to file: URL?) {
        guard let file else { return }
        do {
            try id.write(to: file, atomically: true, encoding: .utf8)
        } catch {
            print("[OpenTask] Open long-press record error: \(error)")
        }
    }

    private static func delete(_ file: URL?) {
        // Already gone is the usual case.
        if let file { try? FileManager.default.removeItem(at: file) }
    }

    /// The identifier of the notification a long-press is open on.
    static var openId: String? { read(openFile) }

    /// "<seconds>\n<identifier>".
    private static func readHeld() -> Held? {
        guard let parts = read(heldFile)?.split(separator: "\n", maxSplits: 1), parts.count == 2,
              let seconds = TimeInterval(parts[0]) else { return nil }
        return Held(id: String(parts[1]), at: Date(timeIntervalSinceReferenceDate: seconds))
    }

    /// A view opened on `id`. Returns the removal an orphaned record was
    /// holding for another banner, which is due now. `held` is left for `end`
    /// to delete: deleting it here could lose a hold on `id` just written.
    static func begin(_ id: String) -> Held? {
        write(id, to: openFile)
        return readHeld().flatMap { $0.id == id ? nil : $0 }
    }

    /// The view on `id` closed. Returns the removal held for its banner.
    static func end(_ id: String) -> Held? {
        guard openId == id else { return nil }
        delete(openFile)
        let held = readHeld()
        delete(heldFile)
        return held?.id == id ? held : nil
    }

    /// The app came forward (it clears every banner): no view is open.
    static func clear() {
        delete(openFile)
        delete(heldFile)
    }

    /// `id` should go once its view closes.
    static func hold(_ id: String, at date: Date = Date()) {
        write("\(date.timeIntervalSinceReferenceDate)\n\(id)", to: heldFile)
    }

    /// `id` still stands after all (the server's answer after a press).
    static func release(_ id: String) {
        if readHeld()?.id == id { delete(heldFile) }
    }

    /// The banners that may be removed now: all of `ids` but the open one,
    /// which is held for the view's close.
    static func sparing(_ ids: [String]) -> [String] {
        guard let open = openId, ids.contains(open) else { return ids }
        hold(open)
        guard openId == open else {
            // It closed in between, perhaps before it could see the hold.
            release(open)
            return ids
        }
        return ids.filter { $0 != open }
    }
}
