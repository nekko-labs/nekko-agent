#if DEBUG
import XCTest
@testable import NekkoNative

@MainActor
final class LiveDictationTests: XCTestCase {
    func testTalkDoesNotSubmitLastPhraseAfterRecognitionError() async {
        let capture = Dictation()
        capture.conversing = true
        var first = true
        capture.transcribe = { _ in
            if first { first = false; throw NSError(domain: "test", code: 1) }
            return "and privacy"
        }
        var incomplete: [String] = []
        capture.onIncompleteTurn = { incomplete.append($0) }
        capture.sink = { _ in XCTFail("Submitted a fragment") }
        capture.enqueue([0.1])
        capture.enqueue([0.2])
        await capture.drain()
        XCTAssertEqual(incomplete, ["and privacy"])
        XCTAssertTrue(capture.heard.isEmpty)
    }

    func testTalkWaitsThroughThinkingPauseAndKeepsEarlierWords() async {
        let capture = Dictation()
        capture.conversing = true
        var next = ["Compare providers", "and privacy"].makeIterator()
        capture.transcribe = { _ in next.next() }
        var sent: [String] = []
        capture.sink = { sent.append($0.text) }
        capture.listenWithoutMicrophone()
        defer { capture.discard() }
        let block = Int(Dictation.sampleRate / 10)
        func feed(_ value: Float, _ blocks: Int) {
            for _ in 0..<blocks { capture.consume(Array(repeating: value, count: block)) }
        }
        feed(0.2, 6)
        feed(0, 18)
        await capture.drain()
        XCTAssertTrue(sent.isEmpty)
        feed(0.2, 6)
        feed(0, 23)
        await capture.drain()
        XCTAssertTrue(sent.isEmpty)
        feed(0, 5)
        XCTAssertEqual(sent, ["Compare providers and privacy"])
    }

    func testPreviewIsOptInAndRevisionsNeverDeliverWords() {
        let dictation = Dictation()
        XCTAssertFalse(dictation.previewEnabled)
        XCTAssertEqual(dictation.preview, "")
        dictation.previewEnabled = true
        var delivered: [String] = []
        dictation.sink = { delivered.append($0.text) }
        dictation.park = { delivered.append($0) }

        dictation.previewForTesting("Nekko send")
        dictation.previewForTesting("Nekko, don't send")
        XCTAssertEqual(dictation.preview, "Nekko, don't send")
        XCTAssertTrue(dictation.heard.isEmpty)
        XCTAssertTrue(delivered.isEmpty)

        dictation.previewEnabled = false
        XCTAssertEqual(dictation.preview, "")
    }

    func testPendingSegmentsStayInOrderAndOnlyTheirOwnFinalRemovesThem() async {
        let dictation = Dictation()
        dictation.previewEnabled = true
        var finals: [String] = []
        var suffixesAtDelivery: [String] = []
        dictation.sink = { [unowned dictation] in
            finals.append($0.text)
            suffixesAtDelivery.append(dictation.preview)
        }
        var next = ["first final", "second final"].makeIterator()
        dictation.transcribe = { _ in next.next() }

        dictation.previewForTesting("first guess")
        dictation.enqueue([0.1])
        dictation.previewForTesting("second guess")
        dictation.enqueue([0.2])
        dictation.previewForTesting("next")
        dictation.previewForTesting("next revision")
        XCTAssertEqual(dictation.preview, "first guess second guess next revision")
        XCTAssertTrue(finals.isEmpty)

        await dictation.drain()
        XCTAssertEqual(finals, ["first final", "second final"])
        XCTAssertEqual(suffixesAtDelivery, ["second guess next revision", "next revision"])
        XCTAssertEqual(dictation.preview, "next revision")
    }

    func testStoppingKeepsTailPreviewUntilFinalAndDropsPreviewWithoutAudio() async {
        let dictation = Dictation()
        dictation.previewEnabled = true
        dictation.transcribe = { _ in "final words" }
        dictation.listenWithoutMicrophone()
        dictation.consume(Array(repeating: 0.1, count: Int(Dictation.sampleRate * 0.4)))
        dictation.previewForTesting("tail guess")
        dictation.stopListening()
        XCTAssertFalse(dictation.recording)
        XCTAssertEqual(dictation.preview, "tail guess")

        await dictation.drain()
        XCTAssertEqual(dictation.preview, "")
        XCTAssertEqual(dictation.heard.map(\.text), ["final words"])

        dictation.listenWithoutMicrophone()
        dictation.previewForTesting("too short")
        dictation.stopListening()
        XCTAssertEqual(dictation.preview, "")
    }

    func testDiscardAndAbortClearCurrentPreviewAndDiscardRejectsLateFinal() async {
        let dictation = Dictation()
        dictation.previewEnabled = true
        dictation.transcribe = { [unowned dictation] _ in
            dictation.discard()
            XCTAssertEqual(dictation.preview, "")
            return "late final"
        }

        dictation.previewForTesting("pending")
        dictation.enqueue([0.1])
        dictation.previewForTesting("current")
        await dictation.drain()
        XCTAssertTrue(dictation.heard.isEmpty)

        dictation.previewForTesting("current again")
        dictation.abort()
        XCTAssertEqual(dictation.preview, "")
    }

    func testFailedAndEmptyFinalsClearTheirPreviewWithoutDeliveringWords() async {
        let dictation = Dictation()
        dictation.previewEnabled = true
        var calls = 0
        dictation.transcribe = { _ in
            calls += 1
            if calls == 1 { throw CancellationError() }
            return nil
        }
        dictation.previewForTesting("failed guess")
        dictation.enqueue([0.1])
        dictation.previewForTesting("empty guess")
        dictation.enqueue([0.2])

        await dictation.drain()
        XCTAssertEqual(calls, 2)
        XCTAssertEqual(dictation.preview, "")
        XCTAssertTrue(dictation.heard.isEmpty)
    }
}
#endif
