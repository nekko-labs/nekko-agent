import XCTest
@testable import NekkoProtocol

/// The loading skeleton's cycle, with Android's SkeletonTimingTest cases.
final class SkeletonTimingTests: XCTestCase {
    func testAPieceWaitsForItsTurnUndrawn() {
        XCTAssertEqual(SkeletonTiming.frame(elapsed: 0.2, index: 3).reveal, 0)
    }

    func testTypesInThenHoldsWholeThenFadesOut() {
        let c = SkeletonTiming.cycle
        XCTAssertEqual(SkeletonTiming.frame(elapsed: 0, index: 0).reveal, 0)
        XCTAssertEqual(SkeletonTiming.frame(elapsed: c * 0.5, index: 0), SkeletonTiming.Frame(reveal: 1, opacity: 1, light: 0))
        XCTAssertEqual(SkeletonTiming.frame(elapsed: c * 0.9, index: 0).opacity, 0.5, accuracy: 1e-9)
        let half = SkeletonTiming.frame(elapsed: c * 0.175, index: 0).reveal
        XCTAssertGreaterThan(half, 0.5)
        XCTAssertLessThan(half, 1)
    }

    func testLightsUpInTheAccentAsItStarts() {
        let c = SkeletonTiming.cycle
        XCTAssertEqual(SkeletonTiming.frame(elapsed: c * 0.12, index: 0).light, 1, accuracy: 1e-9)
        XCTAssertEqual(SkeletonTiming.frame(elapsed: c * 0.3, index: 0).light, 0, accuracy: 1e-9)
    }

    func testRepeatsEveryCycleAndStaggersInReadingOrder() {
        let c = SkeletonTiming.cycle
        XCTAssertEqual(SkeletonTiming.frame(elapsed: 0.5, index: 0), SkeletonTiming.frame(elapsed: 0.5 + c, index: 0))
        XCTAssertEqual(SkeletonTiming.frame(elapsed: 0.5, index: 0), SkeletonTiming.frame(elapsed: 0.5 + 2 * SkeletonTiming.stagger, index: 2))
    }
}
