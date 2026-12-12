#if DEBUG
import XCTest
@testable import NekkoNative

final class MarkdownPreviewTests: XCTestCase {
    func testMixedMarkdownClassification() {
        let parts = MarkdownProse.Part.parse("""
            See **bold**, `https://example.com/code`, <https://github.com/owner/repo/pull/77>, \
            [related **issue**](https://github.com/owner/repo/issues/42), \
            [release notes](https://example.com/releases), [index.html](file:///synthetic/check-out/index.html), \
            ![companion image](https://example.com/image.png) and [local demo](http://localhost:5173/demo).
            """)
        let chips = parts.compactMap { part -> String? in
            guard case .chip(let kind, let label, _) = part.preview else { return nil }
            return "\(kind.rawValue):\(label)"
        }
        XCTAssertEqual(chips, ["pull:repo#77", "issue:related issue", "web:release notes · example.com",
                               "design:Check out", "image:companion image · example.com", "web:local demo"])
        XCTAssertTrue(parts.contains { $0.text == "bold" && $0.intent?.contains(.stronglyEmphasized) == true })
        XCTAssertTrue(parts.contains { $0.text == "https://example.com/code" && $0.preview == nil })
    }

    func testOnlyExactGitHubPathsGetRepositoryChips() throws {
        for raw in ["https://github.com.example.com/org/repo/pull/8", "https://github.com:443/org/repo/pull/8",
                    "https://me@github.com/org/repo/pull/8", "https://github.com/org/repo/pull/8/changes"] {
            let url = try XCTUnwrap(URL(string: raw))
            XCTAssertEqual(MarkdownPreview.classify(label: "See", link: url, image: nil),
                           .chip(.web, label: "See · \(try XCTUnwrap(url.host))", url: url))
        }
        for raw in ["javascript:alert(1)", "http://localhost/no-port", "file://host/foo.html", "relative.png"] {
            XCTAssertNil(MarkdownPreview.classify(label: "Unsafe", link: try XCTUnwrap(URL(string: raw)), image: nil))
        }
    }

    @MainActor func testEmbeddedRasterIsBoundedAndInert() throws {
        let pixel = PreviewEvidenceFixture.pixel
        func raster(_ mime: String, _ bytes: String) -> MarkdownPreview.Raster? {
            URL(string: "data:\(mime);base64,\(bytes)").flatMap(MarkdownPreview.Raster.init(url:))
        }
        let good = try XCTUnwrap(raster("image/png", pixel)?.decode())
        XCTAssertEqual(good.width, 48)
        XCTAssertEqual(good.height, 30)
        XCTAssertNil(raster("image/jpeg", pixel)?.decode(), "verify actual MIME")
        XCTAssertNil(raster("image/png", "!invalid!")?.decode(), "invalid base64")
        XCTAssertNil(raster("image/svg+xml", pixel), "no executable images")
        XCTAssertNil(raster("image/png", String(repeating: "A", count: 352 * 1024 + 1)), "cap base64")
        XCTAssertNil(raster("image/png", String(repeating: "A", count: 352 * 1024))?.decode(), "cap decoded bytes")
        let parts = MarkdownProse.Part.parse("![sample](data:image/png;base64,\(pixel))")
        XCTAssertEqual(parts.first?.text, "sample")
        XCTAssertEqual(parts.first?.preview, raster("image/png", pixel).map(MarkdownPreview.raster))
    }
}
#endif
