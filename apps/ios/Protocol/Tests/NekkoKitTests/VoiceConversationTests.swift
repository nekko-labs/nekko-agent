import XCTest
@testable import NekkoKit

@MainActor
final class VoiceConversationTests: XCTestCase {
    /// A microphone and a voice that only do what the test says.
    @MainActor private final class Room {
        let voice = VoiceConversation()
        var events: [String] = []
        var sent: [String] = []
        var spoken: [String] = []
        var replies: [String?] = []
        private var speech: CheckedContinuation<Void, Never>?
        private var working: CheckedContinuation<Void, Never>?
        var holdsReply = false
        var takesMore = false

        func start() {
            voice.start(.init(open: { self.events.append("open") }, close: { self.events.append("close") },
                              speak: { words in
                                  self.spoken.append(words)
                                  await withCheckedContinuation { self.speech = $0 }
                              }, hush: { self.doneSpeaking() }),
                        respond: { words in
                            self.sent.append(words)
                            if self.holdsReply { await withCheckedContinuation { self.working = $0 } }
                            return self.replies.isEmpty ? "" : self.replies.removeFirst()
                        }, more: { words in
                            if self.takesMore { self.sent.append("+" + words) }
                            return self.takesMore
                        })
        }
        func doneSpeaking() { speech?.resume(); speech = nil }
        func doneWorking() { working?.resume(); working = nil }
        var isWorking: Bool { working != nil }
        var isSpeaking: Bool { speech != nil }
    }

    func testOpeningDoesNotStartAudio() {
        let voice = VoiceConversation()
        XCTAssertEqual(voice.phase, .ready)
        XCTAssertFalse(voice.active)
        XCTAssertEqual(voice.heard, "")
    }

    func testTheMicrophoneStaysOpenThroughEveryTurn() async throws {
        let room = Room()
        room.replies = ["**Hello back**", "Bye"]
        room.start()
        room.voice.heard("Hello")
        try await waitUntil { room.isSpeaking }
        XCTAssertEqual(room.voice.phase, .speaking)
        XCTAssertEqual(room.spoken, ["Hello back"])
        room.doneSpeaking()
        try await waitUntil { room.voice.phase == .listening }
        room.voice.heard("Goodbye")
        try await waitUntil { room.spoken == ["Hello back", "Bye"] }
        XCTAssertEqual(room.events, ["open"], "opened once, never closed between turns")
        room.voice.stop()
        XCTAssertEqual(room.events, ["open", "close"])
        XCTAssertFalse(room.isSpeaking)
    }

    func testTalkingOverAReplyStopsItAtTheFirstWords() async throws {
        let room = Room()
        room.replies = ["Two things. The sign-in fix is waiting on a test.", "Test first, then."]
        room.start()
        room.voice.heard("What is left?")
        try await waitUntil { room.isSpeaking }
        room.voice.speaking(upTo: 11)
        // A cough: sound, no words.
        room.voice.talking(true)
        room.voice.hearing("")
        room.voice.talking(false)
        XCTAssertTrue(room.isSpeaking, "a noise never stops it")
        room.voice.talking(true)
        room.voice.hearing("Actually")
        XCTAssertFalse(room.isSpeaking)
        XCTAssertEqual(room.voice.phase, .listening)
        XCTAssertEqual(room.voice.said, 11)
        room.voice.heard("Actually, do the test first.")
        room.voice.talking(false)
        try await waitUntil { room.spoken.count == 2 }
        XCTAssertEqual(room.sent, ["What is left?", "Actually, do the test first."])
        room.voice.stop()
    }

    func testTheSpeakersOwnWordsAreNotAnInterruption() async throws {
        let room = Room()
        room.replies = ["Two things. The sign-in fix is waiting on a test."]
        room.start()
        room.voice.heard("What is left?")
        try await waitUntil { room.isSpeaking }
        room.voice.speaking(upTo: 27)
        room.voice.talking(true)
        room.voice.hearing("the sign in")
        room.voice.heard("The sign-in fix")
        XCTAssertTrue(room.isSpeaking)
        // Words it has not said yet are the person's.
        room.voice.hearing("a test")
        XCTAssertFalse(room.isSpeaking)
        XCTAssertEqual(room.sent, ["What is left?"])
        room.voice.stop()
    }

    func testRepeatingAReplyInYourOwnTurnIsSent() async throws {
        let room = Room()
        room.replies = ["Say it again."]
        room.start()
        room.voice.heard("Hi")
        try await waitUntil { room.isSpeaking }
        room.voice.speaking(upTo: 13)
        room.doneSpeaking()
        try await waitUntil { room.voice.phase == .listening }
        room.voice.talking(true)
        room.voice.heard("Say it again.")
        try await waitUntil { room.sent.count == 2 }
        room.voice.stop()
    }

    func testWordsWithoutLivePreviewStillStopAReply() async throws {
        let room = Room()
        room.replies = ["A long answer.", ""]
        room.start()
        room.voice.heard("Hi")
        try await waitUntil { room.isSpeaking }
        room.voice.heard("Stop, something else.")
        XCTAssertFalse(room.isSpeaking)
        try await waitUntil { room.sent == ["Hi", "Stop, something else."] }
        room.voice.stop()
    }

    func testWordsSaidWhileItWorksJoinTheChatOrWaitForTheReply() async throws {
        let queueing = Room()
        queueing.holdsReply = true
        queueing.takesMore = true
        queueing.replies = ["Done."]
        queueing.start()
        queueing.voice.heard("Write the notes.")
        try await waitUntil { queueing.isWorking }
        queueing.voice.heard("Keep them short.")
        try await waitUntil { queueing.sent == ["Write the notes.", "+Keep them short."] }
        queueing.doneWorking()
        try await waitUntil { queueing.spoken == ["Done."] }
        queueing.voice.stop()

        let waiting = Room()
        waiting.holdsReply = true
        waiting.replies = ["Done.", "Shorter."]
        waiting.start()
        waiting.voice.heard("Write the notes.")
        try await waitUntil { waiting.isWorking }
        waiting.voice.heard("Keep them short.")
        try await Task.sleep(for: .milliseconds(20))
        waiting.holdsReply = false
        waiting.doneWorking()
        try await waitUntil { waiting.spoken == ["Shorter."] }
        XCTAssertEqual(waiting.sent, ["Write the notes.", "Keep them short."])
        waiting.voice.stop()
    }

    func testAReplyNeverStartsOverSomeoneTalking() async throws {
        let room = Room()
        room.holdsReply = true
        room.replies = ["Done."]
        room.start()
        room.voice.heard("Go")
        try await waitUntil { room.isWorking }
        room.voice.talking(true)
        room.doneWorking()
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertEqual(room.spoken, [])
        room.voice.talking(false)
        try await waitUntil { room.spoken == ["Done."] }
        room.voice.stop()
    }

    func testPauseClosesTheMicrophoneAndGoesOnFromTheSameWord() async throws {
        let room = Room()
        room.replies = ["One two three four"]
        room.start()
        room.voice.heard("Count")
        try await waitUntil { room.isSpeaking }
        room.voice.speaking(upTo: 13)
        room.voice.pause()
        XCTAssertTrue(room.voice.paused)
        XCTAssertFalse(room.isSpeaking)
        XCTAssertEqual(room.events, ["open", "close"])
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertEqual(room.spoken.count, 1, "nothing is read while paused")
        await room.voice.resume()
        try await waitUntil { room.isSpeaking }
        XCTAssertEqual(room.spoken.last, "three four")
        room.voice.speaking(upTo: 5)
        XCTAssertEqual(room.voice.said, 13)
        XCTAssertEqual(room.events, ["open", "close", "open"])
        room.voice.stop()
    }

    func testStoppingDuringReplyNeverPlaysLateReply() async throws {
        let room = Room()
        room.holdsReply = true
        room.replies = ["Late reply"]
        room.start()
        room.voice.heard("Hello")
        try await waitUntil { room.isWorking }
        room.voice.stop()
        room.doneWorking()
        room.voice.heard("Late private speech")
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertEqual(room.voice.reply, "")
        XCTAssertEqual(room.spoken, [])
        XCTAssertEqual(room.sent, ["Hello"])
        XCTAssertFalse(room.voice.active)
        XCTAssertEqual(room.voice.phase, .stopped)
    }

    func testAMicrophoneThatFailsStopsWithoutSending() async throws {
        let voice = VoiceConversation()
        var closed = false
        voice.start(.init(open: { throw NSError(domain: "On-device speech unavailable", code: 1) }, close: { closed = true },
                          speak: { _ in XCTFail("Must not speak") }, hush: {}),
                    respond: { _ in XCTFail("Must not send"); return "" })
        try await waitUntil { !voice.active }
        XCTAssertNotNil(voice.error)
        XCTAssertTrue(closed)
    }

    func testATurnWithNothingToSayListensAgain() async throws {
        let room = Room()
        room.replies = [nil]
        room.start()
        room.voice.heard("  ")
        room.voice.heard("Translate to Japanese")
        try await waitUntil { room.sent.count == 1 && room.voice.phase == .listening }
        XCTAssertEqual(room.spoken, [])
        XCTAssertEqual(room.voice.heard, "")
        XCTAssertTrue(room.voice.active)
        room.voice.stop()
    }

    func testRestartIgnoresTheOldSessionCompletion() async throws {
        let room = Room()
        room.holdsReply = true
        room.replies = ["Old answer"]
        room.start()
        room.voice.heard("Old")
        try await waitUntil { room.isWorking }
        room.voice.stop()
        let finishOld = room.doneWorking
        room.start()
        finishOld()
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertTrue(room.voice.active)
        XCTAssertEqual(room.voice.phase, .listening)
        XCTAssertEqual(room.spoken, [])
        room.voice.stop()
    }

    private func waitUntil(_ condition: () -> Bool, line: UInt = #line) async throws {
        let deadline = Date().addingTimeInterval(2)
        while !condition(), Date() < deadline { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertTrue(condition(), "Not reached before its deadline", line: line)
    }
}
