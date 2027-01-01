import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// One reading of a provider's models and limits, shared by the chip, the limit line and the picker.
@MainActor
final class ProviderWatchTests: XCTestCase {
    private var used = 40.0

    private func makeStore(interval: TimeInterval) async throws -> (ComputersStore, FakeConnection) {
        var made: FakeConnection?
        let s = ComputersStore(
            store: MemoryStore(),
            makeConnection: { cfg in
                let c = FakeConnection(config: cfg)
                c.replies = [
                    Channels.modelsList: { _ in
                        return [["id": "opus", "name": "Opus 5.5"]]
                    },
                    Channels.limitsGet: { _ in
                        ["windows": [["id": "week", "label": "Week", "usedPercent": .double(self.used), "status": "allowed"]]]
                    },
                ]
                made = c
                return c
            },
            deviceName: { "iPhone" },
            deriveKey: { _, _ in Data(repeating: 7, count: 32) },
            summariesDebounce: 0.01, limitsInterval: interval)
        s.load()
        try await s.pair(PairingLink(relayUrl: "wss://r", room: "a1b2c3d4e5f60718", key: "00112233445566778899aabbccddeeff", hostKey: testHostKey))
        let c = try XCTUnwrap(made)
        c.online()
        await settle(0.03)
        return (s, c)
    }

    private func settle(_ seconds: Double) async {
        for _ in 0..<20 { await Task.yield() }
        try? await Task.sleep(for: .seconds(seconds))
        for _ in 0..<20 { await Task.yield() }
    }

    func testTwoViewsShareOneReadAndTheNameArrivesWithoutThePicker() async throws {
        let (s, c) = try await makeStore(interval: 10)
        let watchers = [Task { await s.watchProvider("claude") }, Task { await s.watchProvider("claude") }]
        await settle(0.05)
        XCTAssertEqual(s.models["claude"]?.first?.name, "Opus 5.5")
        XCTAssertEqual(LimitLine.tightest(s.limits["claude"])?.percent, 40)
        XCTAssertEqual(c.callsTo(Channels.limitsGet).count, 1)
        // A burst of updates inside the interval asks nothing more.
        for _ in 0..<5 { c.emit(Events.limitsUpdated, ["tokenKey": "x"]) }
        await settle(0.05)
        XCTAssertEqual(c.callsTo(Channels.limitsGet).count, 1)
        watchers.forEach { $0.cancel() }
    }

    func testAnUpdateReadsOnceWhileShownAndNeverAfter() async throws {
        let (s, c) = try await makeStore(interval: 0.05)
        let watcher = Task { await s.watchProvider("claude") }
        await settle(0.02)
        used = 90
        for _ in 0..<5 { c.emit(Events.limitsUpdated, ["tokenKey": "x"]) }
        await settle(0.15)
        XCTAssertEqual(LimitLine.tightest(s.limits["claude"])?.level, .near)
        XCTAssertEqual(c.callsTo(Channels.limitsGet).count, 2)
        watcher.cancel()
        await settle(0.02)
        c.emit(Events.limitsUpdated, ["tokenKey": "x"])
        await settle(0.1)
        XCTAssertEqual(c.callsTo(Channels.limitsGet).count, 2, "nothing on screen, nothing asked")
    }
}
