import XCTest

/// Overlay this file AND SecurityEvidenceFixture.swift identically on both app revisions.
/// TEST_RUNNER_NEKKO_EVIDENCE_BASELINE=1 on xcodebuild becomes NEKKO_EVIDENCE_BASELINE
/// in the runner. Baseline mode requires the original offline rejection, not a pass on missing UI.
@MainActor
final class PendingResponsesUITests: XCTestCase {
    func testPendingQuestionEvidence() {
        exercise(question: true)
    }

    func testPendingApprovalEvidence() {
        exercise(question: false)
    }

    private func exercise(question: Bool) {
        let app = launch(question: question)
        defer { app.terminate() }
        let name = question ? "question" : "approval"
        let submit = app.buttons[question ? "Send answers" : "Allow"]
        let response = app.descendants(matching: .any)["chat.response"].firstMatch
        let retry = app.buttons["response.retry"]
        let cancel = app.buttons["response.cancel"]
        // The question card shows this error as a Label (icon plus text), which XCUI does not
        // always expose as a StaticText, so match any element type.
        let originalError = app.descendants(matching: .any).matching(NSPredicate(
            format: "label CONTAINS %@", "Reconnect to answer. Approvals and answers are never sent later."
        )).firstMatch

        guard require(submit, "The real \(name) card loads") else { return }
        XCTAssertTrue(wait { app.staticTexts["securityEvidence.status"].label == "Link: offline" })
        attach(app, "response-\(name)-ready")
        submitResponse(app, question: question, submit: submit)
        // Wait for a semantic state, not a fixed sleep or a long pending-only baseline timeout.
        guard wait({ response.exists || originalError.exists }) else {
            XCTFail("Submission produced neither a response message nor the original baseline error")
            attach(app, "response-\(name)-unexpected")
            return
        }
        attach(app, "response-\(name)-pending")

        if ProcessInfo.processInfo.environment["NEKKO_EVIDENCE_BASELINE"] == "1" {
            XCTAssertTrue(originalError.exists, "Baseline must show its original offline rejection")
            XCTAssertFalse(response.exists)
            XCTAssertTrue(submit.exists, "The baseline keeps the original form")
            checkCalls(app, attempts: 0, accepted: 0)
            let error = XCTAttachment(string: originalError.exists ? originalError.label : app.debugDescription)
            error.name = "response-\(name)-baseline-error"
            error.lifetime = .keepAlways
            add(error)
            return
        }

        guard require(response, "Offline submission becomes chat.response"),
              require(cancel, "An unsent response can be cancelled"),
              require(retry, "An unsent response can be retried") else { return }
        XCTAssertTrue(app.staticTexts["Pending · sends when connected"].exists)
        XCTAssertFalse(submit.exists, "Do not show the original form alongside its response")
        let requestId = question ? "answer:release-question" : "approval:post"
        XCTAssertTrue(app.staticTexts["Request identifier: \(requestId)"].exists)
        XCTAssertTrue(app.staticTexts[question ? "Destination: Releases" : "Allow mcp__slack__post_message"].exists)
        checkCalls(app, attempts: 0, accepted: 0)

        let reconnectsBefore = reconnects(app)
        retry.tap()
        // Retry dials again, so a tap that reached the button shows as one more reconnect. Cancel still existing
        // would say the same of a tap that landed on something else (#2965).
        guard waitForReconnects(app, atLeast: reconnectsBefore + 1) else { return }
        guard require(cancel, "An offline retry keeps the unsent response") else { return }
        checkCalls(app, attempts: 0, accepted: 0)
        attach(app, "response-\(name)-offline-retry")
        cancel.tap()
        XCTAssertTrue(wait { !response.exists && submit.exists })
        checkCalls(app, attempts: 0, accepted: 0)
        attach(app, "response-\(name)-cancelled")

        // A second real submission exercises reconnect delivery, not a fixture-created response.
        submitResponse(app, question: question, submit: submit)
        guard require(cancel, "Resubmission is pending") else { return }
        app.buttons["securityEvidence.failure"].tap()
        guard require(app.staticTexts["Synthetic response call failed."], "Reconnect attempts the real response channel") else { return }
        XCTAssertTrue(app.staticTexts["Couldn't send response"].exists)
        checkCalls(app, attempts: 1, accepted: 0)
        attach(app, "response-\(name)-failed")

        // Keep the transport failing to prove Retry dispatches once and retains the response.
        retry.tap()
        // Inspect calls is an explicit fixture control. Polling its snapshot waits for dispatch
        // even if a fast failure never leaves the accessibility tree between XCTest queries.
        guard waitForCalls(app, attempts: 2, accepted: 0) else { return }
        guard require(cancel, "A failed retry stays cancellable") else { return }
        XCTAssertTrue(app.staticTexts["Synthetic response call failed."].exists)
        attach(app, "response-\(name)-failed-retry")

        app.buttons["securityEvidence.success"].tap()
        guard require(app.staticTexts["Sent"], "Reconnect successfully sends the retained response") else { return }
        checkCalls(app, attempts: 3, accepted: 1)
        XCTAssertTrue(response.exists, "The sent response stays in the transcript")
        XCTAssertFalse(retry.exists)
        XCTAssertFalse(cancel.exists)
        XCTAssertFalse(submit.exists)
        attach(app, "response-\(name)-sent")

        // A further connection notification must not replay an acknowledged response.
        app.buttons["securityEvidence.offline"].tap()
        XCTAssertTrue(wait { app.staticTexts["securityEvidence.status"].label == "Link: offline" })
        app.buttons["securityEvidence.success"].tap()
        XCTAssertTrue(wait { app.staticTexts["securityEvidence.status"].label == "Link: online" })
        checkCalls(app, attempts: 3, accepted: 1)
    }

    /// Retry is reported where it is drawn, and a tap on the drawn button presses it (#5963). XCUITest taps
    /// the reported place, so a wrong report can pass `retry.tap()` while a finger on the button does nothing.
    func testRetryIsWhereItIsDrawn() {
        let app = launch(question: false)
        defer { app.terminate() }
        let submit = app.buttons["Allow"], retry = app.buttons["response.retry"]
        guard require(submit, "The real approval card loads") else { return }
        XCTAssertTrue(wait { app.staticTexts["securityEvidence.status"].label == "Link: offline" })
        submit.tap()
        guard require(retry, "An offline response offers Retry") else { return }
        let before = reconnects(app)
        app.buttons["securityEvidence.inspect"].tap()
        let drawn = app.staticTexts["securityEvidence.drawnRetry"].label
            .replacingOccurrences(of: "Retry drawn: ", with: "").split(separator: " ").compactMap { Double($0) }
        guard drawn.count == 4 else { return XCTFail("Retry's drawn place was not read: \(drawn)") }
        let reported = retry.frame
        XCTAssertEqual(reported.midY, drawn[1] + drawn[3] / 2, accuracy: 4, "Retry is reported at \(reported) but drawn at \(drawn)")
        XCTAssertEqual(reported.midX, drawn[0] + drawn[2] / 2, accuracy: 4, "Retry is reported at \(reported) but drawn at \(drawn)")
        app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: drawn[0] + drawn[2] / 2, dy: drawn[1] + drawn[3] / 2)).tap()
        XCTAssertTrue(wait { self.reconnects(app) > before }, "A tap on the drawn Retry did not press it; reported \(reported), drawn \(drawn)")
    }

    private func submitResponse(_ app: XCUIApplication, question: Bool, submit: XCUIElement) {
        if question {
            let option = app.buttons["Releases"]
            guard require(option, "The synthetic question offers Releases") else { return }
            option.tap()
        }
        XCTAssertTrue(submit.isEnabled)
        submit.tap()
    }

    private func launch(question: Bool) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestSecurityEvidence", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES",
                               "-theme", "light", "-expertMode", "NO", "-simpleChoices", "{}",
                               "-securityEvidenceQuestion", question ? "YES" : "NO", "-securityEvidenceControls", "YES",
                               "-securityEvidenceCard", "NO", "-securityEvidenceOpen", "",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        return app
    }

    @discardableResult
    private func require(_ element: XCUIElement, _ message: String) -> Bool {
        let found = element.waitForExistence(timeout: 5)
        XCTAssertTrue(found, message)
        return found
    }

    /// Ends as soon as the state holds. On a loaded runner one accessibility query took about
    /// 2 s, so a 3 s limit checked once and gave up on a screen already right (#2965).
    private func wait(_ predicate: @escaping () -> Bool) -> Bool {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in predicate() }, object: nil)
        return XCTWaiter.wait(for: [expectation], timeout: 10) == .completed
    }

    private func checkCalls(_ app: XCUIApplication, attempts: Int, accepted: Int) {
        app.buttons["securityEvidence.inspect"].tap()
        XCTAssertTrue(wait { app.staticTexts["securityEvidence.calls"].label == "Calls: \(attempts); accepted: \(accepted)" })
    }

    private func waitForCalls(_ app: XCUIApplication, attempts: Int, accepted: Int) -> Bool {
        let found = wait {
            app.buttons["securityEvidence.inspect"].tap()
            return app.staticTexts["securityEvidence.calls"].label == "Calls: \(attempts); accepted: \(accepted)"
        }
        XCTAssertTrue(found, "Retry must dispatch exactly once; last read \(app.staticTexts["securityEvidence.calls"].label), wanted Calls: \(attempts); accepted: \(accepted)")
        return found
    }

    private func reconnects(_ app: XCUIApplication) -> Int {
        app.buttons["securityEvidence.inspect"].tap()
        let label = app.staticTexts["securityEvidence.reconnects"].label
        return Int(label.replacingOccurrences(of: "Reconnects: ", with: "")) ?? -1
    }

    private func waitForReconnects(_ app: XCUIApplication, atLeast: Int) -> Bool {
        var last = -1
        let found = wait {
            last = self.reconnects(app)
            return last >= atLeast
        }
        XCTAssertTrue(found, "Retry's tap did not reach the button: Reconnects \(last), wanted at least \(atLeast); Retry reported at \(app.buttons["response.retry"].frame)")
        return found
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
