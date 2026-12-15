import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The share extension's principal class (Info.plist `NSExtensionPrincipalClass`):
/// "OpenTask" in the share sheet for selected text and web links (Trent,
/// 2026-12-15: "I just need to get that text into an OpenTask task creation
/// form").
///
/// It hosts the SwiftUI form (`ShareFormView`), reads the share items into
/// plain strings (`ShareItems`), and lets `SharePrefill` (ios/Shared, tested)
/// decide the starting title. Add sends `POST /api/tasks` `{ title }` with the
/// credentials the app saved (`KeychainHelper`, App Group), as the widgets do;
/// there is no login here. A share extension can't open its app, so the whole
/// form lives in the extension.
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
            let input = await ShareItems.read(items)
            model.loaded(prefill: SharePrefill.prefill(input))
        }
    }
}

/// Reads the share items into `SharePrefill.Input`: the first item title, the
/// first content text (Safari's page title), the first plain-text attachment
/// and the first web link. Nothing is fetched.
enum ShareItems {
    static func read(_ items: [Any]) async -> SharePrefill.Input {
        var input = SharePrefill.Input()
        for case let item as NSExtensionItem in items {
            if input.itemTitle == nil { input.itemTitle = nonBlank(item.attributedTitle?.string) }
            if input.contentText == nil { input.contentText = nonBlank(item.attributedContentText?.string) }
            for provider in item.attachments ?? [] {
                if input.url == nil, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let url = await loadURL(provider) {
                    if url.scheme == "http" || url.scheme == "https" {
                        input.url = url
                    } else if !url.isFileURL, input.text == nil {
                        // A non-web link (mailto:, an app's own scheme) is
                        // kept as text rather than dropped.
                        input.text = url.absoluteString
                    }
                }
                if input.text == nil, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    input.text = nonBlank(await loadText(provider))
                }
            }
        }
        return input
    }

    private static func loadURL(_ provider: NSItemProvider) async -> URL? {
        guard let value = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) else { return nil }
        switch value {
        case let url as URL: return url
        case let data as Data: return URL(dataRepresentation: data, relativeTo: nil)
        case let string as String: return URL(string: string.trimmingCharacters(in: .whitespacesAndNewlines))
        default: return nil
        }
    }

    private static func loadText(_ provider: NSItemProvider) async -> String? {
        guard let value = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) else { return nil }
        switch value {
        case let string as String: return string
        case let attributed as NSAttributedString: return attributed.string
        case let data as Data: return String(data: data, encoding: .utf8)
        case let url as URL: return url.absoluteString
        default: return nil
        }
    }

    private static func nonBlank(_ string: String?) -> String? {
        guard let string, !string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return string
    }
}
