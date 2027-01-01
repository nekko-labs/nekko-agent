import XCTest

/// The phone composer on iPhone, the reference for Android: Agents with the slim bar, the open New chat,
/// three typed lines, the model and anchored Add menus, and a chat's composer in light and dark.
/// In-memory fixtures only.
@MainActor
final class ComposerParityEvidenceTests: XCTestCase {
    func testLight() { run("light") }
    func testDark() { run("dark") }

    private func run(_ theme: String) {
        continueAfterFailure = true
        let app = launch(theme, ["-uiTestNewChat", "-uiTestDraftSelection"])
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 1)
        attach(app, "\(theme)-1-agents-slim")
        bar.tap()
        let prompt = app.textViews["newChat.prompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1.5)
        attach(app, "\(theme)-2-new-chat-open")
        let draft = "Tidy up the settings page\nand fix the spacing between rows\nthen run the tests"
        prompt.typeText(draft)
        Thread.sleep(forTimeInterval: 0.8)
        attach(app, "\(theme)-3-new-chat-three-lines")
        let minimize = app.buttons["newChat.minimize"]
        let anchored = minimize.exists
        let model = app.buttons["newChat.model"]
        let modelOpen = model.exists
        if modelOpen {
            model.tap()
            Thread.sleep(forTimeInterval: 1.2)
            attach(app, "\(theme)-4-model-menu")
        }
        // Paired baselines that push New chat have no anchored minimize control.
        if anchored {
            verifyAnchoredAddMenu(app, theme: theme, prompt: prompt, draft: draft, minimize: minimize, modelOpen: modelOpen)
        }
        app.terminate()

        let chat = launch(theme, ["-uiTestPhotoPreviews"])
        let field = chat.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        field.tap()
        field.typeText("Tidy up the settings page")
        Thread.sleep(forTimeInterval: 1)
        attach(chat, "\(theme)-5-chat-composer")
        chat.terminate()
    }

    private func verifyAnchoredAddMenu(_ app: XCUIApplication, theme: String, prompt: XCUIElement,
                                       draft: String, minimize: XCUIElement, modelOpen: Bool) {
        if modelOpen {
            let done = app.buttons["Done"].firstMatch
            guard requireHittable(done, "Model picker can be dismissed") else { return }
            done.tap()
            XCTAssertTrue(done.waitForNonExistence(timeout: 10), "The model picker closes")
        }

        guard requireHittable(prompt, "Return to the unsent draft") else { return }
        XCTAssertEqual(prompt.value as? String, draft)
        prompt.tap()
        let keyboard = app.keyboards.firstMatch
        guard keyboard.waitForExistence(timeout: 5) else {
            XCTFail("The typed draft should have the keyboard up before opening Add")
            return
        }
        let add = app.buttons["newChat.add"]
        guard requireHittable(add, "Add is reachable with the keyboard up") else { return }
        add.tap()
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5), "Add makes room for the menu")

        let photos = app.buttons["newChat.photos"]
        guard requireHittable(photos, "Photos is reachable after typing") else { return }
        attach(app, "\(theme)-6-anchored-add-menu")

        // Tap outside the popover, away from the draft's controls. Don't select a mode or a photo.
        let agents = app.navigationBars["Agents"]
        guard agents.exists else {
            XCTFail("The anchored composer should stay on Agents")
            return
        }
        agents.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        guard photos.waitForNonExistence(timeout: 5) else {
            XCTFail("The Add menu should dismiss before minimizing")
            return
        }
        XCTAssertEqual(prompt.value as? String, draft)
        guard requireHittable(minimize, "The composer can minimize after closing Add") else { return }
        minimize.tap()
        XCTAssertTrue(prompt.waitForNonExistence(timeout: 5), "The composer closes without sending")
        let bar = app.buttons["agents.compose"]
        guard requireHittable(bar, "The slim Agents composer returns") else { return }
        let firstLine = draft.prefix { !$0.isNewline }
        XCTAssertTrue(bar.label.contains(firstLine), "The draft stays in the slim bar")
    }

    private func requireHittable(_ element: XCUIElement, _ message: String,
                                 file: StaticString = #filePath, line: UInt = #line) -> Bool {
        // While a sheet or keyboard moves, an element can have no place on screen yet, and asking whether it can
        // be tapped then fails the test instead of answering no. Ask only once it has one.
        let screen = XCUIApplication().frame
        let deadline = Date().addingTimeInterval(10)
        var hittable = false
        repeat {
            let f = element.exists ? element.frame : .zero
            hittable = !f.isEmpty && screen.contains(CGPoint(x: f.midX, y: f.midY)) && element.isHittable
            if !hittable { RunLoop.current.run(until: Date().addingTimeInterval(0.25)) }
        } while !hittable && Date() < deadline
        XCTAssertTrue(hittable, message, file: file, line: line)
        return hittable
    }

    private func launch(_ theme: String, _ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES", "-theme", theme, "-splash", "NO",
                               "-appLock", "NO", "-AppleLanguages", "(en)"] + extra
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
