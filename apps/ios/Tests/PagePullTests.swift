import XCTest
@testable import NekkoNative

/// Pulling a chat up past its end: Nekko under the page, and the taps that go with him.
@MainActor
final class PagePullTests: XCTestCase {
    private var over: CGFloat = 0
    private var felt: [(what: PagePull.Feel, frame: PagePose?, at: Double)] = []
    private var now = 1000.0
    private var moved: CGFloat = 0
    private var reads = 0

    private func make(gap: CGFloat = 6, still: Bool = false, works: Bool = true) -> PagePull {
        let pull = PagePull()
        pull.gap = gap
        pull.still = still
        pull.clocked = false
        pull.overscroll = { self.over }
        pull.atEnd = { true }
        pull.move = { self.moved = $0 }
        pull.action = { self.reads += 1; return works }
        // `pose` is still the frame before: the tap is fired while its own frame is being made.
        pull.feel = { [unowned pull] what in self.felt.append((what, pull.pose, self.now)) }
        return pull
    }

    private func frame(_ pull: PagePull, _ count: Int = 1) {
        for _ in 0..<count { now += 1.0 / 120; pull.tick(now: now) }
    }

    /// Pull to `lift`, hold for the pop, and let go there.
    private func pullAndRelease(_ pull: PagePull, to lift: CGFloat) {
        pull.touched()
        over = 1
        pull.dragged(now: now)
        while over < lift { over = min(lift, over + 4); frame(pull) }
        frame(pull, 30)
        pull.released(now: now)
    }

    func testHeShowsOnlyPastTheLongerPullAndTheTapIsOnThatFrame() {
        let pull = make()
        pull.touched()
        over = 1
        pull.dragged(now: now)
        over = PagePose.arm - 1
        frame(pull, 40)
        XCTAssertFalse(pull.away)
        XCTAssertLessThan(pull.pose!.rise, 0.35, "only the tips of his ears")
        XCTAssertEqual(felt.map(\.what), [.ready])
        over = PagePose.arm
        frame(pull)
        XCTAssertEqual(felt.map(\.what), [.ready, .popped])
        XCTAssertEqual(felt[1].at, now)
        XCTAssertGreaterThan(pull.pose!.spin, 0, "the frame that taps is the first that shows him coming up")
        XCTAssertEqual(felt[1].frame?.spin, 0)
        // A wobble round the line neither hides him nor taps again.
        over = PagePose.arm - 8
        frame(pull, 20)
        over = PagePose.arm + 2
        frame(pull, 20)
        XCTAssertEqual(felt.count, 2)
        XCTAssertEqual(pull.pose!.rise, 1)
        pull.stop()
    }

    func testAShortPullReadsNothing() {
        let pull = make()
        pullAndRelease(pull, to: PagePose.arm - 5)
        over = 0
        frame(pull, 2)
        XCTAssertNil(pull.pose)
        XCTAssertEqual(reads, 0)
        XCTAssertFalse(pull.busy)
    }

    /// The app stuttered through the whole drag, so no frame ran between the pull and letting go.
    func testAPullLetGoBeforeAFrameStillReads() {
        let pull = make()
        pull.touched()
        over = 1
        pull.dragged(now: now)
        over = PagePose.arm
        pull.released(now: now)
        XCTAssertTrue(pull.busy)
        pull.stop()

        // Not even the finger's moves got through, only that it let go.
        let unseen = make()
        unseen.touched()
        unseen.released(now: now)
        XCTAssertTrue(unseen.busy)
        unseen.stop()
    }

    func testAShortOrCancelledPullWithNoFrameReadsNothing() {
        let pull = make()
        pull.touched()
        over = PagePose.arm - 1
        pull.dragged(now: now)
        pull.released(now: now)
        XCTAssertFalse(pull.busy)
        pull.touched()
        over = PagePose.arm + 20
        pull.released(cancelled: true, now: now)
        XCTAssertFalse(pull.busy)
        // Past the end with no finger on it: a fling's bounce is not a pull.
        pull.released(now: now)
        XCTAssertFalse(pull.busy)
        pull.stop()
    }

    func testTheLandingTapIsOnTheFrameThePageShuts() async {
        let pull = make(gap: 40)
        pullAndRelease(pull, to: 120)
        await Task.yield()
        XCTAssertTrue(pull.busy)
        frame(pull, 40)
        XCTAssertEqual(pull.pose!.lift(gap: 40), PagePose.hold, accuracy: 0.01)
        XCTAssertEqual(moved, PagePose.hold - 120, accuracy: 0.01, "held where he waits, wherever the scroll view's spring is")
        over = 0
        await wait { pull.refreshing == false }
        var shut: Double?
        for _ in 0..<400 where pull.busy {
            frame(pull)
            if shut == nil, let pose = pull.pose, pose.hem <= 0 { shut = now }
        }
        XCTAssertEqual(felt.map(\.what), [.ready, .popped, .landed])
        XCTAssertEqual(felt[2].at, shut)
        XCTAssertGreaterThan(felt[2].frame!.hem, 0, "the frame before was still open")
        XCTAssertNil(pull.pose)
        XCTAssertEqual(moved, 0)
        XCTAssertTrue(pull.smiling)
        XCTAssertFalse(pull.away)
        XCTAssertEqual(reads, 1)
    }

    func testAFailedReadHasNoFrightNoSmileAndNoLandingTap() async {
        let pull = make(works: false)
        pullAndRelease(pull, to: 120)
        over = 0
        await wait { pull.refreshing == false }
        for _ in 0..<400 where pull.busy {
            frame(pull)
            XCTAssertNotEqual(pull.pose?.face, .alert)
            XCTAssertEqual(pull.pose?.reach ?? 0, 0)
        }
        XCTAssertFalse(pull.busy)
        XCTAssertFalse(pull.smiling)
        XCTAssertEqual(felt.map(\.what), [.ready, .popped])
    }

    func testAFingerEndsTheActButNotTheRead() async {
        let pull = make()
        let gate = AsyncStream<Void>.makeStream()
        pull.action = { self.reads += 1; for await _ in gate.stream { break }; return true }
        pullAndRelease(pull, to: 120)
        over = 0
        frame(pull, 60)
        await wait { self.reads == 1 }
        pull.touched()
        frame(pull, 60)
        XCTAssertNil(pull.pose)
        XCTAssertTrue(pull.refreshing)
        pull.refresh(now: now)
        XCTAssertEqual(reads, 1, "one read at a time")
        gate.continuation.yield()
        await wait { !pull.busy }
        XCTAssertFalse(felt.contains { $0.what == .landed })
    }

    func testLeavingTheScreenEndsItQuietly() {
        let pull = make()
        pullAndRelease(pull, to: 120)
        pull.stop()
        XCTAssertNil(pull.pose)
        XCTAssertFalse(pull.busy)
        XCTAssertFalse(pull.smiling)
        XCTAssertEqual(moved, 0)
    }

    /// The blur under the title is in the scroll view as well, and must not go up with the page.
    func testOnlyThePageIsLifted() {
        let scroll = UIScrollView(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        scroll.contentSize = CGSize(width: 400, height: 1945)
        let blur = UIView(frame: scroll.bounds), page = UIView(frame: CGRect(origin: .zero, size: scroll.contentSize))
        scroll.addSubview(blur)
        scroll.addSubview(page)
        XCTAssertIdentical(PagePullProbeView.page(in: scroll), page)
    }

    /// Let go, the scroll view springs back ahead of the frame clock; the page keeps its edge.
    func testThePageHoldsWhileTheScrollViewSpringsBack() {
        let pull = make()
        pullAndRelease(pull, to: 120)
        frame(pull)
        let edge = over + moved
        over = 40
        pull.scrolled()
        XCTAssertEqual(over + moved, edge, accuracy: 0.001)
        pull.stop()
        pull.scrolled()
        XCTAssertEqual(moved, 0)
    }

    func testReducedMotionOnlyFadesHim() {
        for t in stride(from: 0.0, through: 0.56, by: 0.02) {
            let pose = PagePose.finished(t, turn: 1, gap: 6, still: true)
            XCTAssertEqual(pose.rise, 1)
            XCTAssertEqual(pose.hop, 0)
            XCTAssertEqual(pose.reach, 0)
        }
        XCTAssertEqual(PagePose.finished(0.56, turn: 1, gap: 6, still: true).fade, 0, accuracy: 0.001)
    }

    private func wait(_ done: () -> Bool) async {
        for _ in 0..<200 where !done() { try? await Task.sleep(for: .milliseconds(5)) }
    }
}
