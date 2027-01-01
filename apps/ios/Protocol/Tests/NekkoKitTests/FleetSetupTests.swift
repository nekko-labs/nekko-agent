import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// *Set up now on my computer* (#5794).
@MainActor
final class FleetSetupTests: XCTestCase {
    var connections: [FakeConnection] = []

    /// `aaaa` has someone at its keyboard; `bbbb` has nobody.
    func makeStore() -> ComputersStore {
        var n = 0
        return ComputersStore(
            store: MemoryStore(),
            makeConnection: { cfg in
                let c = FakeConnection(config: cfg)
                let busy = cfg.room == "aaaa"
                c.replies = [
                    Channels.sessionsSummaries: { _ in [] },
                    Channels.providersList: { _ in [] },
                    Channels.activityState: { _ in ["userActive": .bool(busy), "chatActive": false, "headless": false, "strain": []] },
                    Channels.fleetOpenSetup: { _ in ["shown": .string(busy ? "notice" : "window")] },
                ]
                self.connections.append(c)
                return c
            },
            deviceName: { "Test iPhone" },
            deriveKey: { _, _ in Data(repeating: 7, count: 32) },
            newId: { n += 1; return "id-\(n)" },
            now: { 1_000 },
            summariesDebounce: 0.01,
            stayConnected: true)
    }

    func link(_ room: String) -> PairingLink {
        PairingLink(relayUrl: "wss://relay.example", room: room, key: "00112233445566778899aabbccddeeff",
                    hostKey: room == "aaaa" ? testHostKey : otherTestHostKey, pair: nil)
    }

    func settle() async {
        for _ in 0..<20 { await Task.yield() }
        try? await Task.sleep(nanoseconds: 30_000_000)
        for _ in 0..<20 { await Task.yield() }
    }

    func testListsWhoIsThereAndOpensOnTheComputerPickedWithoutSwitchingToIt() async throws {
        let s = makeStore()
        s.load()
        let b = try await s.pair(link("bbbb"))
        connections.last?.online()
        await settle()
        let a = try await s.pair(link("aaaa"))
        connections.last?.online()
        await settle()
        XCTAssertEqual(s.activeId, a)

        let rows = await s.fleetSetupRows()
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0.state) }), [a: .inUse, b: .free])

        let window = try await s.openFleetSetup(on: b)
        XCTAssertEqual(window, .window)
        let notice = try await s.openFleetSetup(on: a)
        XCTAssertEqual(notice, .notice)
        XCTAssertEqual(s.activeId, a, "the active computer stays")
        for c in connections { XCTAssertEqual(c.callsTo(Channels.fleetOpenSetup).first ?? [], [], "carries nothing") }

        // Never "open" when the computer didn't say so.
        let target = try XCTUnwrap(connections.first { $0.config.room == "bbbb" })
        target.replies[Channels.fleetOpenSetup] = { _ in [:] }
        do { _ = try await s.openFleetSetup(on: b); XCTFail("should say it doesn't know") } catch {}
    }

    func testOfferedOnlyWhereTheComputerShowsFleet() {
        XCTAssertTrue(PcSettings.from(["experimental": ["fleet": true]]).fleet)
        XCTAssertFalse(PcSettings.from(["experimental": ["fleet": false]]).fleet)
        XCTAssertFalse(PcSettings.from([:]).fleet)
        XCTAssertFalse(makeStore().offersFleetSetup)
    }

    func testStates() {
        XCTAssertEqual(FleetSetup.state(.online, nil), .online)
        XCTAssertEqual(FleetSetup.state(.online, ComputerUse(headless: true)), .inUse, "can't tell: a notification")
        XCTAssertEqual(FleetSetup.state(.connecting, nil), .connecting)
        XCTAssertEqual(FleetSetup.state(.offline, ComputerUse()), .away)
    }
}
