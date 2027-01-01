import XCTest
@testable import NekkoNative

final class HolidayTests: XCTestCase {
    private func on(_ y: Int, _ m: Int, _ d: Int, _ region: String = "FR") -> Holiday? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        return Holiday.on(calendar.date(from: DateComponents(year: y, month: m, day: d, hour: 12))!, region: region, timeZone: calendar.timeZone)
    }

    func testEachHolidayOnItsDay() {
        XCTAssertEqual(on(2027, 1, 1), .newYear)
        XCTAssertEqual(on(2027, 2, 6), .lunarNewYear)
        XCTAssertEqual(on(2027, 2, 14), .valentines)
        XCTAssertEqual(on(2029, 2, 14), .eid)
        XCTAssertEqual(on(2027, 3, 28), .easter)
        XCTAssertEqual(on(2027, 8, 8), .catDay)
        XCTAssertEqual(on(2027, 10, 29), .diwali)
        XCTAssertEqual(on(2027, 10, 31), .halloween)
        XCTAssertEqual(on(2027, 12, 25), .christmas)
        XCTAssertEqual(on(2027, 12, 26), .hanukkah)
        XCTAssertEqual(on(2027, 12, 31), .newYearsEve)
        XCTAssertNil(on(2027, 6, 15))
    }

    func testRegionalDaysStayInTheirRegion() {
        XCTAssertEqual(on(2027, 1, 3, "JP"), .newYear)
        XCTAssertNil(on(2027, 1, 3))
        XCTAssertEqual(on(2027, 2, 22, "JP"), .catDay)
        XCTAssertNil(on(2027, 2, 22))
        XCTAssertEqual(on(2027, 11, 25, "US"), .thanksgiving)
        XCTAssertEqual(on(2027, 10, 11, "CA"), .thanksgiving)
        XCTAssertNil(on(2027, 11, 25))
    }
}

final class NotesOverComposerTests: XCTestCase {
    func testNotesGetOnlyTheRoomAboveNekko() {
        XCTAssertEqual(NotesOverComposer.notesHeight(room: 500, composer: 160), 276)
        XCTAssertEqual(NotesOverComposer.notesHeight(room: 380, composer: 320), 0, "A tall draft leaves the notes nothing")
    }
}
