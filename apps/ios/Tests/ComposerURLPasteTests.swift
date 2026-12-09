import UIKit
import XCTest
@testable import NekkoNative

@MainActor
final class ComposerURLPasteTests: XCTestCase {
    private let link = URL(string: "https://example.com/a%20b?q=1&x=2#section")!

    func testURLOnlyReplacesSelectionInEachPasteMode() {
        let view = MarkdownTextView()
        let pb = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: pb.name) }
        view.pasteboard = pb
        pb.url = link
        for paste in [{ view.paste(nil) }, { view.pasteAsPlainText() }, { view.pasteAsMarkdown() }] {
            view.text = "See old now"
            view.selectedRange = NSRange(location: 4, length: 3)
            paste()
            XCTAssertEqual(view.text, "See \(link.absoluteString) now")
        }
    }

    func testURLWithPreviewPastesTextButImageAloneAttaches() throws {
        let view = MarkdownTextView()
        let pb = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: pb.name) }
        view.pasteboard = pb
        let image = UIGraphicsImageRenderer(size: CGSize(width: 1, height: 1)).image { _ in }
        let png = try XCTUnwrap(image.pngData())
        var attachments = 0
        view.onPasteImages = { attachments += 1 }
        pb.items = [["public.url": link as NSURL, "public.png": png]]
        view.paste(nil)
        XCTAssertEqual(view.text, link.absoluteString)
        XCTAssertEqual(attachments, 0)

        pb.items = [["public.png": png]]
        view.paste(nil)
        XCTAssertEqual(view.text, link.absoluteString)
        XCTAssertEqual(attachments, 1)
    }
}
