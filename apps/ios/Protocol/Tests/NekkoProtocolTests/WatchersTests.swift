import XCTest
@testable import NekkoProtocol

@MainActor
final class WatchersTests: XCTestCase {
    private func watch(_ id: String, _ kind: AgentWatch.Kind = .pr, at: Int64 = 100, status: AgentWatch.Status = .active, pending: Bool = false) -> AgentWatch {
        AgentWatch(id: id, kind: kind, status: status, deadlineAt: at, pending: pending)
    }

    func testABackgroundWatcherIsReadWithItsNameAndStartButNoDeadline() throws {
        let raw = try JSONValue.parse("""
        [{"id":"toolu_1","kind":"background","name":"Wait for the deploy","status":"active","startedAt":1000,"deadlineAt":0},
         {"id":"w1","kind":"pr","status":"active","deadlineAt":9,"auto":true,"checks":"pending"}, {"id":"x","kind":"newer","status":"active","deadlineAt":9}]
        """)
        let list = AgentWatch.list(raw)
        XCTAssertEqual(list.map(\.id), ["toolu_1", "w1"], "a kind this phone does not know is left out")
        XCTAssertEqual(list[0].name, "Wait for the deploy")
        XCTAssertFalse(list[0].isTimedWakeUp)
        XCTAssertTrue(list[1].auto)
        XCTAssertEqual(list[1].checks, .pending)
        let call = AgentRows.WatchCall(action: .create, kind: .background, url: nil, seconds: nil, prompt: "", id: "toolu_1")
        XCTAssertEqual(AgentRows.watchClock(call, view: list[0], now: 1000 + 12 * 60_000)?.text, "running 12 min", "never overdue")
    }

    func testTheNextWakeIsTheSoonestTimedOne() {
        XCTAssertEqual(Watchers.nextWake([watch("a", at: 300), watch("b", .timer, at: 200), watch("c", .clip, at: 5), watch("d", .background, at: 0)]), 200)
        XCTAssertNil(Watchers.nextWake([watch("d", .background, at: 0)]))
    }

    func testTheListOffersToCancelOnlyOnAStoppedChatOfItsOwnComputer() throws {
        func chat(_ fields: String) throws -> SessionSummary { try XCTUnwrap(SessionSummary.from(JSONValue.parse(#"{"id":"s"\#(fields)}"#))) }
        let own = try chat(#","activeWatchCount":2"#), both = try chat(#","activeWatchCount":1,"backgroundWatchCount":1"#), claude = try chat(#","backgroundWatchCount":1"#)
        XCTAssertTrue(Watchers.canCancel(own, activity: nil) && Watchers.canMarkDone(own, activity: nil))
        for c in [both, claude] {
            XCTAssertTrue(Watchers.canCancel(c, activity: nil))
            XCTAssertFalse(Watchers.canMarkDone(c, activity: nil), "something else can still wake it")
        }
        XCTAssertFalse(Watchers.canCancel(own, activity: .running))
        XCTAssertFalse(Watchers.canCancel(own, activity: .needsYou))
        XCTAssertFalse(Watchers.canCancel(try chat(#","activeWatchCount":1,"home":{"deviceId":"d"}"#), activity: nil))
        XCTAssertFalse(Watchers.canCancel(try chat(""), activity: nil))
    }

    func testCancellingWaitsUntilTheWatcherIsGone() async throws {
        var reads = 0, asked: [String] = []
        try await Watchers.cancel(["a"], list: { reads += 1; return reads < 3 ? [self.watch("a"), self.watch("b")] : [self.watch("b")] },
                                  cancel: { asked.append($0) }, pause: {})
        XCTAssertEqual(asked, ["a"], "only the one chosen")
        XCTAssertEqual(reads, 3)
    }

    func testCancellingAllLeavesEndedWatchesAlone() async throws {
        var left = [watch("a"), watch("b", .timer), watch("old", status: .done)], asked: [String] = []
        try await Watchers.cancel(nil, list: { left }, cancel: { id in asked.append(id); left.removeAll { $0.id == id } }, pause: {})
        XCTAssertEqual(asked, ["a", "b"])
    }

    func testAFailureIsToldOnlyWhileItStillWatches() async throws {
        struct Offline: Error {}
        do {
            try await Watchers.cancel(["a"], list: { [self.watch("a")] }, cancel: { _ in throw Offline() }, pause: {})
            XCTFail("should throw")
        } catch { XCTAssertTrue(error is Offline) }
        // It ended by itself while the request was on its way.
        try await Watchers.cancel(["a"], list: { [] }, cancel: { _ in throw Offline() }, pause: {})
        do {
            try await Watchers.cancel(["a"], list: { [self.watch("a")] }, cancel: { _ in }, pause: {}, tries: 3)
            XCTFail("should throw")
        } catch { XCTAssertEqual(error as? Watchers.StillWatching, .init()) }
    }
}
