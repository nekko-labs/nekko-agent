import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// The merge by line, held to what the desktop's makes of the same edits (`scripts/text-merge-vectors.mjs`).
final class TextMergeTests: XCTestCase {
    func testItAnswersWhatTheDesktopAnswers() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../scripts/fixtures/text-merge-vectors.json")
        let v = try JSONValue.parse(Data(contentsOf: file))
        let merges = v["merge"]?.array ?? []
        XCTAssertEqual(merges.count, 200)
        for m in merges {
            XCTAssertEqual(TextMerge.merge(base: m.str("base")!, mine: m.str("mine")!, theirs: m.str("theirs")!),
                           TextMerge.Merged(text: m.str("text")!, conflict: m["conflict"]?.bool == true))
        }
        for f in v["follow"]?.array ?? [] {
            XCTAssertEqual(TextMerge.follow(f.str("before")!, f.str("after")!, at: Int(f.long("at")!)), Int(f.long("to")!))
        }
        for e in v["endings"]?.array ?? [] {
            XCTAssertTrue(TextMerge.same(TextMerge.endingsLike(e.str("text")!, e.str("like")!), e.str("out")!))
        }
    }

    func testTwoSpellingsOfOneLetterAreAnEdit() {
        let merged = TextMerge.merge(base: "caf\u{e9}\nb", mine: "cafe\u{301}\nb", theirs: "caf\u{e9}\nB")
        XCTAssertTrue(TextMerge.same(merged.text, "cafe\u{301}\nB"))
        XCTAssertFalse(merged.conflict)
    }

    func testItStaysQuickOnTwoUnrelatedLargeFiles() {
        func big(_ t: String) -> String { (0..<20_000).map { "\(t)\($0)" }.joined(separator: "\n") }
        let started = ContinuousClock.now
        XCTAssertTrue(TextMerge.merge(base: big("a"), mine: big("b"), theirs: big("c")).conflict)
        XCTAssertLessThan(started.duration(to: .now), .seconds(20))
    }
}
