import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Privacy Shield's marks in the phone's draft (decision 0141, #2600) against a fake computer.
extension BeyondTests {
    private func preview(shields: Bool, findings: [JSONValue] = []) -> JSONValue {
        ["enabled": .bool(shields), "reach": "cloud", "findings": .array(findings)]
    }

    func testADraftLeavesThePhoneOnlyWhenTheShieldCoversTheChat() async throws {
        let (s, c) = try await makeStore()
        c.replies[PrivacyChannels.preview] = { [unowned self] _ in preview(shields: false) }
        let chat = ChatModel(sessionId: "s1", store: s)
        await chat.previewPrivacy("mail jane@acme.com")
        await chat.previewPrivacy("mail jane@acme.com again")
        XCTAssertEqual(c.callsTo(PrivacyChannels.preview), [["s1", ""]], "asked once, with no draft, and nothing sent")
        XCTAssertEqual(chat.privacyMarks, [])
    }

    func testTheShieldMarksTheDraftsValues() async throws {
        let (s, c) = try await makeStore()
        let email: JSONValue = ["kind": "email", "value": "jane@acme.com", "token": "[PII_EMAIL_1]"]
        c.replies[PrivacyChannels.preview] = { [unowned self] args in
            preview(shields: true, findings: args.last == "" ? [] : [email])
        }
        let chat = ChatModel(sessionId: "s1", store: s)
        await chat.previewPrivacy("mail jane@acme.com")
        XCTAssertEqual(c.callsTo(PrivacyChannels.preview), [["s1", ""], ["s1", "mail jane@acme.com"]])
        XCTAssertEqual(chat.privacyMarks, [PrivacyMark(value: "jane@acme.com", token: "[PII_EMAIL_1]", kind: "email")])
        await chat.previewPrivacy("   ")
        XCTAssertEqual(chat.privacyMarks, [], "an empty draft has none, and is not sent")
        XCTAssertEqual(c.callsTo(PrivacyChannels.preview).count, 2)
    }

    func testAnOlderComputerShowsNoMarks() async throws {
        let (s, c) = try await makeStore()
        let chat = ChatModel(sessionId: "s1", store: s)
        await chat.previewPrivacy("mail jane@acme.com")
        XCTAssertEqual(chat.privacyMarks, [])
        XCTAssertEqual(c.callsTo(PrivacyChannels.preview).count, 1, "the draft is never sent after a failed check")
    }
}
