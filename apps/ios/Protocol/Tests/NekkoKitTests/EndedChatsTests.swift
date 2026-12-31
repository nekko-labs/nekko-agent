import NekkoKit
import XCTest

final class EndedChatsTests: XCTestCase {
    func testAChatCountsOnceAsItLastEnded() {
        var ended = EndedChats()
        ended.add("a", failed: false)
        ended.add("a", failed: false)
        ended.add("b", failed: true)
        XCTAssertEqual([ended.finished.count, ended.failed.count, ended.count], [1, 1, 2])
        ended.add("a", failed: true)
        ended.add("b", failed: false)
        XCTAssertEqual(ended.finished, ["b"])
        XCTAssertEqual(ended.failed, ["a"])
    }
}
