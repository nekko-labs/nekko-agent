#if DEBUG
import XCTest
@testable import NekkoNative

/// #6077: listening and Talk belong to the chat, so a rebuilt screen (a rotation) finds them going on.
@MainActor
final class VoiceSessionsTests: XCTestCase {
    func testTheSameChatGetsTheSameSessionsAndAnotherChatItsOwn() {
        let voices = VoiceSessions()
        XCTAssertTrue(voices.dictation(for: VoiceSessions.chat("a")) === voices.dictation(for: VoiceSessions.chat("a")))
        XCTAssertTrue(voices.talk(for: VoiceSessions.chat("a")) === voices.talk(for: VoiceSessions.chat("a")))
        XCTAssertFalse(voices.dictation(for: VoiceSessions.chat("a")) === voices.dictation(for: VoiceSessions.chat("b")))
        XCTAssertFalse(voices.dictation(for: VoiceSessions.newChat()) === voices.dictation(for: VoiceSessions.chat("a")))
    }

    func testAScreenRebuiltWithinTheGraceKeepsTheSession() async {
        let voices = VoiceSessions()
        var stopped = 0
        voices.attach("k", "mic")
        // The old screen goes, the new one appears at once.
        voices.leave("k", "mic") { stopped += 1 }
        voices.attach("k", "mic")
        try? await Task.sleep(for: VoiceSessions.grace + .milliseconds(300))
        XCTAssertEqual(stopped, 0)
    }

    func testTheNewScreenMayAppearBeforeTheOldOneGoes() async {
        let voices = VoiceSessions()
        var stopped = 0
        var detached = 0
        voices.attach("k", "mic")
        voices.attach("k", "mic")
        voices.leave("k", "mic", now: { detached += 1 }) { stopped += 1 }
        try? await Task.sleep(for: VoiceSessions.grace + .milliseconds(300))
        XCTAssertEqual(stopped, 0, "one screen for it is still on screen")
        XCTAssertEqual(detached, 0)
    }

    func testALeftScreenEndsTheSessionAfterTheGraceOnly() async {
        let voices = VoiceSessions()
        var stopped = 0
        var detached = 0
        voices.attach("k", "mic")
        voices.leave("k", "mic", now: { detached += 1 }) { stopped += 1 }
        XCTAssertEqual(detached, 1)
        XCTAssertEqual(stopped, 0, "not at once")
        try? await Task.sleep(for: VoiceSessions.grace + .milliseconds(300))
        XCTAssertEqual(stopped, 1)
    }

    func testALayoutHandOverIsRemembered() async {
        let voices = VoiceSessions()
        XCTAssertFalse(voices.isHandingOver(VoiceSessions.newChat()))
        voices.handOver(VoiceSessions.newChat())
        XCTAssertTrue(voices.isHandingOver(VoiceSessions.newChat()))
        try? await Task.sleep(for: VoiceSessions.grace + .milliseconds(300))
        XCTAssertFalse(voices.isHandingOver(VoiceSessions.newChat()))
    }

    func testWordsHeardWhileTheBoxIsRebuiltGoToTheNewBoxInOrder() async {
        let dictation = Dictation()
        dictation.previewEnabled = true
        var old: [String] = []
        var new: [String] = []
        dictation.sink = { old.append($0.text) }
        dictation.detachSink()
        var next = ["one", "two"].makeIterator()
        dictation.transcribe = { _ in next.next() }
        dictation.enqueue([0.1])
        dictation.enqueue([0.2])
        await dictation.drain()
        XCTAssertTrue(old.isEmpty, "never written into the box that is gone")
        dictation.attach { new.append($0.text) }
        XCTAssertEqual(new, ["one", "two"])
    }

    func testWordsNobodyTookAreParkedInTheDraft() async {
        let dictation = Dictation()
        var parked: [String] = []
        dictation.park = { parked.append($0) }
        dictation.sink = { _ in }
        dictation.detachSink()
        dictation.transcribe = { _ in "left over" }
        dictation.enqueue([0.1])
        await dictation.drain()
        dictation.releaseSink()
        XCTAssertEqual(parked, ["left over"])
        XCTAssertNil(dictation.sink)
    }
}
#endif
