#if DEBUG
import XCTest
import NekkoProtocol
@testable import NekkoNative

final class ChatPictureTests: XCTestCase {
    func testEvidenceTrust() throws {
        let url = "https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-13/pr-6112-after.png"
        XCTAssertTrue(ChatPicture.trusted(try XCTUnwrap(URL(string: url))))
        for raw in [url + "?tracking=1", url + ".html", url.replacingOccurrences(of: "github.com", with: "github.com.example"), url.replacingOccurrences(of: "nekko-labs", with: "other")] {
            XCTAssertFalse(ChatPicture.trusted(try XCTUnwrap(URL(string: raw))))
        }
    }

    func testComparisonAndPlainLink() {
        let groups = ChatPicture.groups([.paragraph("**Before**\n![a](https://example.org/a.png)"), .paragraph("![After](https://example.org/b.png)"), .paragraph("[Link](https://example.org/c.png)")])
        XCTAssertEqual(groups[0]?.map { $0.caption }, ["Before", "After"])
        XCTAssertNil(groups[2])
    }
}
#endif
