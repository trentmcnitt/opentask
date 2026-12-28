import XCTest

/// The record of the banner a long-press is open on (`OpenLongPress`): every
/// process spares it, and what was held goes when the view closes.
final class OpenLongPressTests: XCTestCase {

    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("OpenLongPress-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        OpenLongPress.directoryOverride = directory
    }

    override func tearDownWithError() throws {
        OpenLongPress.directoryOverride = nil
        try FileManager.default.removeItem(at: directory)
    }

    // MARK: - NCL-7 sparing and holding

    func testNothingOpenSparesNothing() {
        XCTAssertEqual(OpenLongPress.sparing(["a", "b"]), ["a", "b"])
    }

    func testTheOpenBannerIsSparedAndGoesOnClosing() {
        XCTAssertNil(OpenLongPress.begin("task-1"))
        XCTAssertEqual(OpenLongPress.sparing(["task-1", "task-2"]), ["task-2"])
        XCTAssertEqual(OpenLongPress.end("task-1")?.id, "task-1", "held: remove it now")
        XCTAssertEqual(OpenLongPress.sparing(["task-1"]), ["task-1"], "closed: spared no more")
    }

    func testABannerNobodyWantedGoneStaysOnClosing() {
        _ = OpenLongPress.begin("slot-4")
        XCTAssertEqual(OpenLongPress.sparing(["task-2"]), ["task-2"])
        XCTAssertNil(OpenLongPress.end("slot-4"))
    }

    func testTheServersLaterWordReleasesTheHold() {
        _ = OpenLongPress.begin("task-1")
        _ = OpenLongPress.sparing(["task-1"])
        OpenLongPress.release("task-1")
        XCTAssertNil(OpenLongPress.end("task-1"))
    }

    // MARK: - NCL-7 an orphaned record

    func testTheNextOpenReplacesAnOrphanAndHandsBackWhatItHeld() {
        _ = OpenLongPress.begin("task-1")
        _ = OpenLongPress.sparing(["task-1"])
        // The extension was killed: no `end`.
        XCTAssertEqual(OpenLongPress.begin("task-2")?.id, "task-1")
        XCTAssertEqual(OpenLongPress.sparing(["task-1", "task-2"]), ["task-1"])
        XCTAssertNil(OpenLongPress.end("task-1"), "not the one that is open")
        XCTAssertEqual(OpenLongPress.end("task-2")?.id, "task-2")
    }

    /// The orphan's hold may be one just written by another process, so it is
    /// kept; its time spares a banner that came in later.
    func testReopeningTheSameNotificationKeepsItsHold() {
        _ = OpenLongPress.begin("task-1")
        _ = OpenLongPress.sparing(["task-1"])
        XCTAssertNil(OpenLongPress.begin("task-1"))
        XCTAssertNotNil(OpenLongPress.end("task-1"))
    }

    // MARK: - NCL-7 a newer banner under the same identifier

    func testAHoldCoversTheBannerItWasAboutNotOneDeliveredSince() throws {
        _ = OpenLongPress.begin("reminder-7")
        let at = Date(timeIntervalSinceReferenceDate: 800_000_000.25)
        OpenLongPress.hold("reminder-7", at: at)
        let held = try XCTUnwrap(OpenLongPress.end("reminder-7"))
        XCTAssertEqual(held, OpenLongPress.Held(id: "reminder-7", at: at))
        XCTAssertTrue(held.covers(deliveredAt: at.addingTimeInterval(-60)))
        XCTAssertFalse(held.covers(deliveredAt: at.addingTimeInterval(1)))
    }

    func testTheAppComingForwardClearsIt() {
        _ = OpenLongPress.begin("task-1")
        OpenLongPress.clear()
        XCTAssertNil(OpenLongPress.openId)
        XCTAssertEqual(OpenLongPress.sparing(["task-1"]), ["task-1"])
    }
}
