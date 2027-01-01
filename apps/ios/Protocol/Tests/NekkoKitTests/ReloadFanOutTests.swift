import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// A chat re-read after a turn, a card or a setting does not re-read the runnable
/// skills, which none of those change (#3388, audit item 10). The first read and
/// a reconnect still do.
@MainActor
final class ReloadFanOutTests: XCTestCase {
    func testOlderPageSurvivesRefreshOnlyAtMatchingBoundary() async throws {
        let (s, c) = try await ChatModelTests.makeOnline()
        c.sessionPages = true
        c.replies[Channels.sessionPage] = { args in
            if args.count == 1 { return ["id": "s", "omittedMessages": 1, "messages": [["id": "b", "role": "user"]]] }
            return ["id": "s", "messages": [["id": "a", "role": "user"]]]
        }
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.reload()
        await chat.loadEarlier()
        await chat.reload()
        XCTAssertEqual(chat.session?.messages.map(\.id), ["a", "b"])
        XCTAssertEqual(c.callsTo(Channels.sessionPage), [["s"], ["s", "b", 100], ["s"]])
        c.replies[Channels.sessionPage] = { _ in ["id": "s", "omittedMessages": 1, "messages": [["id": "c", "role": "user"]]] }
        await chat.reload()
        XCTAssertEqual(chat.session?.messages.map(\.id), ["c"])
    }

    /// `before` ids are numbers: message n of a chat whose every tenth message is a prompt and the rest tool steps.
    private nonisolated static func page(_ before: Int, _ count: Int) -> JSONValue {
        let start = max(0, before - count)
        let rows: [JSONValue] = (start..<before).map { ["id": .string("\($0)"), "role": .string($0 % 10 == 0 ? "user" : "tool")] }
        return ["id": "s", "omittedMessages": .int(Int64(start)), "messages": .array(rows)]
    }

    func testOneLoadReadsOnUntilThereAreSeveralPrompts() async throws {
        let (s, c) = try await ChatModelTests.makeOnline()
        c.sessionPages = true
        // Large messages: the computer sends 20 a page, two prompts each.
        c.replies[Channels.sessionPage] = { args in
            guard args.count > 1, case .string(let id) = args[1] else { return Self.page(200, 20) }
            return Self.page(Int(id)!, 20)
        }
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.reload()
        await chat.loadEarlier()
        XCTAssertEqual(chat.session?.messages.map(\.id), (120..<200).map(String.init), "three pages, six prompts")
        XCTAssertEqual(chat.session?.omittedMessages, 120)
    }

    func testEarlierMessagesSurviveARefreshAndALaterFailedRead() async throws {
        let (s, c) = try await ChatModelTests.makeOnline()
        c.sessionPages = true
        c.replies[Channels.sessionPage] = { args in
            guard args.count > 1, case .string(let id) = args[1] else { return Self.page(200, 20) }
            if id == "160" { throw RelayError("busy") }
            return Self.page(Int(id)!, 20)
        }
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.reload()
        let load = Task { await chat.loadEarlier() }
        // The running turn saved another message while the older ones were read.
        c.replies[Channels.sessionPage] = { args in
            guard args.count > 1, case .string(let id) = args[1] else { return Self.page(201, 21) }
            if id == "160" { throw RelayError("busy") }
            return Self.page(Int(id)!, 20)
        }
        await chat.reload()
        await load.value
        XCTAssertEqual(chat.session?.messages.first?.id, "160", "the page that did arrive is kept")
        XCTAssertEqual(chat.session?.omittedMessages, 160)
        XCTAssertEqual(chat.session?.messages.last?.id, "200", "and so is the refresh")
        XCTAssertTrue(chat.earlierFailed)
    }

    func testSkillsAreReadOnceNotOnEveryReload() async throws {
        let (s, c) = try await ChatModelTests.makeOnline()
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        XCTAssertEqual(c.callsTo(Channels.skillsRunnable).count, 1, "the first read")
        XCTAssertEqual(chat.skills.map(\.name), ["review"])
        let sessionReads = c.callsTo(Channels.sessionGet).count

        for _ in 0..<3 {
            c.event(["type": "done", "sessionId": "s"])
            try await Task.sleep(nanoseconds: 400_000_000)
        }
        await chat.reload()
        XCTAssertGreaterThan(c.callsTo(Channels.sessionGet).count, sessionReads, "the chat itself is still re-read")
        XCTAssertGreaterThan(c.callsTo(MonitorChannels.contextPreview).count, 1, "and so is its context")
        XCTAssertEqual(c.callsTo(Channels.skillsRunnable).count, 1, "four re-reads, no skills read")
        XCTAssertEqual(chat.skills.map(\.name), ["review"], "the list stays")
        chat.stop()
    }

    func testAReconnectReadsSkillsAgain() async throws {
        let (s, c) = try await ChatModelTests.makeOnline()
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        chat.connectionChanged(.offline)
        chat.connectionChanged(.online)
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(c.callsTo(Channels.skillsRunnable).count, 2)
        chat.stop()
    }

    func testASkillsReadThatFailedIsTriedAgainByTheNextReload() async throws {
        let (s, c) = try await ChatModelTests.makeOnline()
        c.replies[Channels.skillsRunnable] = { _ in throw RelayError("busy") }
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        XCTAssertTrue(chat.skills.isEmpty)
        c.replies[Channels.skillsRunnable] = { _ in [["name": "review", "description": "Review"]] }
        await chat.reload()
        XCTAssertEqual(chat.skills.map(\.name), ["review"])
        await chat.reload()
        XCTAssertEqual(c.callsTo(Channels.skillsRunnable).count, 2, "two tries, then it is known")
        chat.stop()
    }
}
