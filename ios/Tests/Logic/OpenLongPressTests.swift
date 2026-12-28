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
        XCTAssertTrue(OpenLongPress.end("task-1"), "held: remove it now")
        XCTAssertEqual(OpenLongPress.sparing(["task-1"]), ["task-1"], "closed: spared no more")
    }

    func testABannerNobodyWantedGoneStaysOnClosing() {
        _ = OpenLongPress.begin("slot-4")
        XCTAssertEqual(OpenLongPress.sparing(["task-2"]), ["task-2"])
        XCTAssertFalse(OpenLongPress.end("slot-4"))
    }

    func testTheServersLaterWordReleasesTheHold() {
        _ = OpenLongPress.begin("task-1")
        _ = OpenLongPress.sparing(["task-1"])
        OpenLongPress.release("task-1")
        XCTAssertFalse(OpenLongPress.end("task-1"))
    }

    // MARK: - NCL-7 an orphaned record

    func testTheNextOpenReplacesAnOrphanAndHandsBackWhatItHeld() {
        _ = OpenLongPress.begin("task-1")
        _ = OpenLongPress.sparing(["task-1"])
        // The extension was killed: no `end`.
        XCTAssertEqual(OpenLongPress.begin("task-2"), "task-1")
        XCTAssertEqual(OpenLongPress.sparing(["task-1", "task-2"]), ["task-1"])
        XCTAssertFalse(OpenLongPress.end("task-1"), "not the one that is open")
        XCTAssertTrue(OpenLongPress.end("task-2"))
    }

    func testReopeningTheSameNotificationStartsAfresh() {
        _ = OpenLongPress.begin("task-1")
        _ = OpenLongPress.sparing(["task-1"])
        XCTAssertNil(OpenLongPress.begin("task-1"))
        XCTAssertFalse(OpenLongPress.end("task-1"))
    }

    func testTheAppComingForwardClearsIt() {
        _ = OpenLongPress.begin("task-1")
        OpenLongPress.clear()
        XCTAssertNil(OpenLongPress.openId)
        XCTAssertEqual(OpenLongPress.sparing(["task-1"]), ["task-1"])
    }
}
