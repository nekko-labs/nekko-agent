@testable import NekkoKit
import XCTest

final class LibraryPictureTests: XCTestCase {
    private func source(_ kind: LibraryKind, _ name: String, thumbOnly: Bool = false) -> LibraryPictureSource? {
        LibraryPictureSource.choose(LibraryEntry(id: "a", deviceId: "d", device: "Studio", path: "/f/\(name)", title: "", kind: kind.rawValue,
                                                 chat: "", modifiedAt: 1, size: 1, thumbOnly: thumbOnly, hasThumb: false, fileName: name))
    }

    func testEveryKindOfFileOnThePhoneHasAWayToBeDrawn() {
        XCTAssertEqual(source(.design, "checkout-design.html"), .page(svg: false))
        XCTAssertEqual(source(.web, "index.HTM"), .page(svg: false))
        XCTAssertEqual(source(.diagram, "map.svg"), .page(svg: true))
        XCTAssertEqual(source(.image, "logo.svg"), .page(svg: true))
        XCTAssertEqual(source(.image, "photo.png"), .image)
        XCTAssertEqual(source(.doc, "notes.md"), .text(markdown: true))
        XCTAssertEqual(source(.doc, "notes.txt"), .text(markdown: false))
        XCTAssertEqual(source(.data, "numbers.csv"), .text(markdown: false))
        XCTAssertEqual(source(.diagram, "flow.mmd"), .diagram)
        XCTAssertEqual(source(.office, "deck.pptx"), .system)
        XCTAssertEqual(source(.doc, "paper.pdf"), .system)
    }

    func testAFileThatOnlySentItsPictureHasNothingToDrawFrom() {
        XCTAssertNil(source(.design, "huge.html", thumbOnly: true))
        XCTAssertNil(source(.image, "huge.svg", thumbOnly: true))
    }

    func testADocumentReadsAsItsHeadingsAndWords() {
        let text = "---\ntitle: x\n---\n\n# Launch **notes**\r\n\r\n\nShip on [Tuesday](https://x.y).\n## Next\n- one `thing`\n> said\n\n| a | b |\n|---|---|\n```js\nlet a_b = 1\n```\n\n"
        XCTAssertEqual(LibraryPictureText.lines(text, markdown: true), [
            .init("Launch notes", .title), .init("", .gap), .init("Ship on Tuesday.", .body), .init("Next", .heading),
            .init("• one thing", .body), .init("said", .body), .init("", .gap), .init("a  b", .body), .init("let a_b = 1", .code),
        ])
    }

    func testNamesKeepTheirUnderscores() {
        XCTAssertEqual(LibraryPictureText.plain("run _made_files.rs_ in snake_case"), "run made_files.rs in snake_case")
    }

    func testDataAndPlainTextKeepTheirLines() {
        XCTAssertEqual(LibraryPictureText.lines("# month,total\n  jan,10\n", markdown: false), [.init("# month,total", .code), .init("  jan,10", .code)])
        XCTAssertEqual(LibraryPictureText.lines(" \n\n", markdown: true), [])
        XCTAssertEqual(LibraryPictureText.lines(String(repeating: "x\n", count: 500), markdown: false).count, LibraryPictureText.maxLines)
    }
}
