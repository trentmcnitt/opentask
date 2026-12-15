import Foundation

/// What the share extension (`OpenTaskShare`) puts in its title field, and
/// whether the field can be sent. Pure and Foundation-only: the extension
/// reads the share items (`NSItemProvider`, UIKit) and hands the plain
/// strings here, so `SharePrefillTests` can pin every case.
///
/// Trent's ruling (2026-12-15): "I just need to get that text into an
/// OpenTask task creation form." The extension never works out what the text
/// means: it prefills a title, the user edits it, and Add sends it exactly as
/// the web's quick add does (`POST /api/tasks` `{ title }`), so AI enrichment
/// runs on it as usual.
///
/// **The prefill.**
/// - Text alone (a selection from Notes, Mail, Safari's "Share…" on a
///   selection): the text, trimmed.
/// - A link alone (no title came with it): the link.
/// - A link with a title: `"<title> — <link>"`. The title is the share item's
///   `attributedTitle`, else its `attributedContentText` (Safari puts the page
///   title there), else a plain-text attachment. The page is never fetched.
/// - A title that already holds the link (an app that shares
///   "Read this https://example.com/a" as text AND the link): the text as it
///   is, so the link never appears twice. A title that IS the link counts as
///   no title.
///
/// Whitespace inside the text is kept (a pasted paragraph keeps its line
/// breaks for the user to edit); only the ends are trimmed, as the server
/// trims a title.
enum SharePrefill {
    /// The server's longest title (`z.string().trim().max(10000)` in
    /// `src/core/validation/task.ts`), counted as JavaScript counts a
    /// string's length: UTF-16 code units.
    static let maxTitleLength = 10_000

    /// Between a page title and its link.
    static let separator = " — "

    /// The plain strings the share items carried. Every field is optional;
    /// the extension fills what it found.
    struct Input: Equatable {
        /// `NSExtensionItem.attributedTitle`.
        var itemTitle: String?
        /// `NSExtensionItem.attributedContentText` (Safari: the page title).
        var contentText: String?
        /// The first plain-text attachment.
        var text: String?
        /// The first web link (`http` / `https`) attachment.
        var url: URL?

        init(itemTitle: String? = nil, contentText: String? = nil, text: String? = nil, url: URL? = nil) {
            self.itemTitle = itemTitle
            self.contentText = contentText
            self.text = text
            self.url = url
        }
    }

    /// The title field's starting text. Empty when nothing usable arrived.
    static func prefill(_ input: Input) -> String {
        let link = input.url.map(\.absoluteString).flatMap(nonEmpty)
        // The order a title is looked for in. With no link, the plain text
        // comes first: it is what the user selected.
        let candidates: [String?] = link == nil
            ? [input.text, input.itemTitle, input.contentText]
            : [input.itemTitle, input.contentText, input.text]
        let words = candidates
            .compactMap { $0.flatMap(nonEmpty) }
            .first { words in link.map { !sameLink(words, $0) } ?? true }

        guard let link else { return words ?? "" }
        guard let words else { return link }
        if words.contains(link) { return words }
        return words + separator + link
    }

    /// Why the field can't be sent, or nil when it can.
    enum Problem: Equatable {
        case empty
        /// Over the server's limit; `count` is the field's length.
        case tooLong(count: Int)

        var message: String {
            switch self {
            case .empty:
                return "Type a title to add."
            case .tooLong(let count):
                return "Too long to add: \(count) of \(SharePrefill.maxTitleLength) characters."
            }
        }
    }

    static func problem(with title: String) -> Problem? {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return .empty }
        let count = trimmed.utf16.count
        if count > maxTitleLength { return .tooLong(count: count) }
        return nil
    }

    /// The title as it is sent: trimmed, or nil when it can't be sent.
    static func titleToSend(_ title: String) -> String? {
        guard problem(with: title) == nil else { return nil }
        return title.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// What the form says when Add failed. The text stays in the field.
    static func failureMessage(for error: Error) -> String {
        switch error {
        case APIError.notConfigured:
            return "Open OpenTask to sign in first."
        case APIError.serverError(let status) where status == 401:
            return "OpenTask couldn't sign in. Open OpenTask, then try again."
        case APIError.serverError(let status):
            return "Couldn't add the task (server error \(status)). Your text is still here."
        case let urlError as URLError where urlError.code == .notConnectedToInternet:
            return "No internet connection. Your text is still here."
        case is URLError:
            return "Couldn't reach OpenTask. Your text is still here."
        default:
            return "Couldn't add the task. Your text is still here."
        }
    }

    private static func nonEmpty(_ string: String) -> String? {
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    /// Whether `words` is just the link (a trailing slash aside).
    private static func sameLink(_ words: String, _ link: String) -> Bool {
        func bare(_ s: String) -> String { s.hasSuffix("/") ? String(s.dropLast()) : s }
        return bare(words) == bare(link)
    }
}
