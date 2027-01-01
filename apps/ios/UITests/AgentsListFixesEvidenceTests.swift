import XCTest

/// Matched captures on base and head: progress notes folded into the turn's one
/// status line (Smart working steps), and a Done chat's sub-agents folded behind
/// "N sub-agents". Interaction checks run on head only.
@MainActor
final class AgentsListFixesEvidenceTests: XCTestCase {
    private var baseline: Bool { ProcessInfo.processInfo.environment["NEKKO_EVIDENCE_BASELINE"] == "1" }
    private let common = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES", "-theme", "computer", "-AppleLanguages", "(en)"]

    func testProgressNotesFoldIntoTheStatusLine() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReplyVoices", "-uiTestRunning", "-workingSteps", "smart", "-expertMode", "YES"] + common
        app.launch()
        XCTAssertTrue(app.scrollViews.firstMatch.waitForExistence(timeout: 10))
        attach(app, "progress-running-folded")
        guard !baseline else { return }
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Progress note")).firstMatch.exists)
        // The line says the latest settled note; text still being written stays visible below it,
        // since it may turn out to be the reply.
        let status = app.buttons["chat.steps"]
        XCTAssertEqual(status.label, "I'll read the test and the page it waits on first.", "the line says the latest note")
        XCTAssertEqual(status.value as? String, "Collapsed")
        XCTAssertFalse(app.progressIndicators.firstMatch.exists)
        XCTAssertFalse(app.staticTexts["Show steps"].exists)
        XCTAssertTrue(app.staticTexts["Running the login test five times to be sure it holds."].exists)
        XCTAssertFalse(app.staticTexts["Looked through the code"].exists, "the steps are folded")
        status.tap()
        XCTAssertEqual(status.value as? String, "Expanded")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Looked through the code")).firstMatch.waitForExistence(timeout: 3),
                      "opened, every step and note shows")
        attach(app, "progress-running-open")
    }

    func testDoneChatSubagentsFold() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatStatus"] + common
        app.launch()
        XCTAssertTrue(app.staticTexts["Done without watches"].waitForExistence(timeout: 10))
        attach(app, "agents-done-folded")
        guard !baseline else { return }
        XCTAssertFalse(app.staticTexts["Monitor motion evidence"].exists, "a Done chat's sub-agents start folded")
        XCTAssertTrue(app.staticTexts["Survey the call sites"].exists, "a working chat's stay open")
        let folds = app.buttons.matching(identifier: "chats.subagentFold")
        XCTAssertEqual(folds.count, 2)
        folds.element(boundBy: 1).tap()
        XCTAssertTrue(app.staticTexts["Monitor motion evidence"].waitForExistence(timeout: 3))
        attach(app, "agents-done-opened")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
