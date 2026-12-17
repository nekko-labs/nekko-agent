import XCTest
@testable import NekkoNative

/// The empty box's mic: a second tap inside 300 ms is a double tap (Talk), later it is a new tap.
final class ComposerMicTests: XCTestCase {
    func testSecondTapWindow() {
        let first = Date(timeIntervalSince1970: 1_000)
        XCTAssertFalse(MicTaps.isSecond(nil, now: first), "no first tap yet")
        XCTAssertTrue(MicTaps.isSecond(first, now: first.addingTimeInterval(0.15)))
        XCTAssertTrue(MicTaps.isSecond(first, now: first.addingTimeInterval(0.299)))
        XCTAssertFalse(MicTaps.isSecond(first, now: first.addingTimeInterval(0.31)))
        XCTAssertFalse(MicTaps.isSecond(first, now: first.addingTimeInterval(2)))
    }
}
