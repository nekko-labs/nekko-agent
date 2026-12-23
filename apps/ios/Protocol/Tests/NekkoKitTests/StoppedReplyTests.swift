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

    private static let stopped: JSONValue = [
        "id": "s", "title": "T", "providerId": "p", "modelId": "m", "queue": [],
        "messages": [["id": "u0", "role": "user", "content": "Hi"], ["id": "a0", "role": "assistant", "content": "Hello"],
                     ["id": "u1", "role": "user", "content": "Go", "images": ["data:image/jpeg;base64,small", ""]],
                     ["id": "a1", "role": "assistant", "content": "Half", "interrupted": true]],
        "turnFailure": ["message": "Stopped", "afterMessageId": "a1"],
    ]

    func testAChangedOptionMakesItContinueWithChanges() async throws {
        let (chat, c) = try await open(Self.stopped)
        XCTAssertFalse(chat.optionsChanged)
        guard case .object(var o) = Self.stopped else { return XCTFail() }
        o["modelId"] = "m2"
        let changed = JSONValue.object(o)
        c.replies[Channels.sessionGet] = { _ in changed }
        await chat.reload()
        XCTAssertTrue(chat.optionsChanged)
        c.replies[Channels.sessionGet] = { _ in Self.stopped }
        await chat.reload()
        XCTAssertFalse(chat.optionsChanged, "changed back")
        chat.stop()
    }

    func testEditCutsTheChatThenSendsTheNewWordsWithItsPhotos() async throws {
        let (chat, c) = try await open(Self.stopped)
        c.replies[Channels.sessionPhoto] = { args in args.last == .int(0) ? "data:image/jpeg;base64,full" : .null }
        c.replies[Channels.sessionTruncate] = { _ in .null }
        c.replies[Channels.chatSend] = { _ in .null }
        let prompt = try XCTUnwrap(chat.session?.promptToEdit)
        try await chat.editPrompt(prompt, text: "Go slower")
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(c.callsTo(Channels.sessionTruncate), [["s", "u1"]])
        let sent = try XCTUnwrap(c.callsTo(Channels.chatSend).first?.first)
        XCTAssertEqual(sent.str("text"), "Go slower")
        XCTAssertEqual(sent["images"], ["data:image/jpeg;base64,full"])
        XCTAssertNil(sent["resume"])
        XCTAssertNil(chat.unsent)
        chat.stop()
    }

    func testARefusedCutSendsNothing() async throws {
        let (chat, c) = try await open(Self.stopped)
        c.replies[Channels.sessionTruncate] = { _ in throw RelayError("Not allowed from a paired phone (channel-denied): session:truncate", fromComputer: true) }
        let prompt = try XCTUnwrap(chat.session?.promptToEdit)
        do { try await chat.editPrompt(prompt, text: "Go slower"); XCTFail("refused") } catch {}
        XCTAssertTrue(c.callsTo(Channels.chatSend).isEmpty)
        XCTAssertNil(chat.unsent, "the words are still in the editor")
        chat.stop()
    }

    func testWordsRefusedAfterTheCutComeBack() async throws {
        let (chat, c) = try await open(Self.stopped)
        c.replies[Channels.sessionTruncate] = { _ in .null }
        c.replies[Channels.chatSend] = { _ in throw RelayError("No such model", fromComputer: true) }
        let prompt = try XCTUnwrap(chat.session?.promptToEdit)
        try await chat.editPrompt(prompt, text: "Go slower")
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(chat.unsent?.text, "Go slower")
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
