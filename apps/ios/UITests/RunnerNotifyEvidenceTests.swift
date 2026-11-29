import XCTest

/// Settings → Notify me about with the CI runners switch (#3516), the same screen as
/// Android's ConnectionSection; screenshots `runner-notify-*`. Runs on a revision
/// without the switch too, for the before picture.
@MainActor
final class RunnerNotifyEvidenceTests: XCTestCase {
    func testNotifyMeAboutListsCIRunners() {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-uiTestReset", "YES", "-theme", "light",
                               "-AppleLanguages", "(en)", "-uiTestPermissionsSettings"]
        app.launch()
        XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 10))
        let test = app.buttons["settings.notify.test"]
        for _ in 0..<12 where !(test.exists && test.isHittable && test.frame.maxY < app.frame.maxY - 120) { app.swipeUp() }
        XCTAssertTrue(test.exists, "Notify me about")
        attach(app, "on")
        let runners = app.switches["settings.notify.runners"]
        guard runners.exists else { return } // before: no switch
        XCTAssertEqual(runners.value as? String, "1", "on by default")
        let knob = runners.switches.firstMatch
        (knob.exists ? knob : runners).tap()
        let off = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == '0'"), object: runners)
        XCTAssertEqual(XCTWaiter().wait(for: [off], timeout: 5), .completed, "switched off")
        attach(app, "off")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "runner-notify-\(name)"
        shot.lifetime = .keepAlways
        add(shot)
    }
}
