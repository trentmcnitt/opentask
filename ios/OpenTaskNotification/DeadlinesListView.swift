import SwiftUI

/// The deadlines nag's long-press (`DEADLINES_NAG`, 2026-12-15): today's Due
/// page, read-only (RULE DUE-LONGPRESS, `DeadlinesNagList`). The shared
/// checklist frame (`ChecklistFrame`, NCL-1) and paging (NCL-2) around
/// `DeadlineListRow`s; the state is read-only, so there is no Check all and
/// nothing to mark. No action buttons: the view controller sets none. Under
/// the header, "Open the Due page" opens the app on the page (`onOpen`, the
/// view controller's `performNotificationDefaultAction()`), since a tap on
/// the rows does nothing and the view has no other way out.
@MainActor
final class DeadlinesListModel: ObservableObject {
    @Published private(set) var state = DeadlinesNagList.opening()

    /// Fired whenever the list changes, so the view controller re-measures
    /// and remembers the page.
    var onChange: (() -> Void)?
    /// "Open the Due page": navigation only, never a commit.
    var onOpen: (() -> Void)?

    func update(_ change: (inout DeadlinesNagList.State) -> Void) {
        change(&state)
        onChange?()
    }
}

struct DeadlinesListView: View {
    @ObservedObject var model: DeadlinesListModel

    var body: some View {
        let state = model.state
        let headings = DeadlinesNagList.headings(state)
        ChecklistFrame(
            title: DeadlinesNagList.title,
            icon: "flag",
            state: state,
            count: state.headerCount(noun: DeadlinesNagList.countNoun),
            emptyText: "Nothing left on the deadlines page.",
            loadingText: "Loading deadlines\u{2026}",
            failedText: "Couldn\u{2019}t load the deadlines page",
            onShowLess: { model.update { $0.showLess() } },
            onShowMore: { model.update { $0.showMore() } },
            headerLink: ChecklistHeaderLink(title: DeadlinesNagList.openWords) { model.onOpen?() },
            row: { DeadlineListRow(row: $0, heading: headings[$0.checklistKey]) },
            spacerRow: {
                DeadlineListRow(row: DeadlinesNagList.Row(
                    id: -1, title: " ", priority: 0, deadline: nil, isPassed: false, safetyNet: false,
                    projectName: nil, projectColor: nil, group: nil
                ))
            }
        )
        .padding(.bottom, 12)
    }
}
