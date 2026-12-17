import XCTest

/// Screenshots of one reply naming an HTML design in a code span, a relative link, a picture and a localhost link,
/// with a card offering Open in Library (#5181). Same isolated fixture route and data on both revisions; the
/// matched theme comes from `NEKKO_ITEST_THEME`.
@MainActor
final class ArtifactCardsEvidenceTests: XCTestCase {
    func testArtifactReplyEvidence() {
        let app = XCUIApplication()
        let theme = ProcessInfo.processInfo.environment["NEKKO_ITEST_THEME"] ?? "light"
        app.launchArguments = ["-uiTestPreviews", "-previewLibrary", "-splash", "NO", "-AppleLanguages", "(en)", "-theme", theme]
        app.launch()
        XCTAssertTrue(app.buttons["Artifacts"].waitForExistence(timeout: 15))
        app.buttons["Artifacts"].tap()
        XCTAssertTrue(app.staticTexts["Checkout redesign"].waitForExistence(timeout: 10))
        // Let cards read their thumbnails, snapshot and settle (on the baseline there are none).
        let settle = expectation(description: "settle")
        settle.isInverted = true
        wait(for: [settle], timeout: 8)
        attach(app, "artifacts-1-top")
        app.swipeUp()
        attach(app, "artifacts-2-more")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
