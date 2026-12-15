import OSLog
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The share extension's principal class (Info.plist `NSExtensionPrincipalClass`):
/// "OpenTask" in the share sheet for selected text and web links (Trent,
/// 2026-12-15: "I just need to get that text into an OpenTask task creation
/// form").
///
/// Kept thin: it hosts the SwiftUI form (`ShareFormView`), loads each item
/// provider into a plain `SharePrefill.Attachment` (`ShareItems`), and leaves
/// every decision — which attachment counts, what the title field starts
/// with — to `SharePrefill` (ios/Shared, tested). Add sends `POST /api/tasks`
/// `{ title }` with the credentials the app saved (`KeychainHelper`, App
/// Group), as the widgets do; there is no login here. A share extension
/// can't open its app, so the whole form lives in the extension.
///
/// **Every way out is Cancel or Add.** The sheet can't be swiped away
/// (`isModalInPresentation`): a swipe would tear the extension down without
/// `completeRequest` / `cancelRequest`, mid-send included, leaving the host
/// app waiting and the user not knowing whether the task was added. Cancel
/// is there in every state but sending.
final class ShareViewController: UIViewController {
    private lazy var model = ShareFormModel(
        signedIn: APIClient.shared.isConfigured,
        send: { title in try await APIClient.shared.createTask(title: title) },
        finish: { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: nil)
        },
        cancel: { [weak self] in
            self?.extensionContext?.cancelRequest(
                withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError)
            )
        }
    )

    override func viewDidLoad() {
        super.viewDidLoad()
        isModalInPresentation = true

        let host = UIHostingController(rootView: ShareFormView(model: model))
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        host.didMove(toParent: self)

        let items = extensionContext?.inputItems ?? []
        Task { @MainActor [model] in
            let input = SharePrefill.input(from: await ShareItems.load(items))
            model.loaded(prefill: SharePrefill.prefill(input))
        }
    }
}

/// Loads the share items into `SharePrefill.Item`s: values only, no
/// decisions. Nothing is fetched.
enum ShareItems {
    private static let log = Logger(subsystem: "io.mcnitt.opentask.share", category: "items")

    static func load(_ items: [Any]) async -> [SharePrefill.Item] {
        var loaded: [SharePrefill.Item] = []
        for case let item as NSExtensionItem in items {
            var attachments: [SharePrefill.Attachment] = []
            for provider in item.attachments ?? [] {
                // What arrived, never its content: for checking on a device
                // which fields an app sends.
                log.debug("attachment types: \(provider.registeredTypeIdentifiers, privacy: .public)")
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let link = await load(provider, as: UTType.url) {
                    attachments.append(link)
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                   let text = await load(provider, as: UTType.plainText) {
                    attachments.append(text)
                }
            }
            log.debug("""
                item: title \(item.attributedTitle != nil, privacy: .public), \
                content text \(item.attributedContentText != nil, privacy: .public), \
                \(attachments.count, privacy: .public) attachment value(s)
                """)
            loaded.append(SharePrefill.Item(
                title: item.attributedTitle?.string,
                contentText: item.attributedContentText?.string,
                attachments: attachments
            ))
        }
        return loaded
    }

    /// One provider's value for `type`, as a link or as text. A URL value
    /// is always a `.link`, whatever type it was asked for, so a file URL is
    /// dropped by `SharePrefill.input(from:)` on every path.
    private static func load(_ provider: NSItemProvider, as type: UTType) async -> SharePrefill.Attachment? {
        guard let value = try? await provider.loadItem(forTypeIdentifier: type.identifier) else { return nil }
        switch value {
        case let url as URL:
            return .link(url)
        case let string as String:
            return type == .url ? URL(string: string.trimmingCharacters(in: .whitespacesAndNewlines)).map { .link($0) } : .text(string)
        case let attributed as NSAttributedString:
            return .text(attributed.string)
        case let data as Data:
            if type == .url { return URL(dataRepresentation: data, relativeTo: nil).map { .link($0) } }
            return String(data: data, encoding: .utf8).map { .text($0) }
        default:
            return nil
        }
    }
}
