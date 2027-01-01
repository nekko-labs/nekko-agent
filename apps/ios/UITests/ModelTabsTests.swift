import XCTest

/// The model picker over a seeded computer (one cloud provider, one local): Cloud and Local
/// headings, and while searching the All / Cloud / Local tabs, with no pairing or network.
@MainActor
final class ModelTabsTests: XCTestCase {
    func testCloudAndLocalTabsFilterTheComputersModels() {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)", "-uiTestModelTabs"]
        app.launch()
        let cloud = row("Claude Opus 5.5", in: app), local = row("Qwen3 8B", in: app)
        XCTAssertTrue(cloud.waitForExistence(timeout: 5))
        XCTAssertTrue(local.exists)
        XCTAssertTrue(app.descendants(matching: .any)["modelPicker.side.cloud"].exists && app.descendants(matching: .any)["modelPicker.side.local"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["modelPicker.scope"].firstMatch.exists, "the tabs come with a search, as on the desktop")
        attach(app, "iphone-model-picker")
        // The evidence harness is also overlaid on the revision without the info button.
        let info = app.buttons["modelPicker.info"].firstMatch
        if info.exists {
            let picked = local.isSelected
            info.tap()
            XCTAssertTrue(app.staticTexts["qwen3:8b"].waitForExistence(timeout: 3))
            attach(app, "iphone-model-details")
            app.buttons["Done"].firstMatch.tap()
            XCTAssertTrue(info.waitForExistence(timeout: 3))
            XCTAssertEqual(local.isSelected, picked)
        }
        let search = app.textFields["modelPicker.search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("e")
        let tabs = app.descendants(matching: .any)["modelPicker.scope"].firstMatch
        XCTAssertTrue(tabs.waitForExistence(timeout: 5))
        XCTAssertTrue(tabs.buttons["All"].isSelected)
        attach(app, "iphone-model-tabs-all")

        tabs.buttons["Cloud"].tap()
        XCTAssertTrue(cloud.waitForExistence(timeout: 3))
        XCTAssertFalse(local.exists, "Cloud hides the local model server")
        attach(app, "iphone-model-tabs-cloud")

        tabs.buttons["Local"].tap()
        XCTAssertTrue(local.waitForExistence(timeout: 3))
        XCTAssertFalse(cloud.exists, "Local hides the cloud provider")
        attach(app, "iphone-model-tabs-local")

        tabs.buttons["All"].tap()
        XCTAssertTrue(cloud.waitForExistence(timeout: 3))
        XCTAssertTrue(local.exists)
    }

    func testModelSetupKeepsSelection() {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)", "-uiTestModelTabs", "-uiTestModelSetup"]
        app.launch()
        let local = row("Qwen3 8B", in: app)
        XCTAssertTrue(local.waitForExistence(timeout: 5))
        let picked = local.isSelected
        attach(app, "iphone-model-picker")
        let configure = app.buttons["modelPicker.configure"].firstMatch
        if configure.exists {
            configure.tap()
            let draft = app.buttons["setup.draftModelId"].firstMatch
            XCTAssertTrue(draft.waitForExistence(timeout: 5))
            attach(app, "iphone-model-settings")
            // The comparison harness runs on the previous editor too, with the same Model Server fixture.
            if app.textFields["setup.contextTokens"].firstMatch.exists {
                app.buttons["Done"].firstMatch.tap()
                XCTAssertTrue(local.waitForExistence(timeout: 3))
                XCTAssertEqual(local.isSelected, picked)
                return
            }
            let context = app.descendants(matching: .any)["setup.contextTokens"].firstMatch
            XCTAssertTrue(context.waitForExistence(timeout: 3))
            XCTAssertEqual(context.value as? String, "32k")
            context.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
            XCTAssertEqual(context.value as? String, "128k")
            draft.tap()
            app.buttons["Qwen3 0.6B"].firstMatch.tap()
            let save = app.buttons["setup.save"].firstMatch
            XCTAssertTrue(save.isEnabled)
            save.tap()
            XCTAssertFalse(save.isEnabled)
            app.buttons["Done"].firstMatch.tap()
            XCTAssertTrue(local.waitForExistence(timeout: 3))
            XCTAssertEqual(local.isSelected, picked)
            configure.tap()
            XCTAssertTrue(context.waitForExistence(timeout: 3))
            XCTAssertEqual(context.value as? String, "128k")
            XCTAssertTrue(draft.label.contains("Qwen3 0.6B") || (draft.value as? String) == "Qwen3 0.6B")
            attach(app, "iphone-model-saved")
        } else {
            app.buttons["modelPicker.info"].firstMatch.tap()
            XCTAssertTrue(app.staticTexts["qwen3:8b"].waitForExistence(timeout: 3))
            attach(app, "iphone-model-details")
        }
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(local.waitForExistence(timeout: 3))
        XCTAssertEqual(local.isSelected, picked)
    }

    func testEnginePreviewKeepsCompatibleEditsAndRequiresDiscard() {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)", "-uiTestModelTabs", "-uiTestModelSetup"]
        app.launch()
        let configure = app.buttons["modelPicker.configure"].firstMatch
        XCTAssertTrue(configure.waitForExistence(timeout: 5))
        configure.tap()
        let slots = app.descendants(matching: .any)["setup.parallelSlots"].firstMatch
        XCTAssertTrue(slots.waitForExistence(timeout: 5))
        slots.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
        XCTAssertEqual(slots.value as? String, "8")
        let context = app.descendants(matching: .any)["setup.contextTokens"].firstMatch
        context.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
        let engine = app.buttons["setup.engine"].firstMatch
        engine.tap()
        app.buttons["Bloomery"].firstMatch.tap()
        let discard = app.buttons["Discard incompatible edits"]
        XCTAssertTrue(discard.waitForExistence(timeout: 5))
        XCTAssertFalse(slots.exists)
        XCTAssertFalse(app.buttons["setup.draftModelId"].firstMatch.exists)
        let save = app.buttons["setup.save"].firstMatch
        XCTAssertFalse(save.isEnabled)
        XCTAssertEqual(context.value as? String, "128k")
        discard.tap()
        XCTAssertTrue(save.isEnabled)
    }

    private func row(_ name: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
