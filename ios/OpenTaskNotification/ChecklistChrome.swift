import SwiftUI

/// The notification checklist's one look (NCL-1, `NotificationChecklist`):
/// the header with its count, the page of rows padded to the page size, the
/// pager (Previous · "2 of 3" · Next), the loading and failure lines, and the row
/// fill. The overdue checklist and the period checklist draw their own rows
/// inside it; everything around the rows is this.
///
/// Every tap here only STAGES (a mark, a page). The request goes out from the
/// notification's action buttons, the only surface iOS guarantees will run.
struct ChecklistFrame<Item: ChecklistItem, RowView: View, SpacerRow: View>: View {
    let title: String
    /// The header's symbol: the checklist's, or the list's own (the
    /// deadlines nag's read-only list wears the deadline flag).
    var icon = "checklist"
    let state: ChecklistState<Item>
    /// The header's count ("2 of 20 checked", "9 overdue"), worked out by
    /// the caller.
    let count: String?
    /// What the list says when nothing is waiting.
    let emptyText: String
    /// The line under the rows while loading, and after a failed fetch.
    let loadingText: String
    let failedText: String
    let onShowLess: () -> Void
    let onShowMore: () -> Void
    /// The header's Check all / Uncheck all (NCL-9); the words come from
    /// `state.checkAllWord`, nil leaves the link out. A read-only list
    /// (`ChecklistState.isReadOnly`) has none and passes nothing.
    var onCheckAll: (() -> Void)? = nil
    /// A link under the header that navigates (never commits): the deadlines
    /// list's "Open the Due page" (RULE DUE-LONGPRESS). Nil: no line.
    var headerLink: ChecklistHeaderLink? = nil
    /// "Try again" beside "Couldn't refresh the list" (NCL-7): reads the
    /// list again, sends nothing.
    var onRetry: (() -> Void)? = nil
    @ViewBuilder let row: (Item) -> RowView
    /// A one-line row, drawn hidden, that pads a short page (NCL-2).
    @ViewBuilder let spacerRow: () -> SpacerRow

    static var rowSpacing: CGFloat { 4 }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            if let headerLink {
                // The link's 28pt finger target overlaps the gaps around
                // it, so the line costs no more than its words.
                pageLink(headerLink.title, action: headerLink.action)
                    .padding(.vertical, -6)
            }
            list
            if let notice = state.notice {
                // What the last press did (NCL-7), now that closing no
                // longer says it.
                HStack(spacing: 6) {
                    Text(notice)
                        .font(.caption.weight(.medium))
                        .foregroundColor(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                    // The list is being read again: presses are ignored
                    // until it is back.
                    if state.isRefreshing, !state.isStale { ProgressView().controlSize(.mini) }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 12)
        .fixedSize(horizontal: false, vertical: true)
    }

    /// The header line, and under it, right-aligned, what a Check all left
    /// (NCL-9, RULE REM-BULK-SKIPS-HIGH): "2 High left for you". Only while
    /// there is something to say, so no empty line otherwise.
    private var header: some View {
        VStack(alignment: .trailing, spacing: 2) {
            headerLine
            if let note = state.checkAllNote {
                Text(note)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var headerLine: some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.subheadline)
                .foregroundColor(.secondary)
            Text(title)
                .font(.subheadline.weight(.semibold))
            Spacer()
            if let count {
                Text(count)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .lineLimit(1)
            }
            if let word = state.checkAllWord, let onCheckAll {
                Text("\u{00B7}")
                    .font(.caption)
                    .foregroundColor(.secondary)
                checkAllLink(word, action: onCheckAll)
            }
        }
    }

    /// "Check all" / "Uncheck all" right of the count (NCL-9): the pager's
    /// blue, at the count's size. Its finger-sized target bleeds into the
    /// header's padding, so the header keeps its height.
    private func checkAllLink(_ word: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(word)
                .font(.caption.weight(.medium))
                .foregroundColor(.blue)
                .lineLimit(1)
                .fixedSize()
                .padding(.vertical, 8)
                .padding(.horizontal, 6)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.vertical, -8)
        .padding(.horizontal, -6)
    }

    @ViewBuilder
    private var list: some View {
        if state.isEmpty {
            Text(emptyText)
                .font(.caption)
                .foregroundColor(.secondary)
                .padding(.vertical, 6)
        } else {
            VStack(spacing: Self.rowSpacing) {
                ForEach(state.pageRows, id: \.checklistKey) { item in
                    row(item)
                }
                ForEach(0 ..< state.pageSpacers, id: \.self) { _ in
                    spacerRow().hidden()
                }
                footer
            }
        }
    }

    @ViewBuilder
    private var footer: some View {
        if state.isStale {
            HStack(spacing: 6) {
                statusLine(
                    state.isRefreshing ? ChecklistAfterSuccess.refreshing : ChecklistAfterSuccess.stale,
                    spinner: state.isRefreshing
                )
                if let onRetry, !state.isRefreshing { pageLink(ChecklistAfterSuccess.retry, action: onRetry) }
            }
            .frame(minHeight: 28)
        }
        switch state.load {
        case .loading:
            if !state.isStale { statusLine(loadingText, spinner: true) }
        case .failed:
            if !state.isStale { statusLine(failedText, spinner: false) }
        case .loaded:
            if let pageLabel = state.pageLabel {
                // The page in the middle whichever links show: Previous and
                // Next sit at the edges over it, not beside it.
                ZStack {
                    Text(pageLabel)
                        .font(.caption)
                        .foregroundColor(.secondary)
                        .accessibilityLabel("Page \(pageLabel)")
                    HStack {
                        if state.showsLess { pageLink(NotificationWords.previous, action: onShowLess) }
                        Spacer()
                        if state.showsMore { pageLink(NotificationWords.next, action: onShowMore) }
                    }
                }
            }
        }
    }

    private func statusLine(_ text: String, spinner: Bool) -> some View {
        HStack(spacing: 6) {
            if spinner { ProgressView().controlSize(.mini) }
            Text(text)
                .font(.caption)
                .foregroundColor(.secondary)
            Spacer()
        }
        .padding(.top, 2)
    }

    private func pageLink(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.footnote.weight(.medium))
                .foregroundColor(.blue)
                // A finger-sized target around a short word.
                .frame(minWidth: 44, minHeight: 28, alignment: .center)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// A row's fill: green once marked, grey before; the held row (NCL-3) a step
/// stronger in either, so it reads as "the one you pressed" without an icon.
enum ChecklistFill {
    static func color(marked: Bool, held: Bool = false) -> Color {
        (marked ? Color.green : Color.gray).opacity(held ? 0.24 : 0.12)
    }
}


/// A navigation link under a checklist's header (`ChecklistFrame.headerLink`):
/// its words and what a tap does.
struct ChecklistHeaderLink {
    let title: String
    let action: () -> Void
}

/// A long-press list that acts (the period, push and overdue checklists), as
/// `NotificationViewController` drives them all: one load, one path after a
/// press (`settle`, RULE NCL-7). Each kind brings its rows and its fetch.
@MainActor
protocol LongPressChecklist: AnyObject {
    associatedtype Item: ChecklistItem
    var list: ChecklistState<Item> { get }
    /// Change the list and tell the view controller (`onChange`: the action
    /// menu, the size, the kept marks).
    func edit(_ change: (inout ChecklistState<Item>) -> Void)
    /// The list as the server has it now, in this kind's order.
    func fetch() async throws -> ChecklistRead<Item>
    var onChange: (() -> Void)? { get set }
    var onRetry: (() -> Void)? { get set }
    /// This list's own reads: never the controller's, which iOS reuses.
    var reads: ChecklistReads { get set }
    var verdicts: ChecklistVerdicts { get set }
    /// The server acted: what else on this view was staged for it is spent.
    func clearStaging()
}

extension LongPressChecklist {
    func clearStaging() {}
}
