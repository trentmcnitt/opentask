import XCTest

/// The banner reconcile's coalescing (`ReconcileCoalescer`, 2026-12-08): a
/// burst of check-offs asks once while a reconcile is out and once after,
/// never once per tap — and the last change is always covered.
final class ReconcileCoalescerTests: XCTestCase {
    /// Counts runs; the first run waits at a gate until the test opens it,
    /// so requests can arrive while it is out.
    private actor Gate {
        private(set) var runs = 0
        private var waiter: CheckedContinuation<Void, Never>?
        private var started: CheckedContinuation<Void, Never>?
        private var hasStarted = false
        private var opened = false

        func run() async {
            runs += 1
            guard runs == 1 else { return }
            hasStarted = true
            started?.resume()
            started = nil
            if opened { return }
            await withCheckedContinuation { waiter = $0 }
        }

        func untilStarted() async {
            if hasStarted { return }
            await withCheckedContinuation { started = $0 }
        }

        func open() {
            opened = true
            waiter?.resume()
            waiter = nil
        }
    }

    func testOneRequestRunsOnce() async {
        let counter = Counter()
        let coalescer = ReconcileCoalescer { await counter.bump() }
        await coalescer.request()
        let runs = await counter.value
        XCTAssertEqual(runs, 1)
    }

    func testABurstWhileOneIsOutRunsOnceMoreNotOncePerRequest() async {
        let gate = Gate()
        let coalescer = ReconcileCoalescer { await gate.run() }
        let first = Task { await coalescer.request() }
        await gate.untilStarted()
        // Three more taps while the first reconcile is out: each returns at
        // once, and together they ask for exactly one more run.
        await coalescer.request()
        await coalescer.request()
        await coalescer.request()
        await gate.open()
        await first.value
        let runs = await gate.runs
        XCTAssertEqual(runs, 2)
    }

    func testRequestsAfterARunFinishedRunAgain() async {
        let counter = Counter()
        let coalescer = ReconcileCoalescer { await counter.bump() }
        await coalescer.request()
        await coalescer.request()
        let runs = await counter.value
        XCTAssertEqual(runs, 2)
    }

    private actor Counter {
        private(set) var value = 0
        func bump() { value += 1 }
    }
}
