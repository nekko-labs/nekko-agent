import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// A reply that stopped: the chat says why when it is opened, and Retry carries it on without a new message.
@MainActor
final class StoppedReplyTests: XCTestCase {
    private static let failed: JSONValue = [
        "id": "s", "title": "T", "providerId": "p", "modelId": "m", "queue": [],
        "messages": [["id": "u1", "role": "user", "content": "Go"], ["id": "a1", "role": "assistant", "content": "Half"]],
        "turnFailure": ["message": "You've hit your 5-hour limit", "afterMessageId": "a1"],
    ]

    private func open(_ session: JSONValue = StoppedReplyTests.failed) async throws -> (ChatModel, FakeConnection) {
        let (s, c) = try await ChatModelTests.makeOnline()
        c.replies[Channels.sessionGet] = { _ in session }
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        return (chat, c)
    }

    func testAChatOpenedLaterSaysWhyItStopped() async throws {
        let (chat, _) = try await open()
        XCTAssertEqual(chat.stoppedReply(now: 1)?.kind, .limit)
        XCTAssertTrue(chat.canCarryOn)
        XCTAssertTrue(chat.stoppedReplySays("You've hit your 5-hour limit"))
        XCTAssertFalse(chat.stoppedReplySays("The model is not available"))
        chat.stop()
    }

    func testRetryResumesWithoutAMessage() async throws {
        let (chat, c) = try await open()
        c.replies[Channels.chatSend] = { _ in .null }
        try chat.resume()
        XCTAssertTrue(chat.running)
        XCTAssertNil(chat.stoppedReply(now: 1), "nothing to say while it runs")
        try await Task.sleep(nanoseconds: 200_000_000)
        let sent = try XCTUnwrap(c.callsTo(Channels.chatSend).first?.first)
        XCTAssertEqual(sent["resume"], true)
        XCTAssertEqual(sent.str("text"), "")
        XCTAssertNil(sent["clientMessageId"])
        XCTAssertTrue(chat.waiting.isEmpty)
        chat.stop()
    }

    func testARefusedRetryIsSaid() async throws {
        let (chat, c) = try await open()
        c.replies[Channels.chatSend] = { _ in throw RelayError("No such model", fromComputer: true) }
        try chat.resume()
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertFalse(chat.running)
        XCTAssertNotNil(chat.error)
        XCTAssertNotNil(chat.stoppedReply(now: 1))
        chat.stop()
    }

    func testASubagentsChatOnlyShowsWhy() async throws {
        guard case .object(var o) = Self.failed else { return XCTFail() }
        o["parentSessionId"] = "parent"
        let (chat, _) = try await open(.object(o))
        XCTAssertNotNil(chat.stoppedReply(now: 1))
        XCTAssertFalse(chat.canCarryOn)
        chat.stop()
    }
}
