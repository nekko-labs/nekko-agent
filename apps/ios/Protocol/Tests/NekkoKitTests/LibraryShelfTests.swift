import Foundation
import XCTest
@testable import NekkoKit

final class LibraryShelfTests: XCTestCase {
    private func entry(_ id: String, _ kind: LibraryKind, at: Double, title: String? = nil, chat: String = "",
                       device: String = "Studio Mac") -> LibraryEntry {
        LibraryEntry(id: id, deviceId: "d", device: device, path: "/f/\(id)", title: title ?? id, kind: kind.rawValue, chat: chat,
                     modifiedAt: at, size: 1, thumbOnly: false, hasThumb: true, fileName: "\(id).txt")
    }

    private func many(_ kind: LibraryKind, _ n: Int) -> [LibraryEntry] {
        (0..<n).map { entry("\(kind.rawValue)-\($0)", kind, at: Double(10_000 - $0)) }
    }

    func testGroupsComeDesignsFirstThenEachKindNewestFirst() {
        let files = [entry("a", .doc, at: 1), entry("b", .image, at: 5), entry("c", .design, at: 2), entry("d", .doc, at: 3)]
        let groups = LibraryShelf.groups(files)
        XCTAssertEqual(groups.map(\.id), ["design", "doc", "image"], "Designs first, empty kinds left out")
        XCTAssertEqual(groups[1].entries.map(\.id), ["d", "a"], "newest first")
    }

    func testSharedCopiesComeFirstInTheirOwnGroup() {
        let copy = entry(SharedCopy.entryPrefix + "x", .doc, at: 1, title: "Plan")
        let groups = LibraryShelf.groups([entry("a", .design, at: 2), copy], sharedWords: "Shared with you")
        XCTAssertEqual(groups.map(\.id), [LibraryShelf.sharedGroup, "design"])
        XCTAssertEqual(groups[0].entries.map(\.id), [copy.id])
        XCTAssertNil(groups[0].kind)
        XCTAssertEqual(LibraryShelf.groups([copy], query: "shared", sharedWords: "Shared with you").count, 1, "the words find copies")
    }

    func testEachGroupStartsWithTwelveAndShowMoreAddsAHundred() {
        let groups = LibraryShelf.groups(many(.design, 148))
        let designs = groups[0]
        XCTAssertEqual(designs.built, 12)
        XCTAssertEqual(designs.shown.count, 12)
        XCTAssertEqual(designs.more, 100)
        let once = LibraryShelf.showMore(designs)
        XCTAssertEqual(once, 112)
        let after = LibraryShelf.groups(many(.design, 148), built: ["design": once])[0]
        XCTAssertEqual(after.more, 36, "the last batch says how many are left")
        let all = LibraryShelf.groups(many(.design, 148), built: ["design": LibraryShelf.showMore(after)])[0]
        XCTAssertEqual(all.built, 148)
        XCTAssertNil(all.more, "no Show more once every card is built")
    }

    func testASmallGroupHasNoShowMore() {
        let g = LibraryShelf.groups(many(.doc, 5))[0]
        XCTAssertEqual(g.built, 5)
        XCTAssertNil(g.more)
        XCTAssertEqual(LibraryShelf.groups(many(.doc, 5), built: ["doc": 3])[0].built, 5, "never fewer than the first batch")
    }

    func testSearchMatchesTitleChatAndComputerAndDropsEmptyGroups() {
        let files = [entry("a", .doc, at: 1, title: "Launch notes", chat: "Release"), entry("b", .design, at: 2, title: "Checkout", device: "Tower PC")]
        XCTAssertEqual(LibraryShelf.groups(files, query: "launch").map(\.id), ["doc"])
        XCTAssertEqual(LibraryShelf.groups(files, query: "release notes").map(\.id), ["doc"], "every word must match")
        XCTAssertEqual(LibraryShelf.groups(files, query: "tower").map(\.id), ["design"])
        XCTAssertTrue(LibraryShelf.groups(files, query: "nothing").isEmpty)
    }

    func testTheExampleJoinsDesignsFirstAndLeavesWithTheTour() {
        let example = LibraryShelf.example(title: "Kyoto weekend")
        let with = LibraryShelf.groups([entry("a", .design, at: 9_999_999_999_999), entry("b", .doc, at: 1)], example: example)
        XCTAssertEqual(with[0].entries.first?.id, LibraryShelf.exampleId, "first in Designs, whatever its date")
        let made = LibraryShelf.groups([entry("b", .doc, at: 1)], example: example)
        XCTAssertEqual(made.map(\.id), ["design", "doc"], "it makes Designs when there is none")
        let without = LibraryShelf.groups([entry("b", .doc, at: 1), example])
        XCTAssertEqual(without.map(\.id), ["doc"], "never listed outside the tour")
    }

    func testWhenACardSaysItChanged() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let now = Date(timeIntervalSince1970: 1_800_000_000) // a Friday, 08:00 UTC
        XCTAssertEqual(LibraryShelf.when(now.addingTimeInterval(-3600), now: now, calendar: cal), .time)
        XCTAssertEqual(LibraryShelf.when(now.addingTimeInterval(-86_400), now: now, calendar: cal), .yesterday)
        XCTAssertEqual(LibraryShelf.when(now.addingTimeInterval(-3 * 86_400), now: now, calendar: cal), .weekday)
        XCTAssertEqual(LibraryShelf.when(now.addingTimeInterval(-10 * 86_400), now: now, calendar: cal), .date)
    }
}

final class LibraryTourTests: XCTestCase {
    func testUntilWritingTogetherIsOnTheTourIsStepsOneToSixAndTen() {
        XCTAssertEqual(LibraryTour.steps(writingTogether: false), [.look, .more, .open, .share, .add, .send, .again])
        XCTAssertEqual(LibraryTour.steps(writingTogether: true).count, 10)
    }

    func testBackAndNext() {
        var p = LibraryTour.Position(steps: LibraryTour.steps(writingTogether: false))
        XCTAssertEqual(p.step, .look)
        XCTAssertFalse(p.canGoBack, "no Back on the first step")
        var walked = [p.step]
        while let n = p.next() { p = n; walked.append(p.step) }
        XCTAssertEqual(walked, LibraryTour.steps(writingTogether: false))
        XCTAssertTrue(p.isLast)
        XCTAssertNil(p.next(), "Next on the last step finishes")
        XCTAssertEqual(p.back().step, .send)
        XCTAssertEqual(LibraryTour.Position(steps: [.look, .again], index: 9).step, .again, "an index past the end is the last step")
    }

    func testTheWelcomeComesOnceAndOnlyOverFiles() {
        XCTAssertTrue(LibraryTour.welcomes(seen: false, listing: true, files: 3, openingLink: false))
        XCTAssertFalse(LibraryTour.welcomes(seen: true, listing: true, files: 3, openingLink: false), "once")
        XCTAssertFalse(LibraryTour.welcomes(seen: false, listing: false, files: 3, openingLink: false), "not on the needs page")
        XCTAssertFalse(LibraryTour.welcomes(seen: false, listing: true, files: 0, openingLink: false), "not over an empty list")
        XCTAssertFalse(LibraryTour.welcomes(seen: false, listing: true, files: 3, openingLink: true), "not over a link opening")
    }
}

final class LibraryThumbSizeTests: XCTestCase {
    func testDecodesOnlyWhatFillsTheCard() {
        // A 1600 x 1200 thumbnail in a 169 x 122 card at 3x: the width needs 507 px, so 507 x 380.
        XCTAssertEqual(LibraryThumbSize.fillLongestSide(imageWidth: 1600, imageHeight: 1200, boxWidth: 169, boxHeight: 122, scale: 3), 507)
        // A tall one fills by its width: 900 x 1800 needs 507 wide, so 1014 tall.
        XCTAssertEqual(LibraryThumbSize.fillLongestSide(imageWidth: 900, imageHeight: 1800, boxWidth: 169, boxHeight: 122, scale: 3), 1014)
        // A wide one fills by its height: 2000 x 500 needs 366 tall, so 1464 wide.
        XCTAssertEqual(LibraryThumbSize.fillLongestSide(imageWidth: 2000, imageHeight: 500, boxWidth: 169, boxHeight: 122, scale: 3), 1464)
    }

    func testNeverLargerThanTheImage() {
        XCTAssertEqual(LibraryThumbSize.fillLongestSide(imageWidth: 112, imageHeight: 112, boxWidth: 169, boxHeight: 122, scale: 3), 112)
        XCTAssertEqual(LibraryThumbSize.fillLongestSide(imageWidth: 0, imageHeight: 112, boxWidth: 169, boxHeight: 122, scale: 3), 0)
    }
}

final class BoundedCacheTests: XCTestCase {
    func testPastTheCapTheLeastRecentlyUsedGo() {
        var cache = BoundedCache<String, Int>(costLimit: 100)
        cache.insert(1, for: "a", cost: 40)
        cache.insert(2, for: "b", cost: 40)
        XCTAssertEqual(cache.value(for: "a"), 1, "a is now the most recently used")
        cache.insert(3, for: "c", cost: 40)
        XCTAssertNil(cache.value(for: "b"), "b went first")
        XCTAssertEqual(cache.value(for: "a"), 1)
        XCTAssertEqual(cache.value(for: "c"), 3)
        XCTAssertEqual(cache.totalCost, 80)
    }

    func testReplacingCountsTheNewCostAndTooLargeIsNotKept() {
        var cache = BoundedCache<String, Int>(costLimit: 100)
        cache.insert(1, for: "a", cost: 60)
        cache.insert(2, for: "a", cost: 30)
        XCTAssertEqual(cache.totalCost, 30)
        XCTAssertEqual(cache.count, 1)
        cache.insert(9, for: "huge", cost: 101)
        XCTAssertFalse(cache.contains("huge"))
        XCTAssertEqual(cache.totalCost, 30)
        cache.insert(9, for: "a", cost: 101)
        XCTAssertFalse(cache.contains("a"), "replacing with something too large drops the old one")
        XCTAssertEqual(cache.totalCost, 0)
        cache.insert(1, for: "x", cost: 10)
        cache.removeAll()
        XCTAssertEqual(cache.count, 0)
        XCTAssertEqual(cache.totalCost, 0)
    }
}
