import XCTest
import NekkoProtocol
@testable import NekkoNative

/// Incognito on reads as a warning in a chat's run settings, as on the desktop (#2600).
final class IncognitoWarningTests: XCTestCase {
    func testOnlyIncognitoSwitchedOnWarns() throws {
        XCTAssertEqual(RunOption.all.filter { RunOptionRow.warns($0, .bool(true)) }.map(\.key), ["incognito"])
        let incognito = try XCTUnwrap(RunOption.all.first { $0.key == "incognito" })
        XCTAssertFalse(RunOptionRow.warns(incognito, .bool(false)))
        XCTAssertFalse(RunOptionRow.warns(incognito, nil))
    }
}
