#if DEBUG
import NekkoKit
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

    func testSendCannotContinueAfterTheComposerChangesDuringCommandWork() async {
        let dictation = Dictation()
        dictation.attach { _ in }
        let visit = dictation.composerVisit
        let finished = await dictation.finish(visit: visit) {
            await Task.yield()
            dictation.detachSink()
            dictation.attach { _ in }
        }
        XCTAssertFalse(finished, "returning to the same chat does not revive the old Send")
    }

    func testASpokenSendAmongTheLastWordsIsTheOneSend() async {
        let dictation = Dictation()
        dictation.attach { _ in }
        var sends = 0
        let sendsAgain = await dictation.finish {
            _ = await dictation.sendSpoken { sends += 1; return true }
        }
        XCTAssertEqual(sends, 1)
        XCTAssertFalse(sendsAgain, "what follows stays in the box")
        let next = await dictation.finish()
        XCTAssertTrue(next, "the next Send is its own")
    }

    func testASpokenSendWaitsForTheSegmentsAfterIt() async {
        let dictation = Dictation()
        var sent = false
        var command: Task<Bool, Never>?
        dictation.attach { _ in command = Task { await dictation.sendSpoken { sent = true; return true } } }
        var segments = 0
        dictation.transcribe = { _ in
            segments += 1
            if segments == 1 { return "send it" }
            for _ in 0..<20 { await Task.yield() }
            XCTAssertFalse(sent, "the last segment is still on its way")
            throw URLError(.timedOut)
        }
        dictation.enqueue([0.1])
        dictation.enqueue([0.2])
        let finished = await dictation.finish { _ = await command?.value }
        XCTAssertFalse(finished)
        XCTAssertFalse(sent, "a partial draft is not sent")
    }

    func testASpokenSendCannotGoOutAfterTheAppLeavesTheScreen() async {
        let dictation = Dictation()
        var sent = false
        var command: Task<Bool, Never>?
        dictation.attach { _ in command = Task { await dictation.sendSpoken { sent = true; return true } } }
        dictation.transcribe = { _ in
            dictation.abort()
            return "send it"
        }
        dictation.enqueue([0.1])
        let finished = await dictation.finish { _ = await command?.value }
        XCTAssertFalse(finished)
        XCTAssertFalse(sent, "nothing is sent behind the lock screen")
    }

    func testASecondSpokenSendIsNotAnotherMessage() async {
        let dictation = Dictation()
        dictation.attach { _ in }
        var sends = 0
        _ = await dictation.finish {
            for _ in 0..<2 { _ = await dictation.sendSpoken { sends += 1; return true } }
        }
        XCTAssertEqual(sends, 1)
    }

    func testASpokenSendRefusesWhenWordsWereLost() async {
        let dictation = Dictation()
        var sent = false
        dictation.attach { _ in }
        dictation.transcribe = { _ in throw URLError(.timedOut) }
        dictation.enqueue([0.1])
        let finished = await dictation.finish {
            _ = await dictation.sendSpoken { sent = true; return true }
        }
        XCTAssertFalse(finished)
        XCTAssertFalse(sent, "a partial draft is not sent")
    }

    func testSendCannotGoOutAfterTheAppLeavesTheScreen() async {
        let dictation = Dictation()
        var draft: [String] = []
        dictation.attach { draft.append($0.text) }
        let visit = dictation.composerVisit
        dictation.transcribe = { _ in
            dictation.abort()
            return "last words"
        }
        dictation.enqueue([0.1])
        let finished = await dictation.finish(visit: visit)
        XCTAssertFalse(finished, "nothing is sent behind the lock screen")
        XCTAssertEqual(draft, ["last words"], "the words stay in the draft")
    }

    func testLeavingNewChatDuringSendParksBufferedAndLateWords() async {
        let dictation = Dictation()
        let drafts = DraftStore(files: nil)
        let key = DraftStore.newChat
        drafts.set(key, Draft(text: "Typed", providerId: "provider", modelId: "model"))
        dictation.attach { _ in XCTFail("the closed composer must not receive words") }
        let visit = dictation.composerVisit
        var segments = 0
        dictation.transcribe = { _ in
            segments += 1
            if segments == 1 {
                dictation.detachSink()
                return "buffered words"
            }
            // No view took over during the grace period, but transcription hasn't finished.
            dictation.endComposerHandover { Composer.park($0, in: key, drafts) }
            XCTAssertEqual(drafts.draft(key).text, "Typed buffered words")
            return "late words"
        }
        dictation.enqueue([0.1])
        dictation.enqueue([0.2])
        let finished = await dictation.finish(visit: visit)
        XCTAssertFalse(finished, "the draft must not start a chat")
        XCTAssertEqual(drafts.draft(key), Draft(text: "Typed buffered words late words", providerId: "provider", modelId: "model"))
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
