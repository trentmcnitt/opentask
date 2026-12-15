import XCTest

/// `SharePrefill`: how the share extension (`OpenTaskShare`) reads the share
/// items, what its title field starts with, when Add can send it, and the
/// body it sends.
final class SharePrefillTests: XCTestCase {

    private let link = URL(string: "https://example.com/articles/pancake-recipes")!

    // MARK: - Reading the items

    func testTheFirstOfEachKindWins() {
        let other = URL(string: "https://example.org/second")!
        let input = SharePrefill.input(from: [
            .init(title: "Pancakes", contentText: "A page about pancakes", attachments: [
                .link(link), .text("Descale the kettle"), .link(other), .text("second text"),
            ]),
            .init(title: "Second item", contentText: "Second content", attachments: []),
        ])
        XCTAssertEqual(input, SharePrefill.Input(
            itemTitle: "Pancakes",
            contentText: "A page about pancakes",
            text: "Descale the kettle",
            url: link
        ))
    }

    func testWebSchemesAreMatchedInAnyCase() {
        XCTAssertEqual(SharePrefill.linkKind(URL(string: "HTTPS://example.com/A")!), .web)
        XCTAssertEqual(SharePrefill.linkKind(URL(string: "Http://example.com")!), .web)
        XCTAssertEqual(SharePrefill.linkKind(URL(string: "mailto:someone@example.com")!), .other)
        XCTAssertEqual(SharePrefill.linkKind(URL(fileURLWithPath: "/tmp/notes.txt")), .file)
        let input = SharePrefill.input(from: [.init(attachments: [.link(URL(string: "HTTPS://example.com/A")!)])])
        XCTAssertEqual(input.url?.absoluteString, "HTTPS://example.com/A")
    }

    func testFileURLsAreDroppedOnEveryPath() {
        let file = URL(fileURLWithPath: "/tmp/notes.txt")
        // As the link, and as a plain-text provider's value (also a `.link`).
        let input = SharePrefill.input(from: [.init(attachments: [.link(file), .link(file)])])
        XCTAssertEqual(input, SharePrefill.Input())
        XCTAssertEqual(SharePrefill.prefill(input), "")
    }

    func testANonWebLinkIsTheTextOnlyWhenNoTextCame() {
        let mail = URL(string: "mailto:someone@example.com")!
        XCTAssertEqual(
            SharePrefill.input(from: [.init(attachments: [.link(mail)])]).text,
            "mailto:someone@example.com"
        )
        // A real text attachment wins even when it comes after the link.
        XCTAssertEqual(
            SharePrefill.input(from: [.init(attachments: [.link(mail), .text("Reply to the gardener")])]).text,
            "Reply to the gardener"
        )
    }

    func testBlankValuesDontTakeTheirSlot() {
        let input = SharePrefill.input(from: [
            .init(title: "  ", contentText: "\n", attachments: [.text("   ")]),
            .init(title: "Real title", contentText: "Real content", attachments: [.text("Real text")]),
        ])
        XCTAssertEqual(input.itemTitle, "Real title")
        XCTAssertEqual(input.contentText, "Real content")
        XCTAssertEqual(input.text, "Real text")
    }

    // MARK: - Which string is which

    func testASelectionIsTextThatIsNeitherTheLinkNorTheTitle() {
        let parts = SharePrefill.parts(.init(contentText: "Twelve Pancake Recipes", text: "buttermilk", url: link))
        XCTAssertEqual(parts, .init(selection: "buttermilk", title: "Twelve Pancake Recipes", link: link.absoluteString))
    }

    func testTextThatIsTheTitleOrTheLinkIsNoSelection() {
        XCTAssertNil(SharePrefill.parts(.init(contentText: "Pancakes", text: " Pancakes ", url: link)).selection)
        XCTAssertNil(SharePrefill.parts(.init(text: link.absoluteString + "/", url: link)).selection)
    }

    // MARK: - The prefill: text

    func testTextAloneIsTrimmed() {
        let input = SharePrefill.Input(text: "  Buy more lantern oil \n")
        XCTAssertEqual(SharePrefill.prefill(input), "Buy more lantern oil")
    }

    func testTextKeepsItsInnerLineBreaks() {
        let input = SharePrefill.Input(text: "Call the plumber\nabout the blue tap")
        XCTAssertEqual(SharePrefill.prefill(input), "Call the plumber\nabout the blue tap")
    }

    func testWithNoLinkTheSelectionWinsOverTheItemTitle() {
        let input = SharePrefill.Input(itemTitle: "Kitchen notes", contentText: "Kitchen notes", text: "Descale the kettle")
        XCTAssertEqual(SharePrefill.prefill(input), "Descale the kettle")
    }

    func testWithNoLinkAndNoTextTheItemTitleIsUsed() {
        XCTAssertEqual(SharePrefill.prefill(.init(itemTitle: "Water the ferns")), "Water the ferns")
        XCTAssertEqual(SharePrefill.prefill(.init(contentText: "Water the ferns")), "Water the ferns")
    }

    // MARK: - The prefill: links

    func testLinkAloneIsJustTheLink() {
        XCTAssertEqual(SharePrefill.prefill(.init(url: link)), link.absoluteString)
    }

    func testLinkWithAPageTitleIsTitleDashLink() {
        // Safari's page share: the page title arrives as attributedContentText.
        let input = SharePrefill.Input(contentText: "Twelve Pancake Recipes", url: link)
        XCTAssertEqual(
            SharePrefill.prefill(input),
            "Twelve Pancake Recipes — https://example.com/articles/pancake-recipes"
        )
    }

    func testTheItemTitleWinsOverTheContentText() {
        let input = SharePrefill.Input(itemTitle: "Pancake Recipes", contentText: "A page about pancakes", url: link)
        XCTAssertEqual(SharePrefill.prefill(input), "Pancake Recipes — \(link.absoluteString)")
    }

    func testTheSelectionWinsOverThePageTitle() {
        // A selection shared from a page: the user's words, not the page's.
        let input = SharePrefill.Input(
            itemTitle: "Pancake Recipes",
            contentText: "Twelve Pancake Recipes",
            text: "  rest the batter for ten minutes ",
            url: link
        )
        XCTAssertEqual(SharePrefill.prefill(input), "rest the batter for ten minutes — \(link.absoluteString)")
    }

    func testTextThatIsThePageTitleLeavesTheTitleInCharge() {
        let input = SharePrefill.Input(contentText: "Twelve Pancake Recipes", text: "Twelve Pancake Recipes", url: link)
        XCTAssertEqual(SharePrefill.prefill(input), "Twelve Pancake Recipes — \(link.absoluteString)")
    }

    func testATitleThatIsTheLinkCountsAsNoTitle() {
        let withSlash = URL(string: "https://example.com/")!
        XCTAssertEqual(SharePrefill.prefill(.init(contentText: "https://example.com", url: withSlash)), "https://example.com/")
        XCTAssertEqual(SharePrefill.prefill(.init(text: link.absoluteString, url: link)), link.absoluteString)
        XCTAssertEqual(SharePrefill.prefill(.init(itemTitle: " \(link.absoluteString) ", url: link)), link.absoluteString)
    }

    func testATitleThatIsTheLinkFallsThroughToTheNextOne() {
        let input = SharePrefill.Input(itemTitle: link.absoluteString, contentText: "Pancakes for Sunday", url: link)
        XCTAssertEqual(SharePrefill.prefill(input), "Pancakes for Sunday — \(link.absoluteString)")
    }

    func testTextThatAlreadyHoldsTheLinkIsNotDoubled() {
        let shared = "Read this later \(link.absoluteString) (via a friend)"
        XCTAssertEqual(SharePrefill.prefill(.init(contentText: "Pancakes", text: shared, url: link)), shared)
    }

    func testTheLinkWithoutItsTrailingSlashIsNotDoubled() {
        let root = URL(string: "https://example.com/")!
        for shared in ["see https://example.com", "see https://example.com.", "(https://example.com) for later"] {
            XCTAssertEqual(SharePrefill.prefill(.init(text: shared, url: root)), shared, shared)
        }
        // A link that ends in a bracket still matches itself.
        let paren = URL(string: "https://example.com/wiki/Pancake_(food)")!
        let wiki = "read https://example.com/wiki/Pancake_(food) tonight"
        XCTAssertEqual(SharePrefill.prefill(.init(text: wiki, url: paren)), wiki)
        // A longer link on the same site is not this one.
        XCTAssertEqual(
            SharePrefill.prefill(.init(text: "see https://example.com/other", url: root)),
            "see https://example.com/other — https://example.com/"
        )
    }

    func testBlankTitlesAreIgnored() {
        let input = SharePrefill.Input(itemTitle: "   ", contentText: "\n", text: "", url: link)
        XCTAssertEqual(SharePrefill.prefill(input), link.absoluteString)
    }

    func testNothingUsableIsEmpty() {
        XCTAssertEqual(SharePrefill.prefill(.init()), "")
        XCTAssertEqual(SharePrefill.prefill(.init(itemTitle: " ", text: "\n\t")), "")
    }

    // MARK: - Can it be sent

    func testEmptyAndWhitespaceCannotBeSent() {
        XCTAssertEqual(SharePrefill.problem(with: ""), .empty)
        XCTAssertEqual(SharePrefill.problem(with: "  \n "), .empty)
        XCTAssertNil(SharePrefill.titleToSend("   "))
    }

    func testTheServersLimitIsCountedInUTF16AfterTrimming() {
        let atLimit = String(repeating: "a", count: SharePrefill.maxTitleLength)
        XCTAssertNil(SharePrefill.problem(with: "  \(atLimit)  "))

        let over = atLimit + "b"
        XCTAssertEqual(SharePrefill.problem(with: over), .tooLong(count: 10_001))

        // An emoji is two UTF-16 units, as JavaScript's `length` counts it.
        let emojis = String(repeating: "🥞", count: 5_001)
        XCTAssertEqual(SharePrefill.problem(with: emojis), .tooLong(count: 10_002))
    }

    func testTitleToSendIsTrimmed() {
        XCTAssertEqual(SharePrefill.titleToSend("  Fix the gate latch \n"), "Fix the gate latch")
    }

    // MARK: - The request

    func testTheBodyIsTheTitleAndNothingElse() {
        let body = APIClient.createTaskBody(title: "Fix the gate latch")
        XCTAssertEqual(body.count, 1)
        XCTAssertEqual(body["title"] as? String, "Fix the gate latch")
    }

    func testFailureMessages() {
        XCTAssertEqual(SharePrefill.failureMessage(for: APIError.notConfigured), "Open OpenTask to sign in first.")
        XCTAssertTrue(SharePrefill.failureMessage(for: APIError.serverError(statusCode: 401)).contains("couldn't sign in"))
        XCTAssertTrue(SharePrefill.failureMessage(for: APIError.serverError(statusCode: 500)).contains("server error 500"))
        XCTAssertTrue(SharePrefill.failureMessage(for: URLError(.notConnectedToInternet)).contains("No internet"))
        XCTAssertTrue(SharePrefill.failureMessage(for: URLError(.timedOut)).contains("Couldn't reach OpenTask"))
        for error: Error in [APIError.serverError(statusCode: 500), URLError(.timedOut), APIError.invalidResponse] {
            XCTAssertTrue(SharePrefill.failureMessage(for: error).contains("Your text is still here"))
        }
    }
}

/// The share extension's `NSExtensionActivationRule`, read from
/// `ios/OpenTaskShare/Info.plist` itself and evaluated against share items
/// shaped as the system presents them (each attachment's
/// `registeredTypeIdentifiers`).
final class ShareActivationRuleTests: XCTestCase {

    private func rule() throws -> NSPredicate {
        let plistURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()          // Logic
            .deletingLastPathComponent()          // Tests
            .deletingLastPathComponent()          // ios
            .appendingPathComponent("OpenTaskShare/Info.plist")
        let data = try Data(contentsOf: plistURL)
        let plist = try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        let ext = try XCTUnwrap(plist["NSExtension"] as? [String: Any])
        let attributes = try XCTUnwrap(ext["NSExtensionAttributes"] as? [String: Any])
        let format = try XCTUnwrap(attributes["NSExtensionActivationRule"] as? String)
        return NSPredicate(format: format)
    }

    /// One share with one item holding these attachments.
    private func share(_ attachments: [[String]]) -> NSDictionary {
        let items = [["attachments": attachments.map { ["registeredTypeIdentifiers": $0] }]]
        return ["extensionItems": items] as NSDictionary
    }

    func testAWebLinkOrTextShowsOpenTask() throws {
        let rule = try rule()
        XCTAssertTrue(rule.evaluate(with: share([["public.url"]])))
        XCTAssertTrue(rule.evaluate(with: share([["public.plain-text"]])))
        XCTAssertTrue(rule.evaluate(with: share([["public.utf8-plain-text"]])))
    }

    func testALinkWithAPreviewImageStillShowsOpenTask() throws {
        XCTAssertTrue(try rule().evaluate(with: share([["public.url"], ["public.png"]])))
    }

    func testFilesAndImagesAloneDont() throws {
        let rule = try rule()
        XCTAssertFalse(rule.evaluate(with: share([["public.png"]])))
        XCTAssertFalse(rule.evaluate(with: share([["public.file-url", "public.plain-text"]])))
        XCTAssertFalse(rule.evaluate(with: share([["public.file-url", "public.jpeg"]])))
        XCTAssertFalse(rule.evaluate(with: share([])))
    }
}
