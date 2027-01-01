import XCTest
@testable import NekkoNative

final class BackgroundReturnTests: XCTestCase {
    private let departure = Date(timeIntervalSince1970: 1_700_000_000)

    private func withDefaults(_ run: (UserDefaults) -> Void) throws {
        let suite = "background-return-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        run(defaults)
    }

    func testThresholdIsInclusiveForWarmAndColdReturns() throws {
        try withDefaults { defaults in
            for cold in [false, true] {
                for seconds: TimeInterval in [-1, 599.9, 600, 601] {
                    var route = BackgroundReturn(defaults: defaults)
                    route.depart(at: departure)
                    if cold { route = BackgroundReturn(defaults: defaults) }
                    route.activate(at: departure.addingTimeInterval(seconds))
                    XCTAssertEqual(route.take(), seconds >= 600, "cold=\(cold), seconds=\(seconds)")
                    route.activate(at: departure.addingTimeInterval(1_200))
                    XCTAssertFalse(route.take())
                }
            }
        }
    }

    func testInitialLaunchAndInactiveInterruptionsDoNotStartTimer() throws {
        try withDefaults { defaults in
            var route = BackgroundReturn(defaults: defaults)
            route.activate(at: departure)
            route.activate(at: departure.addingTimeInterval(3_600))
            XCTAssertFalse(route.take())
        }
    }

    func testExplicitRouteWinsBeforeActivationOrWhileWaitingForReadiness() throws {
        try withDefaults { defaults in
            for linkFirst in [true, false] {
                var route = BackgroundReturn(defaults: defaults)
                route.depart(at: departure)
                if linkFirst { route.cancel() }
                route.activate(at: departure.addingTimeInterval(600))
                if !linkFirst {
                    XCTAssertTrue(route.pending)
                    route.cancel()
                }
                XCTAssertFalse(route.take())
            }
        }
    }

    func testRepeatedLifecycleCallbacksStillYieldOnlyOneRequest() throws {
        try withDefaults { defaults in
            var route = BackgroundReturn(defaults: defaults)
            route.depart(at: departure)
            route.depart(at: departure.addingTimeInterval(30))
            route.activate(at: departure.addingTimeInterval(600))
            route.activate(at: departure.addingTimeInterval(601))
            XCTAssertTrue(route.take())
            XCTAssertFalse(route.take())
        }
    }
}
