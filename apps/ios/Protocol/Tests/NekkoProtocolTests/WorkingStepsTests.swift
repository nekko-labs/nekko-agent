import XCTest
@testable import NekkoProtocol

final class WorkingStepsTests: XCTestCase {
    func testSmartUsesWhatTheUserAskedFor() {
        for request in ["Hello", "Research flights to Osaka", "How much disk space am I using?", "What is a discount code?", "Write a welcome email; code is attached", "Investigate why this chat shows as a code folder icon in the chat when I never actually used the code folder", "Summarize this article: https://example.com/guide.ts", "Write a note with the attached repository as background", ""] {
            XCTAssertTrue(WorkingSteps.smart.folded(coding: WorkingSteps.isCodingRequest(request)), request)
        }
        for request in ["How does this Python function work?", "Refactor the parser", "Why does the build cache miss on every run?", "What does this mean?\n```js\ncall();\n```", "Please review `main.swift`", "Fix both so the chat icon and Smart detail mode follow the user’s query", "The code folder is attached, but please fix the login bug"] {
            XCTAssertFalse(WorkingSteps.smart.folded(coding: WorkingSteps.isCodingRequest(request)), request)
        }
    }

    func testDefaultsAndExplicitOverrides() {
        XCTAssertEqual(WorkingSteps.parse(nil), .smart)
        XCTAssertEqual(WorkingSteps.parse("nonsense"), .smart)
        XCTAssertEqual(WorkingSteps.parse("fold"), .fold)
        XCTAssertFalse(WorkingSteps.show.folded(coding: false))
        XCTAssertTrue(WorkingSteps.fold.folded(coding: true))
    }
}
