import XCTest
@testable import NekkoNative

final class PromptBubbleWidthTests: XCTestCase {
    func testDefaultCapIsRelativeToViewportIncludingGutters() {
        for viewport: CGFloat in [360, 390, 430] {
            let column = viewport - 2 * PromptBubbleWidth.transcriptGutter
            let cap = PromptBubbleWidth.cap(column: column, readable: PromptBubbleWidth.readableWidth)
            XCTAssertEqual(cap / viewport, 0.64, accuracy: 0.001)
        }
    }

    func testNarrowPaneCanUseMoreOfItsColumn() {
        XCTAssertEqual(PromptBubbleWidth.cap(column: 192, readable: PromptBubbleWidth.readableWidth), 176)
        XCTAssertEqual(PromptBubbleWidth.cap(column: 148, readable: PromptBubbleWidth.readableWidth), 148)
    }

    func testLargerTypeGetsMoreRoomWithoutOverflowingTheColumn() {
        XCTAssertEqual(PromptBubbleWidth.cap(column: 358, readable: 310), 310)
        XCTAssertEqual(PromptBubbleWidth.cap(column: 358, readable: 400), 358)
    }
}
