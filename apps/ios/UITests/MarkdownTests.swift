import UIKit
import XCTest

/// The chat's Markdown on the phone (MD-2), on the Debug-only fixture screen
/// (`-uiTestMarkdownLab`): the real `BlockView` drawing a reply and the user's
/// own message, with no computer paired.
@MainActor
final class MarkdownTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    /// Nested lists with markers by depth, task boxes, a native table read by
    /// rows, a wide table that expands full screen, and a Markdown user bubble.
    func testRepliesAndMessagesRenderListsAndTables() {
        for theme in uiTestThemes {
            let app = launchLab(theme: theme)
            XCTAssertTrue(app.staticTexts["Release checklist"].waitForExistence(timeout: 15), "the reply is drawn")
            // A numbered list nested under a numbered item counts in letters.
            XCTAssertTrue(app.staticTexts["a."].exists, "second-level numbers are letters")
            XCTAssertTrue(app.images["Done"].exists, "a done task is a checkbox")
            // VoiceOver hears a table as rows.
            XCTAssertTrue(app.staticTexts["Row 1 of 3: Name, Nekko; Status, done; Count, 3"].exists, "table rows are announced")
            attach(app, "markdown-\(theme)-1-reply")

            let expand = app.buttons["markdown.table.expand"]
            scrollTo(expand, in: app)
            attach(app, "markdown-\(theme)-2-tables")
            expand.tap()
            let done = app.buttons["markdown.table.done"]
            XCTAssertTrue(done.waitForExistence(timeout: 5), "the wide table opens full screen")
            attach(app, "markdown-\(theme)-3-table-expanded")
            done.tap()

            // Long-pressing a table offers its own copy actions (once: the menu is the system's in either theme).
            if theme == uiTestThemes.first {
                let table = app.staticTexts["Row 1 of 3: Name, Nekko; Status, done; Count, 3"]
                scrollTo(table, in: app)
                table.press(forDuration: 1.2)
                XCTAssertTrue(app.buttons["Copy as Markdown"].waitForExistence(timeout: 5))
                XCTAssertTrue(app.buttons["Copy as text"].exists)
                attach(app, "markdown-\(theme)-4-table-menu")
                app.buttons["Copy as text"].tap()
            }

            let sent = app.descendants(matching: .any)["lab.sent.0"]
            scrollTo(sent, in: app)
            attach(app, "markdown-\(theme)-5-user-bubble")
            app.terminate()
        }
    }

    /// MD-3/MD-5: the toolbar inside the message box writes a nested list and a
    /// table (Return continues and ends the list, Tab moves through cells),
    /// Send, and the same Markdown reads back rendered.
    func testToolbarWritesANestedListAndATable() {
        // One theme: the live journey photographs the composer in both, and Native iOS has a 50-minute budget.
        for theme in uiTestThemes.prefix(1) {
            let app = launchLab(theme: theme)
            let box = app.input("chat.message")
            XCTAssertTrue(box.waitForExistence(timeout: 15))
            box.tap()
            let bullet = app.buttons["composer.bullet"]
            XCTAssertTrue(bullet.waitForExistence(timeout: 5), "the toolbar shows while the box is focused")
            // #2450: the toolbar rides on the keyboard, below the message box rather than inside it.
            let keyboard = app.keyboards.firstMatch
            XCTAssertTrue(keyboard.waitForExistence(timeout: 10))
            XCTAssertGreaterThanOrEqual(bullet.frame.minY, box.frame.maxY, "the toolbar sits below the message box")
            // XCTest's keyboard frame starts under the 44 pt predictive-text row, so measure from
            // the bar's bottom edge: 46 pt with that row (run 42870809378), about 0 without it.
            XCTAssertLessThan(abs(keyboard.frame.minY - bullet.frame.maxY), 60, "the toolbar sits on the keyboard's top edge")
            attach(app, "composer-\(theme)-1-toolbar")

            bullet.tap()
            box.typeText("Plan\n")
            app.buttons["composer.indent"].tap()
            box.typeText("nested ")
            app.buttons["composer.bold"].tap()
            box.typeText("bold")
            XCTAssertTrue(app.buttons["composer.bold"].isSelected, "Bold shows pressed inside bold text")
            app.buttons["composer.bold"].tap()
            box.typeText("\n\n")
            XCTAssertEqual(box.value as? String, "- Plan\n  - nested **bold**\n", "Return continued the list, then ended it")
            attach(app, "composer-\(theme)-2-list")

            app.buttons["composer.table"].tap()
            XCTAssertTrue(app.buttons["composer.addRow"].waitForExistence(timeout: 5), "inside a table the toolbar adds rows and columns")
            box.typeText("Name\tStatus\tPhone\tdone")
            XCTAssertEqual(box.value as? String, "- Plan\n  - nested **bold**\n| Name | Status |\n| --- | --- |\n| Phone | done |")
            attach(app, "composer-\(theme)-3-table")

            app.buttons["Send"].tap()
            let row = app.staticTexts["Row 1 of 1: Name, Phone; Status, done"]
            scrollTo(row, in: app)
            XCTAssertTrue(row.exists, "the sent table reads back as a table")
            XCTAssertTrue(app.staticTexts["nested bold"].exists, "the nested item reads back with its bold")
            attach(app, "composer-\(theme)-4-sent")
            app.terminate()
        }
    }

    /// MD-4: a normal paste of rich text stays plain, then *Use formatting* swaps in its Markdown.
    func testRichPasteOffersFormatting() {
        UIPasteboard.general.items = [[
            "public.html": Data("<p>Ship <b>today</b></p><ul><li>one<ul><li>two</li></ul></li></ul>".utf8),
            "public.utf8-plain-text": "Ship today\none\ntwo",
        ]]
        // The chip lasts 4 s for people. Here it stays 30 s: on a loaded runner reading the
        // box back took 6 s, and the chip was gone before the test looked for it (#3735).
        let app = launchLab(theme: "light", extra: ["-pasteOfferSeconds", "30"])
        let box = app.input("chat.message")
        XCTAssertTrue(box.waitForExistence(timeout: 15))
        box.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "the box takes focus")
        // The edit menu item is a menu item or a button depending on the iOS version; whichever shows.
        let paste = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND (elementType == %d OR elementType == %d)", "Paste",
                                                                         XCUIElement.ElementType.menuItem.rawValue,
                                                                         XCUIElement.ElementType.button.rawValue)).firstMatch
        // The second tap opens the menu once the box is focused; on a loaded simulator it
        // has landed while the keyboard was still coming up and opened nothing (#1019).
        // A tap on a focused box with no menu showing only opens it, so tap again if it never came.
        func openEditMenu() {
            var taps = 0
            repeat { box.tap(); taps += 1 } while !paste.waitForExistence(timeout: 10) && taps < 3
            XCTAssertTrue(paste.exists, "the edit menu offers Paste")
        }
        openEditMenu()
        let ours = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Paste as Markdown")).firstMatch
        XCTAssertTrue(ours.exists, "and Paste as Markdown")
        attach(app, "composer-paste-1-menu")
        paste.tap()
        XCTAssertEqual(box.value as? String, "Ship today\none\ntwo", "a normal paste is plain text")
        let chip = app.buttons["composer.useFormatting"]
        XCTAssertTrue(chip.waitForExistence(timeout: 3), "the chip offers the formatting")
        attach(app, "composer-paste-2-chip")
        // The chip lasts 4 s (the spec), and on a loaded simulator the checks and the
        // screenshot above have used that up before the tap landed (#1019). Paste again
        // into an empty box and use the chip at once.
        // One delete at a time: iOS 27 drops most of a burst of them, and the paste then
        // landed after the leftover text, so the box never read as just the Markdown.
        for _ in 0..<30 where !((box.value as? String) ?? "").isEmpty { box.typeText(XCUIKeyboardKey.delete.rawValue) }
        openEditMenu()
        paste.tap()
        XCTAssertTrue(chip.waitForExistence(timeout: 3), "the chip offers the formatting again")
        chip.tap()
        let formatted = expectation(for: NSPredicate(format: "value == %@", "Ship **today**\n\n- one\n  - two"), evaluatedWith: box)
        wait(for: [formatted], timeout: 10)
        attach(app, "composer-paste-3-formatted")
    }

    /// MM-3: a flowchart and a sequence diagram draw inline, a broken one falls
    /// back to its source with Mermaid's error, a diagram opens full screen, and
    /// the renderer cannot reach the network. Render times go to the log.
    func testDiagramsDrawAndABrokenOneFallsBack() {
        for theme in uiTestThemes {
            let app = launchLab(theme: theme, extra: ["-labDiagrams"])
            let flowchart = app.buttons["Diagram, flowchart"]
            // The first diagram starts the renderer (loading the bundled Mermaid).
            XCTAssertTrue(flowchart.waitForExistence(timeout: 60), "the flowchart is drawn")
            let sequence = app.buttons["Diagram, sequence diagram"]
            XCTAssertTrue(sequence.waitForExistence(timeout: 30), "the sequence diagram is drawn")
            let error = app.staticTexts["mermaid.error"]
            XCTAssertTrue(error.waitForExistence(timeout: 30), "the broken diagram shows Mermaid's error")
            attach(app, "mermaid-\(theme)-1-flowchart")
            scrollTo(error, in: app)
            attach(app, "mermaid-\(theme)-2-sequence-and-broken")

            // The checks that don't depend on the theme run once (Native iOS has a 50-minute budget).
            let first = theme == uiTestThemes.first
            let network = app.staticTexts["lab.mermaidNetwork"]
            if first {
                scrollTo(network, in: app, max: 6)
                let probed = expectation(for: NSPredicate(format: "label != %@", "Renderer network: "), evaluatedWith: network)
                wait(for: [probed], timeout: 20)
                XCTAssertEqual(network.label, "Renderer network: blocked", "the renderer can't reach the network")
            }
            let times = app.staticTexts["lab.mermaidTimes"].label
            print("MERMAID-RENDER-TIMES \(theme): \(times)")
            let note = XCTAttachment(string: "\(theme): \(times)")
            note.name = "mermaid-\(theme)-render-times"
            note.lifetime = .keepAlways
            add(note)

            app.swipeDown(velocity: .fast)
            app.swipeDown(velocity: .fast)
            flowchart.tap()
            let done = app.buttons["mermaid.done"]
            XCTAssertTrue(done.waitForExistence(timeout: 10), "the diagram opens full screen")
            RunLoop.current.run(until: Date().addingTimeInterval(1.5))
            attach(app, "mermaid-\(theme)-3-fullscreen")
            if first {
                // The same capture harness runs against the pre-picker baseline.
                let themes = app.buttons["mermaid.theme"].firstMatch
                if themes.exists {
                    themes.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                    XCTAssertTrue(app.buttons["Fun"].waitForExistence(timeout: 5))
                    attach(app, "mermaid-\(theme)-picker")
                    app.buttons["Fun"].tap()
                    XCTAssertTrue(done.waitForExistence(timeout: 10))
                }
                // A navigation-bar menu: no hit point for XCTest, so tap its centre.
                app.buttons["mermaid.actions"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                XCTAssertTrue(app.buttons["Copy source"].waitForExistence(timeout: 5))
                XCTAssertTrue(app.buttons["Save to Photos"].exists)
                attach(app, "mermaid-\(theme)-4-actions")
                app.buttons["Copy source"].tap()
            }
            app.terminate()
        }
    }

    /// The largest accessibility text size: tables scroll rather than truncate.
    func testLargestTextSize() {
        let app = launchLab(theme: "light", extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"])
        XCTAssertTrue(app.staticTexts["Release checklist"].waitForExistence(timeout: 15))
        attach(app, "markdown-xl-1-reply")
        let expand = app.buttons["markdown.table.expand"]
        scrollTo(expand, in: app)
        attach(app, "markdown-xl-2-tables")
        let box = app.input("chat.message")
        box.tap()
        XCTAssertTrue(app.buttons["composer.bullet"].waitForExistence(timeout: 5))
        let hide = app.buttons["composer.hideKeyboard"]
        XCTAssertTrue(hide.isHittable)
        XCTAssertGreaterThanOrEqual(hide.frame.width, 44)
        XCTAssertGreaterThanOrEqual(hide.frame.height, 44)
        attach(app, "composer-xl-toolbar")
        hide.tap()
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.keyboards.firstMatch)
        waitForExpectations(timeout: 10)
    }

    func testKeyboardDismissPreservesDraftWithFormattingExpandedAndCollapsed() {
        let app = launchLab(theme: "light")
        let box = app.input("chat.message")
        XCTAssertTrue(box.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["composer.hideKeyboard"].exists)
        box.tap()
        box.typeText("Keep this draft")
        if app.buttons["composer.formatting"].label == "Show formatting" {
            app.buttons["composer.formatting"].tap()
        }
        for expanded in [true, false] {
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
            if !expanded { app.buttons["composer.formatting"].tap() }
            XCTAssertEqual(app.buttons["composer.bold"].exists, expanded)
            let hide = app.buttons["composer.hideKeyboard"]
            XCTAssertTrue(hide.isHittable)
            XCTAssertEqual(app.buttons.matching(identifier: "composer.hideKeyboard").count, 1, "one Hide keyboard, on the keyboard bar")
            XCTAssertEqual(hide.label, "Hide keyboard")
            XCTAssertGreaterThanOrEqual(hide.frame.width, 44)
            XCTAssertGreaterThanOrEqual(hide.frame.height, 44)
            attach(app, expanded ? "keyboard-expanded" : "keyboard-collapsed")
            hide.tap()
            expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.keyboards.firstMatch)
            waitForExpectations(timeout: 10)
            XCTAssertFalse(hide.exists)
            XCTAssertEqual(box.value as? String, "Keep this draft")
            XCTAssertFalse(app.staticTexts["Keep this draft"].exists, "dismissing does not send")
            attach(app, expanded ? "keyboard-dismissed-expanded" : "keyboard-dismissed-collapsed")
            box.tap()
        }
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        box.typeText(" safely")
        // Tapping back into the field places the caret at the tapped position, not necessarily its end.
        let resumed = box.value as? String ?? ""
        XCTAssertTrue(resumed.contains(" safely"))
        XCTAssertEqual(resumed.replacingOccurrences(of: " safely", with: ""), "Keep this draft")
        app.buttons["composer.formatting"].tap() // Leave formatting expanded for the other lab tests.
        app.terminate()
    }

    /// Evidence for #2450 (also runs on the base revision, so it asserts nothing about
    /// placement): frames while the keyboard opens with the toolbar and closes again.
    func testKeyboardBarOpenCloseFrames() {
        let app = launchLab(theme: "light")
        let box = app.input("chat.message")
        XCTAssertTrue(box.waitForExistence(timeout: 15))
        attach(app, "kbbar-0-closed")
        box.tap()
        for i in 1...4 { attach(app, "kbbar-1-opening-\(i)") }
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["composer.bullet"].waitForExistence(timeout: 5))
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        attach(app, "kbbar-2-open")
        box.typeText("Ship **today**")
        attach(app, "kbbar-3-typed")
        let hide = app.buttons["composer.hideKeyboard"]
        XCTAssertTrue(hide.waitForExistence(timeout: 5))
        hide.tap()
        for i in 1...4 { attach(app, "kbbar-4-closing-\(i)") }
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.keyboards.firstMatch)
        waitForExpectations(timeout: 10)
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        attach(app, "kbbar-5-closed")
        app.terminate()
    }

    func testChatGalleryConsentAndRetry() {
        let app = launchLab(theme: uiTestThemes[0], extra: ["-labGallery"])
        defer { app.terminate() }
        let picture = app.buttons["gallery.picture"].firstMatch
        let consent = app.buttons["Load image"].firstMatch
        XCTAssertTrue(consent.waitForExistence(timeout: 5), "GitHub PR media also requires consent")
        XCTAssertTrue(app.staticTexts["github.com"].exists)
        XCTAssertFalse(picture.exists)
        attach(app, "gallery-github-consent")
        consent.tap()
        XCTAssertTrue(picture.waitForExistence(timeout: 15))
        attach(app, "gallery-inline")
        picture.tap()
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 5))
        attach(app, "gallery-fullscreen")
        picture.swipeLeft()
        XCTAssertTrue(app.staticTexts["2 / 2"].waitForExistence(timeout: 5))
        XCTAssertTrue(consent.waitForExistence(timeout: 5))
        attach(app, "gallery-consent")
        consent.tap()
        let retry = app.buttons["Retry"].firstMatch
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        retry.tap()
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        attach(app, "gallery-retry")
        app.buttons["Done"].tap()
    }

    func testChatGallerySwipesBackWithoutReloading() {
        let app = launchLab(theme: uiTestThemes[0], extra: ["-labGallery", "-labGalleryCache"])
        defer { app.terminate() }
        let pictures = app.buttons.matching(identifier: "gallery.picture")
        let before = pictures.matching(NSPredicate(format: "label == %@", "Before")).firstMatch
        let after = pictures.matching(NSPredicate(format: "label == %@", "After")).firstMatch
        let consent = app.buttons["Load image"].firstMatch
        XCTAssertTrue(consent.waitForExistence(timeout: 5))
        consent.tap()
        XCTAssertTrue(before.waitForExistence(timeout: 15))
        before.tap()
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 5))

        before.swipeLeft()
        XCTAssertTrue(app.staticTexts["2 / 2"].waitForExistence(timeout: 5))
        XCTAssertTrue(consent.waitForExistence(timeout: 5), "consenting to Before did not also consent to After")
        consent.tap()
        XCTAssertTrue(after.waitForExistence(timeout: 5), "the second screenshot loaded")
        after.swipeRight()
        XCTAssertTrue(app.staticTexts["1 / 2"].waitForExistence(timeout: 5))
        // The offline fixture serves each URL once; another load of Before fails.
        XCTAssertTrue(before.waitForExistence(timeout: 5), "the first screenshot is still decoded")
    }

    func testChatGalleryKeepsSelectionAndCacheWhenReplyAppendsAnImage() {
        let app = launchLab(theme: uiTestThemes[0], extra: ["-labGallery", "-labGalleryCache", "-labGalleryAppend"])
        defer { app.terminate() }
        let consent = app.buttons["Load image"].firstMatch
        let pictures = app.buttons.matching(identifier: "gallery.picture")
        let before = pictures.matching(NSPredicate(format: "label == %@", "Before")).firstMatch
        let after = pictures.matching(NSPredicate(format: "label == %@", "After")).firstMatch
        XCTAssertTrue(consent.waitForExistence(timeout: 5))
        consent.tap()
        XCTAssertTrue(before.waitForExistence(timeout: 5))
        before.swipeLeft()
        XCTAssertTrue(app.staticTexts["2 / 2"].waitForExistence(timeout: 5))
        XCTAssertTrue(consent.waitForExistence(timeout: 5))
        consent.tap()
        XCTAssertTrue(after.waitForExistence(timeout: 5))

        app.buttons["Append gallery image"].tap()
        XCTAssertTrue(app.staticTexts["2 / 3"].waitForExistence(timeout: 5), "the current page stays selected")
        XCTAssertTrue(after.exists, "the current image stays decoded and consented")
        after.swipeRight()
        XCTAssertTrue(app.staticTexts["1 / 3"].waitForExistence(timeout: 5))
        XCTAssertTrue(before.waitForExistence(timeout: 5), "a cached image still works without consent or a reload")
    }

    // MARK: Helpers

    func launchLab(theme: String, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", theme, "-uiTestMarkdownLab"] + extra
        app.terminate()
        app.launch()
        return app
    }

    /// Swipe until `element` is on screen above the bottom bar (a lazy list's rows exist, and
    /// report hittable, before they are scrolled into view).
    func scrollTo(_ element: XCUIElement, in app: XCUIApplication, max: Int = 12) {
        let window = app.windows.firstMatch.frame
        func visible() -> Bool {
            guard element.exists else { return false }
            let f = element.frame
            return !f.isEmpty && f.minY > window.minY + 90 && f.maxY < window.maxY - 160
        }
        var n = 0
        while !visible() && n < max {
            let f = element.exists ? element.frame : .null
            if !f.isNull && f.maxY <= window.minY + 90 { app.swipeDown() } else { app.swipeUp() }
            n += 1
        }
    }

    func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
