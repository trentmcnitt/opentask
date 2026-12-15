import XCTest

/// `SharePrefill`: what the share extension (`OpenTaskShare`) puts in its
/// title field, when Add can send it, and the body it sends.
final class SharePrefillTests: XCTestCase {

    private let link = URL(string: "https://example.com/articles/pancake-recipes")!

    // MARK: - Text

    func testTextAloneIsTrimmed() {
        let input = SharePrefill.Input(text: "  Buy more lantern oil \n")
        XCTAssertEqual(SharePrefill.prefill(input), "Buy more lantern oil")
    }

    func testTextKeepsItsInnerLineBreaks() {
        let input = SharePrefill.Input(text: "Call the plumber\nabout the blue tap")
        XCTAssertEqual(SharePrefill.prefill(input), "Call the plumber\nabout the blue tap")
    }

    func testWithNoLinkSelectedTextWinsOverTheItemTitle() {
        let input = SharePrefill.Input(itemTitle: "Kitchen notes", contentText: "Kitchen notes", text: "Descale the kettle")
        XCTAssertEqual(SharePrefill.prefill(input), "Descale the kettle")
    }

    func testWithNoLinkAndNoTextTheItemTitleIsUsed() {
        XCTAssertEqual(SharePrefill.prefill(.init(itemTitle: "Water the ferns")), "Water the ferns")
        XCTAssertEqual(SharePrefill.prefill(.init(contentText: "Water the ferns")), "Water the ferns")
    }

    // MARK: - Links

    func testLinkAloneIsJustTheLink() {
        XCTAssertEqual(SharePrefill.prefill(.init(url: link)), link.absoluteString)
    }

    func testLinkWithAPageTitleIsTitleDashLink() {
        // Safari: the page title arrives as attributedContentText.
        let input = SharePrefill.Input(contentText: "Twelve Pancake Recipes", url: link)
        XCTAssertEqual(
            SharePrefill.prefill(input),
            "Twelve Pancake Recipes — https://example.com/articles/pancake-recipes"
        )
    }

    func testItemTitleWinsOverContentTextAndText() {
        let input = SharePrefill.Input(
            itemTitle: "Pancake Recipes",
            contentText: "A page about pancakes",
            text: "pancakes",
            url: link
        )
        XCTAssertEqual(SharePrefill.prefill(input), "Pancake Recipes — \(link.absoluteString)")
    }

    func testPlainTextServesAsTheTitleWhenNothingElseCame() {
        let input = SharePrefill.Input(text: "Weekend breakfast idea", url: link)
        XCTAssertEqual(SharePrefill.prefill(input), "Weekend breakfast idea — \(link.absoluteString)")
    }

    func testATitleThatIsTheLinkCountsAsNoTitle() {
        let withSlash = URL(string: "https://example.com/")!
        XCTAssertEqual(SharePrefill.prefill(.init(contentText: "https://example.com", url: withSlash)), "https://example.com/")
        XCTAssertEqual(SharePrefill.prefill(.init(text: link.absoluteString, url: link)), link.absoluteString)
        XCTAssertEqual(SharePrefill.prefill(.init(itemTitle: " \(link.absoluteString) ", url: link)), link.absoluteString)
    }

    func testATitleThatIsTheLinkFallsThroughToTheNextOne() {
        let input = SharePrefill.Input(contentText: link.absoluteString, text: "Pancakes for Sunday", url: link)
        XCTAssertEqual(SharePrefill.prefill(input), "Pancakes for Sunday — \(link.absoluteString)")
    }

    func testTextThatAlreadyHoldsTheLinkIsNotDoubled() {
        let shared = "Read this later \(link.absoluteString) (via a friend)"
        XCTAssertEqual(SharePrefill.prefill(.init(text: shared, url: link)), shared)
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
