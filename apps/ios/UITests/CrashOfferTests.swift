import XCTest

/// After a crash the next open offers to send it, and nothing is sent until Send.
@MainActor
final class CrashOfferTests: XCTestCase {
    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES", "-AppleLanguages", "(en)"] + extra
        app.launch()
        return app
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    func testSendReportOpensTheNoteFilledInAndAsksOnce() {
        var app = launch(["-uiTestCrash"])
        XCTAssertTrue(app.alerts["Nekko Agent stopped unexpectedly"].waitForExistence(timeout: 20))
        shot("crash-offer")

        // Closed without an answer: the question is still there on the next open.
        app.terminate()
        app = launch([])
        let offer = app.alerts["Nekko Agent stopped unexpectedly"]
        XCTAssertTrue(offer.waitForExistence(timeout: 20))
        offer.buttons["Send report"].tap()

        let note = app.descendants(matching: .any)["feedback.note"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 10))
        XCTAssertTrue((note.value as? String ?? "").contains("NekkoNative +123456"))
        XCTAssertEqual(app.switches["feedback.includeInfo"].firstMatch.value as? String, "1")
        XCTAssertTrue(app.buttons["feedback.send"].isEnabled)
        XCTAssertFalse(app.buttons["feedback.copy"].exists)
        shot("crash-note")

        // Answered: not asked again.
        app.terminate()
        app = launch([])
        XCTAssertFalse(app.alerts["Nekko Agent stopped unexpectedly"].waitForExistence(timeout: 5))
    }
}
