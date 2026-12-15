import SwiftUI

/// The deadlines nag's long-press (`DEADLINES_NAG`, 2026-12-15): today's Due
/// page, read-only (RULE DUE-LONGPRESS, `DeadlinesNagList`). The shared
/// checklist frame (`ChecklistFrame`, NCL-1) and paging (NCL-2) around
/// `DeadlineListRow`s; the state is read-only, so there is no Check all and
/// nothing to mark. No action buttons: the view controller sets none.
@MainActor
final class DeadlinesListModel: ObservableObject {
    @Published private(set) var state = DeadlinesNagList.opening()

    /// Fired whenever the list changes, so the view controller re-measures.
    var onChange: (() -> Void)?

    func update(_ change: (inout DeadlinesNagList.State) -> Void) {
        change(&state)
        onChange?()
    }
}

struct DeadlinesListView: View {
    @ObservedObject var model: DeadlinesListModel

    var body: some View {
        let state = model.state
        ChecklistFrame(
            title: DeadlinesNagList.title,
            icon: "flag",
            state: state,
            // "3 to plan": the push's own words for the page's rows.
            count: state.headerCount(noun: "to plan"),
            emptyText: "Nothing left on the deadlines page.",
            loadingText: "Loading deadlines\u{2026}",
            failedText: "Couldn\u{2019}t load the deadlines page",
            onShowLess: { model.update { $0.showLess() } },
            onShowMore: { model.update { $0.showMore() } },
            // Never shown: a read-only list has no Check all (`checkAllWord`).
            onCheckAll: {},
            row: { DeadlineListRow(row: $0) },
            spacerRow: {
                DeadlineListRow(row: DeadlinesNagList.Row(
                    id: -1, title: " ", priority: 0, deadline: Date(), isPassed: false, safetyNet: false,
                    projectName: nil, projectColor: nil, heading: nil
                ))
            }
        )
        .padding(.bottom, 12)
    }
}
