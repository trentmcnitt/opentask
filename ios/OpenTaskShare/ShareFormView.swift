import SwiftUI

/// The share extension's state. Driven by closures, not by `APIClient`
/// directly, so the previews can show every phase without a keychain.
@MainActor
final class ShareFormModel: ObservableObject {
    enum Phase: Equatable {
        /// Reading the share items.
        case loading
        /// No server URL or token saved: the app was never set up.
        case notSignedIn
        case editing
        case sending
        /// Shown briefly, then the share sheet closes.
        case added
        /// Add failed; the title stays in the field for another try.
        case failed(String)
    }

    @Published var title: String
    @Published private(set) var phase: Phase

    private let send: (String) async throws -> Void
    private let finish: () -> Void
    private let cancelAction: () -> Void

    /// How long "Added" shows before the sheet closes.
    static let addedPause: Duration = .milliseconds(700)

    init(
        signedIn: Bool,
        title: String = "",
        phase: Phase? = nil,
        send: @escaping (String) async throws -> Void,
        finish: @escaping () -> Void,
        cancel: @escaping () -> Void
    ) {
        self.title = title
        self.phase = signedIn ? (phase ?? .loading) : .notSignedIn
        self.send = send
        self.finish = finish
        self.cancelAction = cancel
    }

    func loaded(prefill: String) {
        guard phase == .loading else { return }
        title = prefill
        phase = .editing
    }

    var problem: SharePrefill.Problem? { SharePrefill.problem(with: title) }

    var canAdd: Bool {
        switch phase {
        case .editing, .failed: return problem == nil
        default: return false
        }
    }

    func add() {
        // `canAdd` is false while a send is in flight, so a second tap on Add
        // can't make a second task.
        guard canAdd, let toSend = SharePrefill.titleToSend(title) else { return }
        phase = .sending
        Task {
            do {
                try await send(toSend)
                phase = .added
                try? await Task.sleep(for: Self.addedPause)
                finish()
            } catch {
                phase = .failed(SharePrefill.failureMessage(for: error))
            }
        }
    }

    func cancel() {
        cancelAction()
    }
}

/// The form: one editable title, Cancel and Add. Nothing else on purpose —
/// the task's dates, project and priority come from enrichment, exactly as
/// for the web's quick add.
struct ShareFormView: View {
    @ObservedObject var model: ShareFormModel
    @FocusState private var titleFocused: Bool

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("New Task")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { model.cancel() }
                            .disabled(model.phase == .sending || model.phase == .added)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        if model.phase == .sending {
                            ProgressView()
                        } else if model.phase != .notSignedIn {
                            Button("Add") { model.add() }
                                .fontWeight(.semibold)
                                .disabled(!model.canAdd)
                        }
                    }
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .loading:
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .notSignedIn:
            VStack(spacing: 8) {
                Image(systemName: "person.crop.circle.badge.exclamationmark")
                    .font(.largeTitle)
                    .foregroundStyle(.secondary)
                Text("Open OpenTask to sign in first")
                    .font(.headline)
                Text("Then share again to add this as a task.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .multilineTextAlignment(.center)
            .padding()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .added:
            VStack(spacing: 8) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 44))
                    .foregroundStyle(.green)
                Text("Added to OpenTask")
                    .font(.headline)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .editing, .sending, .failed:
            form
        }
    }

    private var form: some View {
        Form {
            Section {
                TextField("Task title", text: $model.title, axis: .vertical)
                    .lineLimit(2...12)
                    .focused($titleFocused)
                    .disabled(model.phase == .sending)
            } footer: {
                if case .failed(let message) = model.phase {
                    Text(message).foregroundStyle(.red)
                } else if let problem = model.problem, case .tooLong = problem {
                    Text(problem.message).foregroundStyle(.red)
                } else {
                    Text("OpenTask fills in the rest, as it does for any quick add.")
                }
            }
        }
        .onAppear { titleFocused = true }
    }
}

#if DEBUG
@MainActor
private func previewModel(_ title: String, phase: ShareFormModel.Phase?, signedIn: Bool = true) -> ShareFormModel {
    ShareFormModel(signedIn: signedIn, title: title, phase: phase, send: { _ in }, finish: {}, cancel: {})
}

#Preview("Link with a title") {
    ShareFormView(model: previewModel(
        "Twelve Pancake Recipes — https://example.com/articles/pancake-recipes",
        phase: .editing
    ))
}

#Preview("Selected text") {
    ShareFormView(model: previewModel("Descale the kettle before the guests arrive", phase: .editing))
}

#Preview("Failed") {
    ShareFormView(model: previewModel(
        "Descale the kettle before the guests arrive",
        phase: .failed(SharePrefill.failureMessage(for: APIError.serverError(statusCode: 500)))
    ))
}

#Preview("Added") {
    ShareFormView(model: previewModel("Descale the kettle", phase: .added))
}

#Preview("Not signed in") {
    ShareFormView(model: previewModel("", phase: nil, signedIn: false))
}
#endif
