import XCTest
@testable import NekkoProtocol

final class StreamingTextTests: XCTestCase {
    func testStreamsWholeWordsOnly() {
        XCTAssertEqual(StreamingText.wholeWords(""), "")
        XCTAssertEqual(StreamingText.wholeWords("Hel"), "")
        XCTAssertEqual(StreamingText.wholeWords("Hello wor"), "Hello ")
        XCTAssertEqual(StreamingText.wholeWords("Hello world "), "Hello world ")
        XCTAssertEqual(StreamingText.wholeWords("Line one\nLin"), "Line one\n")
        XCTAssertEqual(StreamingText.wholeWords("- a\n- b"), "- a\n- ")
    }
}
