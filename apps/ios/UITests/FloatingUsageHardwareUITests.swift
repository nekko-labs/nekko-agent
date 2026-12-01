import XCTest

/// #3682: the isolated panel uses the same production view with representative
/// real-data shapes. No socket, user profile or provider account is touched.
@MainActor
final class FloatingUsageHardwareUITests: XCTestCase {
    func testBaselineTopPillEvidence() {
        let app = launch(route: "-uiTestUsageHardwareBaseline")
        XCTAssertTrue(app.descendants(matching: .any)["chat.pill"].waitForExistence(timeout: 10))
        shot(app, "usage-hardware-before-top-pill")
        app.terminate()
    }

    func testCollapseMotionEvidence() {
        let app = launch()
        XCTAssertTrue(app.buttons["usageHardware.collapse"].waitForExistence(timeout: 10))
        app.buttons["usageHardware.collapse"].tap()
        XCTAssertTrue(app.buttons["usageHardware.collapsed"].waitForExistence(timeout: 5))
        app.buttons["usageHardware.collapsed"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["usageHardware.panel"].waitForExistence(timeout: 5))
        app.terminate()
    }

    func testExpandedPanelCollapsesLeftAndRestores() {
        let app = launch()
        let panel = app.descendants(matching: .any)["usageHardware.panel"]
        XCTAssertTrue(panel.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["usageHardware.usage"].isHittable)
        XCTAssertTrue(app.buttons["usageHardware.hardware"].isHittable)
        shot(app, "usage-hardware-expanded")
        auditAccessibility(app, "usage-hardware-expanded")

        app.buttons["usageHardware.collapse"].tap()
        let tab = app.buttons["usageHardware.collapsed"]
        XCTAssertTrue(tab.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(tab.frame.width, 44)
        XCTAssertGreaterThanOrEqual(tab.frame.height, 44)
        XCTAssertTrue((tab.value as? String)?.contains("CPU 34 percent") == true)
        shot(app, "usage-hardware-collapsed-left")
        auditAccessibility(app, "usage-hardware-collapsed-left")

        tab.tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        app.terminate()
    }

    func testOfflineStateNamesLastUsageAndDisablesHardwareDetails() {
        let app = launch(["-usageHardwareOffline"])
        XCTAssertTrue(app.staticTexts["Mac Studio is offline · last usage received"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["usageHardware.hardware"].isEnabled)
        XCTAssertTrue(app.buttons["usageHardware.usage"].isEnabled)
        shot(app, "usage-hardware-offline")
        auditAccessibility(app, "usage-hardware-offline")
        app.terminate()
    }

    func testLargestTextKeepsEveryPanelActionReachable() {
        let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"])
        XCTAssertTrue(app.buttons["usageHardware.collapse"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["usageHardware.usage"].isHittable)
        XCTAssertTrue(app.buttons["usageHardware.hardware"].isHittable)
        shot(app, "usage-hardware-large-text")
        auditAccessibility(app, "usage-hardware-large-text")
        app.terminate()
    }

    private func launch(_ extra: [String] = [], route: String = "-uiTestUsageHardware") -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               route, "-theme", "light", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
