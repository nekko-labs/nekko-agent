import XCTest

/// Same real New Chat route and synthetic computers/profile on both revisions.
@MainActor
final class ReusableNewChatEvidenceTests: XCTestCase {
    private var before: Bool { ProcessInfo.processInfo.environment["NEKKO_REUSABLE_BEFORE"] == "1" }
    private let generic = "What should we work on?"
    private let personalized = "What’s next, Casey?"
    private let outline = "Outline the next release."

    func testAttachmentPlacement() throws {
        let app = launch()
        let add = try require(app.buttons["newChat.add"])
        _ = try require(app.staticTexts[generic])
        attach(app, "composer-perch")
        add.tap()
        let photos = try require(app.buttons["newChat.photos"])
        let files = try require(app.buttons["newChat.files"])
        attach(app, "composer-attachments")
        XCTAssertTrue(photos.isHittable && files.isHittable)
        XCTAssertLessThan(files.frame.maxY, add.frame.minY)
    }

    func testGenericGreetingAndAddMenu() throws {
        let app = launch()
        let add = try require(app.buttons["newChat.add"])
        _ = try require(app.staticTexts[generic])
        attach(app, "iphone-new-chat-generic")
        add.tap()
        let skills = app.buttons["newChat.skills"]
        let prompts = app.buttons["newChat.savedPrompts"]
        if before {
            _ = try require(labeled("Photos", in: app))
            XCTAssertFalse(skills.exists)
            XCTAssertFalse(prompts.exists)
            attach(app, "iphone-new-chat-add")
            return
        }
        _ = try require(skills)
        _ = try require(prompts)
        attach(app, "iphone-new-chat-add")
        skills.tap()
        let review = try require(labeled("/review", alternative: "Review", in: app))
        attach(app, "iphone-new-chat-add-skills")
        review.tap()
        _ = try require(element("newChat.skill", in: app))
        attach(app, "iphone-new-chat-skill-selected")

        add.tap()
        try require(prompts).tap()
        let saved = try require(labeled("/outline", alternative: "/Outline", in: app))
        attach(app, "iphone-new-chat-add-saved-prompts")
        saved.tap()
        let prompt = try require(app.textViews["newChat.prompt"])
        XCTAssertEqual(prompt.value as? String, outline)
        XCTAssertFalse(element("newChat.skill", in: app).exists, "Saved prompts are plain text")
        // The single-line fixture text ends well before the right edge.
        prompt.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.2)).tap()
        prompt.typeText(" More detail.")
        XCTAssertEqual(prompt.value as? String, outline + " More detail.")
        attach(app, "iphone-new-chat-saved-prompt-edited")
    }

    func testSlash() throws {
        let app = launch()
        let prompt = try require(app.textViews["newChat.prompt"])
        prompt.tap()
        prompt.typeText("/")
        XCTAssertEqual(prompt.value as? String, "/")
        let review = app.staticTexts["/review"].firstMatch
        let saved = app.staticTexts["/outline"].firstMatch
        if before {
            XCTAssertFalse(review.exists)
            XCTAssertFalse(saved.exists)
        } else {
            _ = try require(review)
            _ = try require(saved)
        }
        attach(app, "iphone-new-chat-slash")
        if !before {
            saved.tap()
            XCTAssertEqual(prompt.value as? String, outline)
            XCTAssertFalse(element("newChat.skill", in: app).exists)
            attach(app, "iphone-new-chat-slash-inserted")
        }
    }

    func testKnownProfileGreeting() throws {
        let app = launch(knownProfile: true)
        _ = try require(app.staticTexts[before ? generic : personalized])
        XCTAssertFalse(app.staticTexts[before ? personalized : generic].exists)
        let prompt = try require(app.textViews["newChat.prompt"])
        XCTAssertFalse((prompt.value as? String ?? "").contains("Casey"))
        attach(app, "iphone-new-chat-known-profile")
    }

    func testComputerSwitchClearsSkillAndShowsOnlyItsOwnChoices() throws {
        guard !before else { throw XCTSkip("The baseline has no New Chat reusable choices") }
        let app = launch()
        let add = try require(app.buttons["newChat.add"])
        add.tap()
        try require(app.buttons["newChat.skills"]).tap()
        try require(labeled("/review", in: app)).tap()
        _ = try require(element("newChat.skill", in: app))
        try require(app.buttons["newChat.computer"]).tap()
        try require(app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Studio Mac")).firstMatch).tap()
        XCTAssertFalse(element("newChat.skill", in: app).exists)
        let field = try require(app.textViews["newChat.prompt"])
        field.tap()
        field.typeText("/")
        XCTAssertFalse(app.staticTexts["/review"].exists)
        XCTAssertFalse(app.staticTexts["/outline"].exists)
    }

    func testExplicitStartSendsFirstTurnWithSkill() throws {
        guard !before else { throw XCTSkip("The baseline has no New Chat reusable choices") }
        let app = launch(knownProfile: true)
        let field = try require(app.textViews["newChat.prompt"])
        field.tap()
        field.typeText("Check this /rev")
        try require(app.staticTexts["/review"].firstMatch).tap()
        _ = try require(element("newChat.skill", in: app))
        XCTAssertEqual((field.value as? String)?.trimmingCharacters(in: .whitespaces), "Check this")
        XCTAssertFalse(app.staticTexts["Host received review: Check this"].exists)
        try require(app.buttons["newChat.start"]).tap()
        _ = try require(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Host received review: Check this")).firstMatch)
    }

    func testExistingChatReusableChoices() throws {
        let app = launch()
        let field = try require(app.textViews["newChat.prompt"])
        field.tap()
        field.typeText("Open an agent chat")
        try require(app.buttons["newChat.start"]).tap()
        let add = try require(app.buttons["composer.add"])
        add.tap()
        try require(app.buttons["composer.savedPrompts"]).tap()
        let saved = try require(labeled("/outline", in: app))
        attach(app, "iphone-existing-chat-add")
        saved.tap()
        let composer = try require(app.textViews.firstMatch)
        if before {
            XCTAssertNotEqual(composer.value as? String, outline)
        } else {
            XCTAssertEqual(composer.value as? String, outline)
        }
        attach(app, "iphone-existing-chat-saved-prompt")
    }

    private func launch(knownProfile: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNewChat", "-uiTestReusableNewChat", "-uiTestReset", "YES",
                               "-splash", "NO", "-appLock", "NO", "-onboarded", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)", "-uiTestReduceMotion"]
        if knownProfile { app.launchArguments.append("-uiTestReusableCasey") }
        app.launch()
        return app
    }

    private func require(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) throws -> XCUIElement {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "Missing \(element)", file: file, line: line)
        return element
    }

    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func labeled(_ label: String, alternative: String? = nil, in app: XCUIApplication) -> XCUIElement {
        // A row with a detail line reads "title, detail" (its label is combined).
        let titles = [label, alternative].compactMap { $0 }
        let predicates = titles.map { NSPredicate(format: "label == %@ OR label BEGINSWITH %@", $0, $0 + ",") }
        return app.buttons.matching(NSCompoundPredicate(orPredicateWithSubpredicates: predicates)).firstMatch
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
