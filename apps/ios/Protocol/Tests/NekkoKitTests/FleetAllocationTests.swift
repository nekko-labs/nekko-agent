import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Fleet's Allocation on a phone (#6197).
@MainActor
final class FleetAllocationTests: XCTestCase {
    var connection: FakeConnection!
    var reply: JSONValue = .null
    var refusal: String?
    var ids = 0

    static let fleet: JSONValue = [
        "profile": "p_home", "preference": "Balanced",
        "sizes": [["size": "Quick", "state": "goes", "first": ["here"], "can": 2], ["size": "Standard", "state": "goes", "first": ["here", "box"], "can": 2],
                  ["size": "Heavy", "state": "waits", "first": [], "can": 1]],
        "computers": [["id": "here", "live": "free", "tier": "Standard", "when": "idle", "model": "small", "loaded": ["small", "large"]],
                      ["id": "box", "name": "GPU tower", "live": "hours", "tier": "Heavy", "when": "hours", "model": "gone", "loaded": ["large"], "form": "server",
                       "hours": ["days": [1, 9], "from": "22:30", "to": "06:00"]]],
    ]

    func makeModel() async throws -> FleetAllocationModel {
        let s = ComputersStore(
            store: MemoryStore(),
            makeConnection: { cfg in
                let c = FakeConnection(config: cfg)
                c.replies = [
                    Channels.sessionsSummaries: { _ in [] }, Channels.providersList: { _ in [] },
                    Channels.fleetAllocation: { _ in self.reply },
                    Channels.fleetSetAllocation: { _ in if let r = self.refusal { throw RelayError(r, fromComputer: true) }; return ["saved": true] },
                ]
                self.connection = c
                return c
            },
            deviceName: { "Test iPhone" }, deriveKey: { _, _ in Data(repeating: 7, count: 32) }, newId: { self.ids += 1; return "id\(self.ids)" }, now: { 1_000 }, summariesDebounce: 0.01, stayConnected: true)
        s.load()
        _ = try await s.pair(PairingLink(relayUrl: "wss://relay.example", room: "aaaa", key: "00112233445566778899aabbccddeeff", hostKey: testHostKey, pair: nil))
        connection.online()
        await settle()
        keep = s
        return FleetAllocationModel(store: s, settle: .milliseconds(20))
    }
    var keep: ComputersStore?

    func settle() async {
        for _ in 0..<20 { await Task.yield() }
        try? await Task.sleep(nanoseconds: 60_000_000)
        for _ in 0..<20 { await Task.yield() }
    }

    func testReadsWhereWorkGoesAndEachComputersPart() throws {
        let a = try XCTUnwrap(FleetAllocation.from(Self.fleet))
        XCTAssertEqual(a.next, [.quick: .to("here"), .standard: .any(2), .heavy: .waits])
        let box = a.computers[1]
        XCTAssertEqual(box.hours, .init(days: [1], from: 22 * 60 + 30, to: 6 * 60))
        XCTAssertEqual(box.hours?.overnight, true)
        XCTAssertEqual(box.models, ["large", "gone"], "the chosen one stays on the menu when it is not loaded")
        XCTAssertTrue(box.isServer)
        XCTAssertNil(a.computers[0].name)
        XCTAssertNil(FleetAllocation.from(.null), "Fleet is off there")
    }

    func testWhatIsSentIsOnlyWhatChanged() {
        XCTAssertEqual(FleetAllocation.Change.preference(.dedicated).json, ["preference": "Dedicated"])
        XCTAssertEqual(FleetAllocation.Change.model("box", nil).json, ["hosts": ["box": ["model": ""]]])
        XCTAssertEqual(FleetAllocation.Change.size("box", .heavy).json, ["hosts": ["box": ["tier": "Heavy"]]])
        XCTAssertEqual(FleetAllocation.Change.when("box", .off).json, ["hosts": ["box": ["when": "off"]]])
        XCTAssertEqual(FleetAllocation.Change.hours("box", .init(days: [5, 1], from: 65, to: 0)).json,
                       ["hosts": ["box": ["when": "hours", "hours": ["days": [1, 5], "from": "01:05", "to": "00:00"]]]])
    }

    func testReopeningJoinsPendingAllocationWrites() async throws {
        reply = Self.fleet
        _ = try await makeModel()
        let store = try XCTUnwrap(keep)
        var first: FleetAllocationModel? = store.sharedAllocation()
        await first?.load()
        first?.change(.when("box", .off))
        weak var pending = first
        first = nil
        let reopened = store.sharedAllocation()
        XCTAssertTrue(reopened === pending)
        reopened.change(.when("box", .hours))
        await settle()
        XCTAssertEqual(connection.callsTo(Channels.fleetSetAllocation).count, 2)
    }

    func testAChangeShowsAtOnceIsSentOnceAndIsReadBack() async throws {
        reply = Self.fleet
        let m = try await makeModel()
        await m.load()
        m.change(.when("box", .off))
        XCTAssertEqual(m.allocation?.computers[1].when, .off)
        await settle()
        XCTAssertEqual(connection.callsTo(Channels.fleetSetAllocation), [[["profile": "p_home", "hosts": ["box": ["when": "off"]]]]])
        XCTAssertEqual(m.allocation?.computers[1].when, .hours, "what the computer says is what stays")
        XCTAssertNil(m.notice)
    }

    func testPendingHoursExpireAcrossReconnect() async throws {
        reply = Self.fleet
        let m = try await makeModel()
        await m.load()
        m.change(.hours("box", .init(days: [1], from: 60, to: 0)))
        connection.status(RelayStatus(.connecting))
        connection.online()
        await settle()
        XCTAssertTrue(connection.callsTo(Channels.fleetSetAllocation).isEmpty)
        XCTAssertEqual(m.notice, .offline)
    }

    func testTurningTheTimeWheelIsOneChange() async throws {
        reply = Self.fleet
        let m = try await makeModel()
        await m.load()
        for from in [60, 120, 180] { m.change(.hours("box", .init(days: [1], from: from, to: 0))) }
        await settle()
        let sent = connection.callsTo(Channels.fleetSetAllocation)
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?.first?["hosts"]?["box"]?["hours"]?.str("from"), "03:00")
    }

    func testHoursStillBeingTurnedNeverReachAnotherComputer() async throws {
        reply = Self.fleet
        let m = try await makeModel()
        await m.load()
        let first = try XCTUnwrap(connection)
        m.change(.hours("here", .init(days: [1], from: 60, to: 0)))
        m.change(.preference(.personal))
        _ = try await keep?.pair(PairingLink(relayUrl: "wss://relay.example", room: "bbbb", key: "ffeeddccbbaa99887766554433221100", hostKey: otherTestHostKey, pair: nil))
        connection.online()
        m.change(.when("here", .always))
        await settle()
        XCTAssertFalse(first === connection)
        XCTAssertTrue(connection.callsTo(Channels.fleetSetAllocation).isEmpty)
    }

    func testARefusedChangeSaysSoAndShowsWhatIsSaved() async throws {
        reply = Self.fleet
        refusal = "Not allowed from a paired phone (change-off): fleet:setAllocation"
        let m = try await makeModel()
        await m.load()
        m.change(.preference(.personal))
        await settle()
        XCTAssertEqual(m.allocation?.preference, .balanced)
        guard case .refused = m.notice else { return XCTFail("\(String(describing: m.notice))") }
    }

    func testAChangeThatWasNotSavedIsTakenBackEvenWhenNothingCanBeRead() async throws {
        reply = Self.fleet
        refusal = "The connection dropped."
        let m = try await makeModel()
        await m.load()
        connection.replies[Channels.fleetAllocation] = { _ in throw RelayError("The connection dropped.", fromComputer: false) }
        m.change(.preference(.personal))
        m.change(.size("here", .heavy))
        XCTAssertEqual(m.allocation?.preference, .personal)
        await settle()
        XCTAssertEqual(m.allocation?.preference, .balanced)
        XCTAssertEqual(m.allocation?.computers[0].size, .standard)
        XCTAssertEqual(m.notice, .notSaved)
        refusal = nil
        m.change(.preference(.dedicated))
        await settle()
        XCTAssertEqual(m.allocation?.preference, .dedicated, "one that was saved stays")
    }

    func testRefusalSurvivesAllocationDisappearing() async throws {
        reply = Self.fleet
        let m = try await makeModel()
        await m.load()
        refusal = "Not allowed from a paired phone (change-off): fleet:setAllocation"
        reply = .null
        m.change(.preference(.personal))
        await settle()
        XCTAssertNil(m.allocation)
        guard case .refused = m.notice else { return XCTFail("Lost the refusal") }
    }

    func testAnOlderComputerHasNone() async throws {
        let m = try await makeModel()
        connection.replies[Channels.fleetAllocation] = { _ in throw RelayError("Not allowed from a paired phone (channel-denied): fleet:allocation", fromComputer: true) }
        await m.load()
        XCTAssertNil(m.allocation)
        m.change(.preference(.personal))
        await settle()
        XCTAssertTrue(connection.callsTo(Channels.fleetSetAllocation).isEmpty)
    }
}
