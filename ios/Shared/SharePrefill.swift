import Foundation

/// What the share extension (`OpenTaskShare`) puts in its title field, and
/// whether the field can be sent. Pure and Foundation-only: the extension
/// loads each `NSItemProvider` into an `Attachment` and hands the items here,
/// so `SharePrefillTests` pins every decision — which attachment counts, which
/// string is the user's selection, the page title or the link, and the prefill.
///
/// Trent's ruling (2026-12-15): "I just need to get that text into an
/// OpenTask task creation form." The extension never works out what the text
/// means: it prefills a title, the user edits it, and Add sends it exactly as
/// the web's quick add does (`POST /api/tasks` `{ title }`), so AI enrichment
/// runs on it as usual.
///
/// **Reading the items** (`input(from:)`): the first item title, the first
/// content text, the first plain-text attachment and the first web link win.
/// A link is web when its scheme is `http` or `https` (any case); a file URL
/// is dropped wherever it arrives (as a link or as a text attachment's
/// value); any other link (`mailto:`, an app's own scheme) stands in as the
/// text only when no plain text came.
///
/// **The prefill** (`parts`, then `prefill`):
/// - The user's selection wins: a plain-text attachment that isn't the link
///   and isn't the item's title. With a link: `"<selection> — <link>"`.
/// - No selection: the item's title — `attributedTitle`, else
///   `attributedContentText` (where Safari puts the page title) — so a page
///   share reads `"<page title> — <link>"`.
/// - Neither: the link alone, or the text alone.
/// - Words that already hold the link as a word of their own (punctuation
///   around it and a trailing slash aside) are used as they are, so the link
///   never appears twice. A title that IS the link counts as no title.
/// - The page is never fetched.
///
/// Whitespace inside the text is kept (a pasted paragraph keeps its line
/// breaks for the user to edit); only the ends are trimmed, as the server
/// trims a title.
enum SharePrefill {
    /// The server's longest title (`z.string().trim().max(10000)` in
    /// `src/core/validation/task.ts`), counted as JavaScript counts a
    /// string's length: UTF-16 code units.
    static let maxTitleLength = 10_000

    /// Between the words and their link.
    static let separator = " — "

    // MARK: - Reading the share items

    /// One attachment as the extension loaded it: a URL (from a `public.url`
    /// provider, or a plain-text provider whose value was a URL) or text.
    enum Attachment: Equatable {
        case link(URL)
        case text(String)
    }

    /// One `NSExtensionItem`, as plain values.
    struct Item: Equatable {
        var title: String?
        var contentText: String?
        var attachments: [Attachment]

        init(title: String? = nil, contentText: String? = nil, attachments: [Attachment] = []) {
            self.title = title
            self.contentText = contentText
            self.attachments = attachments
        }
    }

    /// What a link is to the extension.
    enum LinkKind: Equatable {
        /// `http` / `https`, in any case: the link.
        case web
        /// Never used: a share extension has no business with local files.
        case file
        /// Kept as text when nothing else is.
        case other
    }

    static func linkKind(_ url: URL) -> LinkKind {
        if url.isFileURL { return .file }
        switch url.scheme?.lowercased() {
        case "http", "https": return .web
        default: return .other
        }
    }

    /// The plain strings the share items carried, first of each kind winning.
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

    static func input(from items: [Item]) -> Input {
        var input = Input()
        var otherLink: String?
        for item in items {
            if input.itemTitle == nil { input.itemTitle = nonBlank(item.title) }
            if input.contentText == nil { input.contentText = nonBlank(item.contentText) }
            for attachment in item.attachments {
                switch attachment {
                case .link(let url):
                    switch linkKind(url) {
                    case .web: if input.url == nil { input.url = url }
                    case .other: if otherLink == nil { otherLink = url.absoluteString }
                    case .file: break
                    }
                case .text(let text):
                    if input.text == nil { input.text = nonBlank(text) }
                }
            }
        }
        if input.text == nil { input.text = otherLink }
        return input
    }

    // MARK: - Which string is which

    /// The shared strings sorted by what they are. Each is trimmed and
    /// non-empty, or nil.
    struct Parts: Equatable {
        /// The user's own words: a text attachment that isn't the link and
        /// isn't the item's title.
        var selection: String?
        /// The item's title (Safari: the page title), when it isn't the link.
        var title: String?
        /// The web link.
        var link: String?
    }

    static func parts(_ input: Input) -> Parts {
        let link = input.url.map(\.absoluteString).flatMap(trimmed)
        let title = [input.itemTitle, input.contentText]
            .compactMap { $0.flatMap(trimmed) }
            .first { candidate in link.map { !sameLink(candidate, $0) } ?? true }
        var selection = input.text.flatMap(trimmed)
        if let text = selection, let link, sameLink(text, link) { selection = nil }
        if let text = selection, text == title { selection = nil }
        return Parts(selection: selection, title: title, link: link)
    }

    /// The title field's starting text. Empty when nothing usable arrived.
    static func prefill(_ input: Input) -> String {
        let parts = parts(input)
        let words = parts.selection ?? parts.title
        guard let link = parts.link else { return words ?? "" }
        guard let words else { return link }
        if mentions(words, link) { return words }
        return words + separator + link
    }

    /// Whether `words` already hold `link` as a word of their own — as it
    /// is, or with the punctuation around it set aside, a trailing slash
    /// either way ("see https://example.com." holds `https://example.com/`;
    /// "see https://example.com/other" doesn't). Word by word rather than a
    /// substring search, which would take a longer link on the same site for
    /// this one. The raw word is tried too, so a link that ends in ")" (a
    /// Wikipedia page) still matches itself.
    static func mentions(_ words: String, _ link: String) -> Bool {
        let opening = CharacterSet(charactersIn: "([{<\"'")
        let closing = CharacterSet(charactersIn: ".,;:!?)]}>\"'")
        return words.components(separatedBy: .whitespacesAndNewlines).contains { word in
            var token = Substring(word)
            while let first = token.unicodeScalars.first, opening.contains(first) { token = token.dropFirst() }
            let leadingStripped = token
            while let last = token.unicodeScalars.last, closing.contains(last) { token = token.dropLast() }
            return [Substring(word), leadingStripped, token].contains { !$0.isEmpty && sameLink(String($0), link) }
        }
    }

    // MARK: - Sending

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
        guard let sent = trimmed(title) else { return .empty }
        let count = sent.utf16.count
        if count > maxTitleLength { return .tooLong(count: count) }
        return nil
    }

    /// The title as it is sent: trimmed, or nil when it can't be sent.
    static func titleToSend(_ title: String) -> String? {
        guard problem(with: title) == nil else { return nil }
        return trimmed(title)
    }

    /// What the form says when Add failed. The text stays in the field.
    ///
    /// A retry after a timeout can add the task twice: the first request may
    /// have landed with its answer lost, and nothing here can tell. Accepted,
    /// as for the Mac menu bar's quick add — a duplicate is easy to delete,
    /// a lost task isn't.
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

    // MARK: - Helpers

    /// Trimmed, or nil when nothing is left.
    private static func trimmed(_ string: String) -> String? {
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    /// The string as it came, or nil when it is blank.
    private static func nonBlank(_ string: String?) -> String? {
        guard let string, trimmed(string) != nil else { return nil }
        return string
    }

    /// Whether `words` is just the link, a trailing slash aside.
    private static func sameLink(_ words: String, _ link: String) -> Bool {
        func bare(_ s: String) -> String { s.hasSuffix("/") ? String(s.dropLast()) : s }
        return bare(words) == bare(link)
    }
}
