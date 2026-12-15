import XCTest

/// The deadlines nag's long-press (`DeadlinesNagList`, RULE DUE-LONGPRESS):
/// the Due page's waiting rows in the server's order, read-only, paged like
/// every notification list. Every title is invented.
final class DeadlinesNagListTests: XCTestCase {

    // MARK: - DUE-LONGPRESS

    private let now = ISO8601DateFormatter().date(from: "2026-01-14T18:00:00Z")!

    private func row(
        _ id: Int, _ state: SegmentTaskDTO.State = .waiting, priority: Int = 0, deadline: String = "2026-01-20T17:00:00Z",
        project: Int = 0, net: Bool = false, open: Bool = false
    ) -> SegmentTaskDTO {
        SegmentTaskDTO(
            task: TaskDTO(
                id: id, projectId: project, title: "Invented deadline \(id)", priority: priority, deadlineAt: deadline
            ),
            state: state, safetyNet: net, openWindow: open
        )
    }

    private func page(_ rows: [SegmentTaskDTO]) -> [TaskSegmentDTO] {
        [
            TaskSegmentDTO(horizon: "days", tasks: [row(900)]),
            TaskSegmentDTO(horizon: SegmentKind.deadlinesRaw, tasks: rows),
        ]
    }

    /// The page's order is the server's: nothing is re-sorted — not by
    /// priority, deadline or id — and only waiting rows are listed (the web's
    /// `waitingRows`); other segments' rows never are.
    func testKeepsThePagesOwnOrderAndOnlyWaitingRows() {
        let rows = DeadlinesNagList.rows(
            page([
                row(7, priority: 0, deadline: "2026-01-30T17:00:00Z"),
                row(3, .considered),
                row(9, priority: 4, deadline: "2026-01-15T17:00:00Z"),
                row(1, .deferred),
                row(5, priority: 2),
            ]),
            projects: nil, now: now
        )
        XCTAssertEqual(rows.map(\.id), [7, 9, 5])
        XCTAssertEqual(rows.map(\.priority), [0, 4, 2])
    }

    /// The real answer the apps get (`reminders-deadlines.json`): the
    /// fixture's waiting ids, in the fixture's order (which is not id order).
    func testTheContractFixtureInItsOwnOrder() throws {
        let payload = try Fixtures.decode(RemindersPayload.self, "reminders-deadlines")
        let page = try XCTUnwrap(payload.taskSegments.first { $0.horizon == SegmentKind.deadlinesRaw })
        let waiting = page.tasks.filter { $0.state == .waiting }.map(\.id)
        let rows = DeadlinesNagList.rows(payload.taskSegments, projects: nil, now: now)
        XCTAssertEqual(rows.map(\.id), waiting)
        XCTAssertFalse(waiting.isEmpty)
        XCTAssertNotEqual(waiting, waiting.sorted(), "the fixture should pin an order that isn't id order")
        XCTAssertEqual(rows.map(\.safetyNet), page.tasks.filter { $0.state == .waiting }.map(\.safetyNet))
    }

    /// The open-window fixture: `window` decodes, the open row comes last as
    /// the server sent it, and the two groups get the web's headings.
    func testOpenWindowFixtureGetsTheGroupHeadings() throws {
        let payload = try Fixtures.decode(RemindersPayload.self, "reminders-open-window")
        let page = try XCTUnwrap(payload.taskSegments.first { $0.horizon == SegmentKind.deadlinesRaw })
        XCTAssertEqual(page.tasks.map(\.openWindow), [false, false, true])
        let rows = DeadlinesNagList.rows(payload.taskSegments, projects: nil, now: now)
        XCTAssertEqual(rows.map(\.id), page.tasks.map(\.id))
        let state = loaded(rows)
        let headings = DeadlinesNagList.headings(state)
        XCTAssertEqual(state.pageRows.map { headings[$0.checklistKey] }, ["Coming due \u{00B7} 2", nil, "Open window \u{00B7} 1"])
    }

    private func loaded(_ rows: [DeadlinesNagList.Row]) -> DeadlinesNagList.State {
        var state = DeadlinesNagList.opening()
        state.apply(fetched: rows)
        return state
    }

    private func pageHeadings(_ state: DeadlinesNagList.State) -> [String?] {
        let headings = DeadlinesNagList.headings(state)
        return state.pageRows.map { headings[$0.checklistKey] }
    }

    /// Headings only when both groups have rows (no empty chrome).
    func testNoHeadingsForAPageOfOneGroup() {
        for open in [false, true] {
            let state = loaded(DeadlinesNagList.rows(page([row(1, open: open), row(2, open: open)]), projects: nil, now: now))
            XCTAssertEqual(pageHeadings(state), [nil, nil])
            XCTAssertNil(state.rows[0].group)
        }
    }

    /// A page that starts mid-group repeats its group's heading on its first
    /// row; each heading carries its group's count, as the web's pills do.
    func testAPageStartingMidGroupRepeatsItsHeading() {
        // 4 Coming due, then 5 Open window: page 1 = 4 due + 2 open, page 2 =
        // the other 3 open, starting mid-group.
        let rows = (1 ... 4).map { row($0) } + (5 ... 9).map { row($0, open: true) }
        var state = loaded(DeadlinesNagList.rows(page(rows), projects: nil, now: now))
        XCTAssertEqual(
            pageHeadings(state),
            ["Coming due \u{00B7} 4", nil, nil, nil, "Open window \u{00B7} 5", nil]
        )
        state.showMore()
        XCTAssertEqual(state.pageRows.map(\.id), [7, 8, 9])
        XCTAssertEqual(pageHeadings(state), ["Open window \u{00B7} 5", nil, nil])
    }

    /// Each row carries what it draws: title, priority, deadline, passed,
    /// safety net, and the project's name and colour (none without projects).
    func testRowFields() {
        let projects = [ProjectDTO(id: 4, name: "Invented garden", color: "green")]
        let rows = DeadlinesNagList.rows(
            page([
                row(1, priority: 3, deadline: "2026-01-14T17:00:00Z", project: 4, net: true),
                row(2, deadline: "2026-01-20T17:00:00Z", project: 99),
            ]),
            projects: projects, now: now
        )
        XCTAssertEqual(rows[0].title, "Invented deadline 1")
        XCTAssertEqual(rows[0].priority, 3)
        XCTAssertEqual(rows[0].deadline, ISO8601DateFormatter().date(from: "2026-01-14T17:00:00Z"))
        XCTAssertTrue(rows[0].isPassed)
        XCTAssertTrue(rows[0].safetyNet)
        XCTAssertEqual(rows[0].projectName, "Invented garden")
        XCTAssertEqual(rows[0].projectColor, "green")
        XCTAssertFalse(rows[1].isPassed)
        XCTAssertFalse(rows[1].safetyNet)
        XCTAssertNil(rows[1].projectName, "an unknown project goes without a name")
        XCTAssertNil(DeadlinesNagList.rows(page([row(1, project: 4)]), projects: nil, now: now)[0].projectName)
    }

    /// No deadlines segment (the task-queue switch off, an older server):
    /// nothing listed, and the loaded state says so.
    func testNoPageIsAnEmptyList() {
        let rows = DeadlinesNagList.rows([TaskSegmentDTO(horizon: "days", tasks: [row(1)])], projects: nil, now: now)
        XCTAssertEqual(rows, [])
        var state = DeadlinesNagList.opening()
        state.apply(fetched: rows)
        XCTAssertTrue(state.isEmpty)
    }

    /// Read-only: no buttons registered or offered; no mark can be made, by a
    /// tap, Check all or a restored memory; no Check all link.
    func testReadOnlyHasNoActionsAndNoMarks() {
        XCTAssertEqual(DeadlinesNagList.actions, [])
        var state = DeadlinesNagList.opening()
        XCTAssertTrue(state.isReadOnly)
        state.apply(fetched: DeadlinesNagList.rows(page((1 ... 4).map { row($0) }), projects: nil, now: now))
        XCTAssertNil(state.checkAllWord)
        state.toggle("d:1")
        state.choose("d:2", .did)
        state.checkAllOrNone()
        state.restore(marks: ["d:3": .check], page: 0)
        XCTAssertEqual(state.markedCount, 0)
        XCTAssertTrue(state.marked.isEmpty)
        XCTAssertEqual(state.headerCount(noun: DeadlinesNagList.countNoun), "4 on the page")
    }

    /// Paging as every notification list (NCL-2): 6 a page, "2 of 3".
    func testPagesLikeTheOtherLists() {
        var state = DeadlinesNagList.opening()
        state.apply(fetched: DeadlinesNagList.rows(page((1 ... 14).map { row($0) }), projects: nil, now: now))
        XCTAssertEqual(state.pageCount, 3)
        XCTAssertEqual(state.pageRows.map(\.id), [1, 2, 3, 4, 5, 6])
        XCTAssertFalse(state.showsLess)
        state.showMore()
        XCTAssertEqual(state.pageLabel, "2 of 3")
        XCTAssertEqual(state.pageRows.map(\.id), [7, 8, 9, 10, 11, 12])
        state.showMore()
        XCTAssertEqual(state.pageRows.map(\.id), [13, 14])
        XCTAssertEqual(state.pageSpacers, 4)
        XCTAssertFalse(state.showsMore)
        state.restore(marks: [:], page: 0)
        XCTAssertEqual(state.page, 0, "a read-only list still restores its page")
    }

    /// The window field survives the caches' encode/decode.
    func testOpenWindowRoundTrips() throws {
        let encoded = try JSONEncoder().encode([row(1, open: true), row(2)])
        let decoded = try JSONDecoder().decode([SegmentTaskDTO].self, from: encoded)
        XCTAssertEqual(decoded.map(\.openWindow), [true, false])
    }
}
