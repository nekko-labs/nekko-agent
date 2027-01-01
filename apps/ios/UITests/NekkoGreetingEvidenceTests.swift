import XCTest

/// Nekko over the open composer: the limit line stays clear of him however tall the draft is, a tap
/// shows the sparkle smile, and a holiday has its own greeting.
@MainActor
final class NekkoGreetingEvidenceTests: XCTestCase {
    func testLimitLineStaysClearOfNekko() {
        continueAfterFailure = false
        let app = open(["-uiTestManyChats", "3", "-uiTestLimits", "72"])
        let cat = app.buttons["newChat.mascot"]
        let limit = app.descendants(matching: .any)["limitLine"].firstMatch
        attach(app, "greeting-limit-short-draft")
        XCTAssertTrue(limit.exists, "With room above him the limit line stays")
        clear(limit, of: cat)
        app.input("newChat.prompt").typeText("It looks like the automations page\nshows the old fleet list\nafter a restart.")
        Thread.sleep(forTimeInterval: 0.8)
        attach(app, "greeting-limit-medium-draft")
        clear(limit, of: cat)
        app.input("newChat.prompt").typeText("\nFix that first,\nthen check the phone\nand the web page\nfor the same thing.")
        Thread.sleep(forTimeInterval: 0.8)
        attach(app, "greeting-limit-tall-draft")
        clear(limit, of: cat)
    }

    func testTapShowsTheSparkleSmile() {
        continueAfterFailure = false
        let app = open([])
        let cat = app.buttons["newChat.mascot"]
        cat.tap()
        XCTAssertEqual(cat.value as? String, "Laughing")
        attach(app, "greeting-smile")
    }

    func testHolidayGreeting() {
        continueAfterFailure = false
        for (holiday, words) in [("newYear", "Happy New Year! What’s first?"), ("thanksgiving", "Happy Thanksgiving!")] {
            let app = open(["-uiTestHoliday", holiday])
            attach(app, "greeting-\(holiday)")
            XCTAssertTrue(app.staticTexts[words].exists)
            app.terminate()
        }
    }

    /// Gone, or wholly above him.
    private func clear(_ limit: XCUIElement, of cat: XCUIElement) {
        guard limit.exists else { return }
        XCTAssertLessThanOrEqual(limit.frame.maxY, cat.frame.minY, "The limit line is behind Nekko")
    }

    private func open(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNewChat", "-uiTestDraftSelection", "-uiTestReset", "YES",
                               "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-AppleLanguages", "(en)"] + extra
        app.launch()
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 15))
        bar.tap()
        XCTAssertTrue(app.buttons["newChat.mascot"].waitForExistence(timeout: 8))
        Thread.sleep(forTimeInterval: 1.5)
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
