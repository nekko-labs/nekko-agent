import XCTest
@testable import NekkoNative

@MainActor
final class FloatingUsageHardwareTests: XCTestCase {
    func testTheCollapsedSummaryNamesRealReadingsAndOfflineState() {
        let live = UsageHardwareSnapshot(computer: "Mac Studio", online: true, usageLoaded: true, usagePlaces: 2,
                                         tokens: 1_240_000, subscriptionTokens: 1_020_000, apiTokens: 220_000,
                                         apiCost: 4.82, offlinePlaces: 0, hardwareLoaded: true,
                                         cpu: 0.34, memory: 0.68, gpu: 0.42, loadedModels: 2)
        XCTAssertTrue(live.accessibilitySummary.contains("tokens"))
        XCTAssertTrue(live.accessibilitySummary.contains("CPU 34 percent"))
        XCTAssertTrue(live.accessibilitySummary.contains("Memory 68 percent"))
        XCTAssertTrue(live.accessibilitySummary.contains("GPU 42 percent"))
        XCTAssertTrue(live.hardwareAvailable)

        let offline = UsageHardwareSnapshot(computer: "Mac Studio", online: false, usageLoaded: true, usagePlaces: 1,
                                            tokens: 90, subscriptionTokens: 0, apiTokens: 90, apiCost: 0,
                                            offlinePlaces: 1, hardwareLoaded: true, hardwareError: "Unavailable")
        XCTAssertTrue(offline.accessibilitySummary.contains("Mac Studio offline"))
        XCTAssertFalse(offline.hardwareAvailable)
    }

    func testCollapseChoicePersistsOnThisPhone() throws {
        let suite = "nekko.tests.usage-hardware.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let first = Prefs(defaults: defaults)
        XCTAssertFalse(first.usageHardwareCollapsed)
        first.usageHardwareCollapsed = true
        XCTAssertTrue(Prefs(defaults: defaults).usageHardwareCollapsed)
    }
}
