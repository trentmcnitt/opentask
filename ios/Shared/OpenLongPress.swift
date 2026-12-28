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
/// - `held`: the same identifier, written by whoever wanted that banner gone
///   meanwhile. The extension removes it on closing.
///
/// Two files, not two defaults keys: a write is visible to the other
/// processes at once, and the order decides the race with a view closing.
/// The holder writes `held` and then looks at `open` again; the closer
/// deletes `open` and then reads `held`: one of them always sees the other.
///
/// AN ORPHAN IS HARMLESS (the extension was killed with a view up): it spares
/// one banner, and it ends without a timer — the next long-press replaces it
/// (and removes the banner it held), and the app coming forward deletes it
/// along with every banner. Nothing recorded, or no container: nothing is
/// spared, as before.
enum OpenLongPress {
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

    /// A view opened on `id`. Returns the banner an orphaned record was
    /// holding, which goes now.
    static func begin(_ id: String) -> String? {
        let orphan = read(heldFile)
        write(id, to: openFile)
        delete(heldFile)
        return orphan == id ? nil : orphan
    }

    /// The view on `id` closed. True when its banner was held: remove it.
    static func end(_ id: String) -> Bool {
        guard openId == id else { return false }
        delete(openFile)
        let held = read(heldFile) == id
        delete(heldFile)
        return held
    }

    /// The app came forward (it clears every banner): no view is open.
    static func clear() {
        delete(openFile)
        delete(heldFile)
    }

    /// `id` should go once its view closes.
    static func hold(_ id: String) { write(id, to: heldFile) }

    /// `id` still stands after all (the server's answer after a press).
    static func release(_ id: String) {
        if read(heldFile) == id { delete(heldFile) }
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
