import Foundation

/**
 * A CHECKLIST LEFT OPEN COMES BACK AS IT WAS (2026-11-25, Trent: "If I take
 * too long it will just dismiss automatically"). iOS closes an expanded
 * notification when the phone locks (Auto-Lock), and an extension can't keep
 * the screen awake; what it can do is not lose the work. The marks and the
 * page of a notification's checklist are kept in the App Group, keyed by the
 * notification's identifier, and reopening the same notification restores
 * them (the rows are still fetched live; a restored mark on a row that has
 * gone falls away, and the page is clamped to the list that came back).
 *
 * Kept only for the OpenTask day it was made on: a save prunes every entry
 * from another day, and a read ignores one, so a set from yesterday never
 * comes back. After a success the marks are cleared (RULE NCL-7; the view stays
 * open and keeps its page), and Cancel or closing with nothing left forgets the
 * entry. No timer.
 */
enum ChecklistMemory {
    struct Entry: Codable, Equatable {
        /// The OpenTask date the marks were made on ("2026-11-25").
        var day: String
        var marks: [String: ChecklistMark]
        var page: Int
        /// A press went out and no answer has come back (below).
        var unconfirmed: Bool?
    }

    #if os(macOS)
    private static let appGroup = "GEL3VGTUJX.group.io.mcnitt.opentask"
    #else
    private static let appGroup = "group.io.mcnitt.opentask"
    #endif
    private static let key = "checklist.memory"

    #if DEBUG
    /// Test seam: every read and write goes here instead of the App Group.
    static var suiteOverride: UserDefaults?
    #endif

    private static var defaults: UserDefaults? {
        #if DEBUG
        if let suiteOverride { return suiteOverride }
        #endif
        return UserDefaults(suiteName: appGroup)
    }

    private static func all() -> [String: Entry] {
        guard let data = defaults?.data(forKey: key) else { return [:] }
        return (try? JSONDecoder().decode([String: Entry].self, from: data)) ?? [:]
    }

    private static func write(_ entries: [String: Entry]) {
        if entries.isEmpty {
            defaults?.removeObject(forKey: key)
        } else if let data = try? JSONEncoder().encode(entries) {
            defaults?.set(data, forKey: key)
        }
    }

    /// The marks and page left on `id` today, or nil.
    static func recall(_ id: String, today: LocalDate) -> Entry? {
        guard let entry = all()[id], entry.day == today.description else { return nil }
        return entry
    }

    /// Keep `id`'s marks and page for today, dropping every other day's.
    /// Nothing marked on the first page is the default: kept as nothing.
    static func remember(_ id: String, marks: [String: ChecklistMark], page: Int, today: LocalDate) {
        var entries = all().filter { $0.value.day == today.description }
        let unconfirmed = entries[id]?.unconfirmed
        if marks.isEmpty && page == 0 && unconfirmed != true {
            entries[id] = nil
        } else {
            entries[id] = Entry(day: today.description, marks: marks, page: page, unconfirmed: unconfirmed)
        }
        write(entries)
    }

    /// A press is going out from `id`'s list (true), or its answer came or
    /// the list was read since (false). Written BEFORE the request, because
    /// the view can close and the extension be stopped with it still out: the
    /// next view then reads the list before it can send the pressed row
    /// (`ChecklistState.isUnconfirmed`).
    static func setUnconfirmed(_ id: String, _ unconfirmed: Bool, today: LocalDate) {
        var entries = all().filter { $0.value.day == today.description }
        var entry = entries[id] ?? Entry(day: today.description, marks: [:], page: 0)
        entry.unconfirmed = unconfirmed ? true : nil
        entries[id] = !unconfirmed && entry.marks.isEmpty && entry.page == 0 ? nil : entry
        write(entries)
    }

    /// After a success, on Cancel, and when nothing is left.
    static func forget(_ id: String) {
        var entries = all()
        guard entries.removeValue(forKey: id) != nil else { return }
        write(entries)
    }
}
