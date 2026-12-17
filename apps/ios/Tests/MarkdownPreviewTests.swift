#if DEBUG
import UIKit
import XCTest
import NekkoProtocol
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

    /// A code span that is one page, picture or PDF path is the file's chip, and a relative link is one too, once the
    /// chat's folder is known (#5181). Other code stays code.
    func testNamedFilesAndRelativeLinksAreChipsWithTheChatsFolder() throws {
        let text = "Built `reports/x-design.html` and `shot.png`; see [the page](out/page.html), `src/App.tsx`, `npm run b.html` and `/Users/a/doc.pdf`."
        func chips(_ base: String?) -> [String] {
            MarkdownProse.Part.parse(text, base: base).compactMap { part in
                guard case .chip(let kind, let label, let url) = part.preview else { return nil }
                return "\(kind.rawValue):\(label):\(url.absoluteString)"
            }
        }
        XCTAssertEqual(chips("/Users/a/proj"), [
            "design:x-design.html:file:///Users/a/proj/reports/x-design.html", "image:shot.png:file:///Users/a/proj/shot.png",
            "design:the page:out/page.html", "file:doc.pdf:file:///Users/a/doc.pdf",
        ])
        // With no folder only the absolute path is a file; the relative ones stay text.
        XCTAssertEqual(chips(nil), ["file:doc.pdf:file:///Users/a/doc.pdf"])
        let parts = MarkdownProse.Part.parse("`reports/x-design.html`", base: nil)
        XCTAssertNil(parts.first?.preview)
        XCTAssertTrue(parts.first?.intent?.contains(.code) == true)
    }

    @MainActor func testPresenceIsAskedOncePerFileAndAMissingFileAgainAfterAMinute() {
        let presence = ArtifactPresence()
        let key = ArtifactPresence.key("s", "/A/b.html")
        XCTAssertEqual(key, ArtifactPresence.key("s", "/a/B.HTML"))
        let t0 = Date(timeIntervalSince1970: 1_000)
        XCTAssertTrue(presence.begin(key, now: t0))
        XCTAssertFalse(presence.begin(key, now: t0), "already asking")
        presence.finish(key, .unknown, now: t0)
        XCTAssertFalse(presence.isPresent(key))
        XCTAssertTrue(presence.begin(key, now: t0), "no answer: ask again")
        presence.finish(key, .missing, now: t0)
        XCTAssertFalse(presence.begin(key, now: t0 + 30), "a no stands for a minute")
        XCTAssertTrue(presence.begin(key, now: t0 + 61))
        presence.finish(key, .present, now: t0 + 61)
        XCTAssertTrue(presence.isPresent(key))
        XCTAssertFalse(presence.begin(key, now: t0 + 500), "a yes stands")
    }

    @MainActor func testCardPlanSlicesTheCardsBySection() {
        let one = [MarkdownBlock.paragraph("Intro `a/one.html`"), .paragraph("Plain")]
        let two = [MarkdownBlock.list(MarkdownList(ordered: false, items: [MarkdownListItem("[two](a/two.png) and `a/one.html`")]))]
        let plan = ReplyCardPlan.of(key: "plan-test", sections: [one, [], two], base: "/p")
        XCTAssertEqual(plan.count, 3)
        XCTAssertEqual(plan[0].map { $0.map(\.detail) }, [["one.html"], []])
        XCTAssertEqual(plan[1].count, 0)
        XCTAssertEqual(plan[2].map { $0.map(\.detail) }, [["two.png"]], "one.html already has its card")
    }

    @MainActor func testAnUnpaintedThumbnailIsNotKept() {
        func picture(_ color: UIColor) -> UIImage { UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).image { c in color.setFill(); c.fill(CGRect(x: 0, y: 0, width: 40, height: 40)) } }
        XCTAssertTrue(ThumbnailCache.nearlyBlack(picture(.black)))
        XCTAssertFalse(ThumbnailCache.nearlyBlack(picture(.white)))
        XCTAssertFalse(ThumbnailCache.nearlyBlack(picture(UIColor(red: 0.08, green: 0.42, blue: 0.35, alpha: 1))))
    }
}
#endif
