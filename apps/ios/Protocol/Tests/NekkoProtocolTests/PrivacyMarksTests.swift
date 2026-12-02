import Foundation
import XCTest
@testable import NekkoProtocol

/// Where Privacy Shield's marks sit in a draft, as the desktop's `privacyMarkRanges` (#2600).
final class PrivacyMarksTests: XCTestCase {
    let email = PrivacyMark(value: "jane@acme.com", token: "[PII_EMAIL_1]", kind: "email")
    let user = PrivacyMark(value: "jane", token: "[PII_USER_1]", kind: "username")

    func testMarksShowOnlyForACloudModelWithTheShieldOn() {
        let finding: JSONValue = ["kind": "email", "value": "jane@acme.com", "token": "[PII_EMAIL_1]"]
        XCTAssertEqual(PrivacyPreview.from(["enabled": true, "reach": "cloud", "findings": [finding]])?.marks, [email])
        XCTAssertEqual(PrivacyPreview.from(["enabled": false, "reach": "cloud", "findings": [finding]])?.marks, [])
        XCTAssertEqual(PrivacyPreview.from(["enabled": true, "reach": "local", "findings": [finding]])?.marks, [])
        XCTAssertEqual(PrivacyPreview.from(["enabled": true, "reach": "cloud", "findings": [["value": "", "token": "x"]]])?.marks, [])
        XCTAssertNil(PrivacyPreview.from(nil))
    }

    func testALongerValueWinsOverOneInsideItAndEveryPlaceIsFound() {
        let text = "jane@acme.com and jane@acme.com, signed jane 😀 jane@acme.com"
        let found = PrivacyPreview.ranges(in: text, marks: [user, email])
        let ns = text as NSString
        XCTAssertEqual(found.map { ns.substring(with: $0.range) }, ["jane@acme.com", "jane@acme.com", "jane", "jane@acme.com"])
        XCTAssertEqual(found.map(\.mark.kind), ["email", "email", "username", "email"])
        XCTAssertEqual(found.last?.range.location, ns.range(of: "jane@acme.com", options: .backwards).location, "UTF-16 offsets, past an emoji")
        XCTAssertTrue(PrivacyPreview.ranges(in: "", marks: [email]).isEmpty)
        XCTAssertTrue(PrivacyPreview.ranges(in: text, marks: []).isEmpty)
    }
}
