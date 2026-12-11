import XCTest
@testable import NekkoNative

final class AppendFadeTests: XCTestCase {
    let start = Date(timeIntervalSinceReferenceDate: 0)

    func testOverlappingChunksKeepIndependentClocksAndCharacterBoundaries() {
        var fade = AppendFade()
        fade.update(from: "OK", to: "OK👍🏽", at: start)
        fade.update(from: "OK👍🏽", to: "OK👍🏽 now", at: start + 0.08)
        XCTAssertEqual(fade.batches.map(\.range), [2..<3, 3..<7])
        XCTAssertEqual(fade.batches[0].opacity(at: start), 0.12, accuracy: 0.001)
        XCTAssertEqual(fade.batches[0].opacity(at: start + 0.16), 1)
        XCTAssertLessThan(fade.batches[1].opacity(at: start + 0.16), 1)
    }

    func testSettledRangesDropOutAndReplacementsNeverReplay() {
        var fade = AppendFade()
        fade.update(from: "", to: "One", at: start)
        fade.update(from: "One", to: "One two", at: start + 1)
        XCTAssertEqual(fade.batches.map(\.range), [3..<7])
        fade.update(from: "One two", to: "Corrected", at: start + 1.01)
        XCTAssertTrue(fade.batches.isEmpty)
    }
}
