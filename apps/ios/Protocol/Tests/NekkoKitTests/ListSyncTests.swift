import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

final class ListSyncTests: XCTestCase {
    func testAComputerIsSyncedOnlyOnceItsListWasReadOnThisConnection() {
        XCTAssertEqual(ListSync.phase(conn: .online, read: nil, suspended: false), .syncing)
        XCTAssertEqual(ListSync.phase(conn: .online, read: .fresh, suspended: false), .synced)
        XCTAssertEqual(ListSync.phase(conn: .online, read: .failed, suspended: false), .unreachable)
        XCTAssertEqual(ListSync.phase(conn: .connecting, read: nil, suspended: false), .syncing)
        XCTAssertEqual(ListSync.phase(conn: .offline, read: nil, suspended: false), .unreachable)
        XCTAssertEqual(ListSync.phase(conn: .idle, read: nil, suspended: true), .syncing, "about to be dialed again")
    }

    func testSyncingLastsUntilEveryComputerAnswersThenNamesTheOneAway() {
        func place(_ id: String, _ p: ListSync.Phase, _ at: Int64? = nil) -> ListSync.Place { .init(id: id, name: id, phase: p, readAt: at) }
        let both = ListSync(places: [place("a", .synced, 9), place("b", .syncing, 5), place("c", .unreachable, 3)])
        XCTAssertEqual(both.phase, .syncing)
        XCTAssertEqual(both.waiting.map(\.id), ["b"])
        XCTAssertEqual(both.syncedCount, 1)
        XCTAssertEqual(both.oldestReadAt, 5)
        let away = ListSync(places: [place("a", .synced), place("c", .unreachable, 3)])
        XCTAssertEqual(away.phase, .unreachable)
        XCTAssertEqual(away.waiting.map(\.id), ["c"])
        XCTAssertEqual(ListSync(places: []).phase, .synced)
    }

    func testTheSavedListKeepsWhoRanAndWhoWaited() throws {
        let raw: JSONValue = [
            ["id": "run", "title": "Runs", "updatedAt": 5, "activeRun": ["startedAt": 1]],
            ["id": "ask", "title": "Asks", "updatedAt": 4], ["id": "heard", "title": "Started since", "updatedAt": 3],
            ["id": "done", "title": "Done", "updatedAt": 2],
            ["id": "kid", "title": "Child", "updatedAt": 5, "createdAt": 5, "parentSessionId": "run", "activeRun": [:]],
        ]
        let list = SavedChatList(savedAt: 1, summaries: SessionSummary.visible(raw), folders: [], subagents: SessionSummary.subagents(raw),
                                 activity: ["ask": .needsYou, "heard": .running])
        let back = try XCTUnwrap(SavedChatList.from(list.json))
        XCTAssertEqual(back.activity, ["run": .running, "kid": .running, "heard": .running, "ask": .needsYou])
        XCTAssertEqual(back.summaries.map(\.id), ["run", "ask", "heard", "done"], "a sub-agent is not a chat of its own")
        XCTAssertEqual(back.subagents["run"]?.map(\.id), ["kid"])
        XCTAssertEqual(ChatSections.statusKey(back.activity["run"], chat: back.summaries[0]), "status:building")
        XCTAssertEqual(ChatSections.statusKey(back.activity["done"], chat: back.summaries[3]), "status:done")
    }

    func testAReadEndsARunThatFinishedUnheard() {
        let listed = SessionSummary.list([["id": "a"], ["id": "b", "activeRun": [:]], ["id": "c"], ["id": "img", "chatType": "image"]])
        let before: [String: Activity] = ["a": .running, "b": .running, "img": .running]
        var now = before
        now["c"] = .running
        XCTAssertEqual(ActivityTracker.reconciled(now, before: before, listed: listed), ["b": .running, "c": .running, "img": .running],
                       "one that began during the read, and image turns the list never marks, keep running")
    }
}

final class TurnMilestonesTests: XCTestCase {
    private func work(_ id: String, _ p: ToolPurpose, _ calls: [PurposeCall], running: Bool = false) -> TurnMilestones.Work {
        .init(id: id, purpose: p, calls: calls, running: running)
    }
    private func edit(_ path: String) -> PurposeCall { PurposeCall(name: "edit_file", input: ["path": .string(path)]) }
    private func sh(_ c: String, failed: Bool = false) -> PurposeCall { PurposeCall(name: "bash", input: ["command": .string(c)], failed: failed) }
    private let read = PurposeCall(name: "read_file", input: ["path": "a.swift"])

    func testAQuestionOrASmallTaskHasNone() {
        XCTAssertEqual(TurnMilestones.of([]), [])
        XCTAssertEqual(TurnMilestones.of([work("1", .explore, [read, read])]), [])
        XCTAssertEqual(TurnMilestones.of([work("1", .edit, [edit("a")])]), [])
        XCTAssertEqual(TurnMilestones.of([work("1", .explore, Array(repeating: read, count: 9))]), [], "reading is never a milestone")
    }

    func testALargerTaskListsWhatChanged() {
        let items = TurnMilestones.of([
            work("1", .edit, [edit("a.swift")]), work("2", .explore, [read]), work("3", .edit, [edit("b.swift")]),
            work("4", .check, [sh("npm test", failed: true)]), work("5", .git, [sh("git status")]),
            work("6", .git, [sh("git commit -m x && git push")]), work("7", .check, [sh("npm test")], running: true),
        ])
        XCTAssertEqual(items.map(\.text), ["Edited 2 files", "Ran the tests", "Committed and pushed", "Running the tests"])
        XCTAssertEqual(items.map(\.state), [.done, .failed, .done, .running])
        XCTAssertEqual(items[1].detail, "1 failed")
    }

    func testTheNewestStayWhenThereAreMany() {
        let many = (0..<8).map { i in work("\(i)", i % 2 == 0 ? .edit : .check, [i % 2 == 0 ? edit("\(i)") : sh("npm test")]) }
        let items = TurnMilestones.of(many)
        XCTAssertEqual(items.count, TurnMilestones.limit)
        XCTAssertEqual(items.last?.id, "milestone-7")
    }
}

extension StoreTests {
    func testAColdStartKeepsTheLastKnownStateUntilTheComputerAnswers() async throws {
        let cache = MemoryChatListCache()
        let s = makeStore()
        s.chatListCache = cache
        s.load()
        let id = try await s.pair(PairingLink(relayUrl: "wss://r", room: room, key: key, hostKey: testHostKey))
        XCTAssertEqual(s.listSync(on: nil).phase, .syncing)
        connections.last!.online()
        await settle()
        XCTAssertEqual(s.listSync(on: nil).phase, .synced)
        XCTAssertTrue(s.confirms(id))
        s.activity["s1"] = .running
        s.enterBackground(grace: 0)
        XCTAssertFalse(s.confirms(id), "nothing on screen is confirmed once the socket closes")
        XCTAssertEqual(cache.lists[id]?.activity, ["s1": .running])

        let s2 = makeStore()
        s2.chatListCache = cache
        s2.load()
        XCTAssertEqual(s2.activity["s1"], .running, "not Done just because nobody has answered yet")
        XCTAssertFalse(s2.confirms(id))
        connections.last!.online()
        await settle()
        XCTAssertEqual(s2.activity["s1"], .needsYou, "the computer's word replaces it")
        XCTAssertTrue(s2.confirms(id))
    }
}
