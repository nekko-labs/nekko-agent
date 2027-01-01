import XCTest
@testable import NekkoProtocol

final class SpokenCaptionTests: XCTestCase {
    private let reply = "Two things. The sign-in fix is waiting on a test, and the release notes aren’t written yet, so nobody can ship. Start?"

    func testItShowsTheSentenceBeingSaid() {
        XCTAssertEqual(SpokenCaption.at(0, of: reply).next, "Two things. ")
        let now = SpokenCaption.at(23, of: reply)
        XCTAssertEqual(now.said, "The sign-in")
        XCTAssertTrue(now.next.hasPrefix(" fix is waiting"))
        XCTAssertEqual(SpokenCaption.at(reply.utf16.count, of: reply).said, "Start?")
    }

    func testEveryPieceFitsAndNothingIsLost() {
        for text in [reply, "食べない方がいいものはありますか？はい、お酒を控えてください。", String(repeating: "あ", count: 200), "👩‍👩‍👧 family of words"] {
            var seen = "", at = 0
            while at < text.utf16.count {
                let piece = SpokenCaption.at(at, of: text)
                XCTAssertEqual(piece.said, "", "a piece starts where the last one ended")
                XCTAssertLessThanOrEqual(piece.next.count, 76)
                XCTAssertFalse(piece.next.isEmpty)
                seen += piece.next
                at += piece.next.utf16.count
            }
            XCTAssertEqual(seen, text)
        }
        XCTAssertEqual(SpokenCaption.at(3, of: "").next, "")
    }
}
