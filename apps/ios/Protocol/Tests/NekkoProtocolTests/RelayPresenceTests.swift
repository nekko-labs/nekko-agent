import XCTest
@testable import NekkoProtocol

/// The relay's word that the computer is offline ends every wait at once, and is asked
/// for while the phone dials the computer's own addresses (`/room-presence`).
extension RelayClientTests {
    final class FakePresence: RoomPresenceProbe, @unchecked Sendable {
        let lock = NSLock()
        var online: Bool?
        var delay: TimeInterval = 0
        var asked: [(url: String, room: String, auth: String)] = []

        init(online: Bool?) { self.online = online }

        func online(_ relayUrl: String, room: String, auth: String, timeout: TimeInterval) async -> Bool? {
            let (answer, wait): (Bool?, TimeInterval) = lock.sync {
                asked.append((relayUrl, room, auth))
                return (online, delay)
            }
            if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1e9)) }
            return answer
        }
    }

    static let hostedRoute = "wss://relay.test"

    /// LAN, tailnet and the hosted relay, best first. The open timeout is long, so a
    /// test that finishes quickly did not get there by timing the dials out.
    func threeRoutes(_ relay: FakeRelay, presence: FakePresence?, openTimeout: TimeInterval = 2) -> (RelayClient, Recorder) {
        var cfg = RelayConfig(relayUrl: Self.tailnetRoute, room: "abcd1234", key: "k", hostKey: relay.computer.publicKey, keyBytes: key,
                              deviceId: "dev-1", deviceName: "iPhone")
        cfg.alternates = [Self.lanRoute, Self.hostedRoute]
        cfg.handshakeTimeout = 5
        cfg.requestTimeout = 5
        cfg.retryBase = 0.02
        cfg.retryMax = 0.08
        cfg.offlinePoll = 0.04
        var rules = RouteRules()
        rules.openTimeout = openTimeout
        rules.probeInterval = 0.02
        rules.failureCooldown = 0.1
        rules.minDwell = 0.05
        cfg.routeRules = rules
        let c = RelayClient(config: cfg, transport: relay, presence: presence)
        let r = Recorder()
        r.attach(c)
        return (c, r)
    }

    func testACallFailsAtOnceWhenTheRelaySaysTheComputerIsOffline() async throws {
        let relay = FakeRelay(key: key, known: ["dev-1"])
        relay.sayOffline = ["relay.test"]
        // A long handshake wait: the call must not sit it out.
        let (c, r) = client(relay, handshakeTimeout: 10)
        c.connect()
        await r.await(.offline)
        let start = Date()
        do {
            _ = try await c.call("sessions:list")
            XCTFail("an offline computer can't answer")
        } catch let e as RelayError {
            XCTAssertEqual(e.message, "Your computer is offline.")
        }
        XCTAssertLessThan(Date().timeIntervalSince(start), 1, "not the 10 s handshake wait")

        // The computer comes back: the relay says so, it challenges, and calls go through.
        let conn = try XCTUnwrap(relay.sync { relay.current })
        conn.plain(["type": "agent-online"])
        conn.challenge()
        await r.await(.online)
        let answer = try await c.call("app:info")
        XCTAssertEqual(answer.string, "ok:app:info")
        c.close()
    }

    func testRedialsWhileTheComputerIsAwayStayOffline() async {
        let relay = FakeRelay(key: key, known: ["dev-1"])
        relay.sayOffline = ["relay.test"]
        let (c, r) = client(relay)
        c.connect()
        await r.await(.offline)
        // The socket drops (a network blip) and is dialed again: the computer is still
        // away, so the chat doesn't go back to "syncing" in between.
        relay.sync { relay.current }?.drop(1006, "network")
        await waitForDials(relay, 2)
        await sleep(0.05)
        let after = r.lock.sync { r.statuses.drop { $0.state != .offline } }
        XCTAssertFalse(after.contains { $0.state == .connecting })
        XCTAssertEqual(c.state, .offline)
        c.close()
    }

    func testWhileTheLanHangsTheHostedRelaysOfflineAnswerIsShownAndDialedAtOnce() async throws {
        let relay = FakeRelay(key: key, known: ["dev-1"])
        relay.unreachable["192.168.1.20:4400"] = true
        relay.unreachable["studio.tail1234.ts.net:4400"] = true
        relay.sayOffline = ["relay.test"]
        let presence = FakePresence(online: false)
        let (c, r) = threeRoutes(relay, presence: presence)
        let start = Date()
        c.connect()
        await r.await(.offline)
        XCTAssertLessThan(Date().timeIntervalSince(start), 1, "not after the LAN and tailnet dials time out")
        await r.await({ $0.state == .offline && $0.route == Self.hostedRoute })
        // Straight to the hosted relay: the tailnet isn't dialed on the way.
        let hosts = relay.sync { relay.urls }.compactMap { URL(string: $0)?.host }
        XCTAssertEqual(hosts, ["192.168.1.20", "relay.test"])
        let asked = try XCTUnwrap(presence.lock.sync { presence.asked.first })
        XCTAssertEqual(asked.url, Self.hostedRoute)
        XCTAssertEqual(asked.room, "abcd1234")
        XCTAssertEqual(asked.auth, E2E.relayAuth(secret: "k", room: "abcd1234"), "the room credential, never the secret")

        // Back: the hosted relay announces it and the handshake completes there.
        let conn = try XCTUnwrap(relay.sync { relay.current })
        conn.plain(["type": "agent-online"])
        conn.challenge()
        await r.await({ $0.state == .online && $0.route == Self.hostedRoute })
        c.close()
    }

    func testAnOnlineOrUnknownAnswerLeavesTheDialsAlone() async {
        for answer in [true, nil] as [Bool?] {
            let relay = FakeRelay(key: key, known: ["dev-1"])
            relay.unreachable["192.168.1.20:4400"] = true
            let presence = FakePresence(online: answer)
            let (c, r) = threeRoutes(relay, presence: presence, openTimeout: 0.1)
            c.connect()
            await r.await({ $0.state == .online && $0.route == Self.tailnetRoute })
            XCTAssertFalse(r.lock.sync { r.statuses.contains { $0.state == .offline } }, "\(String(describing: answer))")
            c.close()
        }
    }

    /// The computer can answer on the LAN while the hosted relay hasn't heard from it
    /// (its internet is down): a direct socket that opened is kept.
    func testALanThatAnswersIsKeptWhenTheHostedRelaySaysOffline() async {
        let relay = FakeRelay(key: key, known: ["dev-1"])
        let presence = FakePresence(online: false)
        presence.delay = 0.1
        let (c, r) = threeRoutes(relay, presence: presence)
        c.connect()
        await r.await({ $0.state == .online && $0.route == Self.lanRoute })
        await sleep(0.2)
        XCTAssertEqual(c.state, .online)
        XCTAssertEqual(c.route, Self.lanRoute)
        c.close()
    }

    func testTheHostedRelayIsNotAskedAboutItself() async {
        let relay = FakeRelay(key: key, known: ["dev-1"])
        let presence = FakePresence(online: false)
        var cfg = RelayConfig(relayUrl: Self.hostedRoute, room: "abcd1234", key: "k", hostKey: relay.computer.publicKey, keyBytes: key,
                              deviceId: "dev-1", deviceName: "iPhone")
        cfg.handshakeTimeout = 2
        let c = RelayClient(config: cfg, transport: relay, presence: presence)
        let r = Recorder()
        r.attach(c)
        c.connect()
        await r.await(.online)
        XCTAssertTrue(presence.lock.sync { presence.asked.isEmpty }, "its socket already says")
        c.close()
    }
}

final class RoomPresenceTests: XCTestCase {
    func testTheURLIsTheRelaysOwnWithTheRoomOnly() {
        XCTAssertEqual(HTTPRoomPresence.presenceURL("wss://nekko-agent-relay.fly.dev", room: "ab+cd")?.absoluteString,
                       "https://nekko-agent-relay.fly.dev/room-presence?room=ab%2Bcd")
        XCTAssertEqual(HTTPRoomPresence.presenceURL("ws://relay.example:4400/", room: "r1")?.absoluteString,
                       "http://relay.example:4400/room-presence?room=r1")
        XCTAssertNil(HTTPRoomPresence.presenceURL("https://not-a-socket", room: "r1"))
    }

    func testOnlyAPlainBooleanFromA200IsAnAnswer() {
        XCTAssertEqual(HTTPRoomPresence.parse(status: 200, body: Data(#"{"online":true}"#.utf8)), true)
        XCTAssertEqual(HTTPRoomPresence.parse(status: 200, body: Data(#"{"online":false}"#.utf8)), false)
        XCTAssertNil(HTTPRoomPresence.parse(status: 401, body: Data(#"{"online":false}"#.utf8)))
        XCTAssertNil(HTTPRoomPresence.parse(status: 404, body: nil), "a relay without the route")
        XCTAssertNil(HTTPRoomPresence.parse(status: 200, body: Data(#"{"online":"no"}"#.utf8)))
    }

    func testTheRelayFallbackIsTheFirstInternetRouteAfterTheCurrentOne() {
        let lan = "ws://192.168.1.20:4400", tailnet = "ws://studio.tail1234.ts.net:4400", hosted = "wss://relay.test"
        var s = RouteSupervisor(routes: [hosted, tailnet, lan])
        XCTAssertEqual(s.url, lan)
        XCTAssertEqual(s.relayFallback.map { s.routes[$0] }, hosted)
        XCTAssertTrue(s.fallBackToRelay(now: Date()))
        XCTAssertEqual(s.url, hosted)
        XCTAssertNil(s.relayFallback)
        XCTAssertFalse(s.fallBackToRelay(now: Date()))
        // Nothing hosted: nothing to fall back to.
        XCTAssertNil(RouteSupervisor(routes: [tailnet, lan]).relayFallback)
    }
}
