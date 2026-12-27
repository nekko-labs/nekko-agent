import XCTest
@testable import NekkoProtocol

/// The twin of apps/android/protocol's SecureRunTest.
final class SecureRunTests: XCTestCase {
    let block = """
    Set up iPhone push notifications
    file APNS_KEY_P8: Push key from Apple (.p8) https://developer.apple.com/account/resources/authkeys/list
    text APNS_KEY_ID: Key ID (10 characters) from APNS_KEY_P8 AuthKey_*.p8
    secret TOKEN: Relay token (from https://example.com/tokens)
    use fly-io-api-token
    run fly secrets import -a nekko-agent-relay --key {{APNS_KEY_P8.path}} --key-id {{ APNS_KEY_ID }}
    input
    TOKEN={{TOKEN}}
    run anything here is input
    """

    func testReadsWhatItAsksForAndTheCommand() {
        let run = SecureRun.parse(block)
        XCTAssertEqual(run?.title, "Set up iPhone push notifications")
        XCTAssertEqual(run?.asks, [
            .init(.file, "Push key from Apple (.p8)"),
            .init(.text, "Key ID (10 characters)"),
            .init(.secret, "Relay token"),
            .init(.hypergate, "fly-io-api-token"),
        ])
        XCTAssertEqual(run?.parts, [
            .init("fly secrets import -a nekko-agent-relay --key "), .init("APNS_KEY_P8", blank: true),
            .init(" --key-id "), .init("APNS_KEY_ID", blank: true),
        ])
        XCTAssertEqual(SecureRun.parse(block.replacingOccurrences(of: "\n", with: "\r\n")), run)
    }

    func testAKeyFromHypergateIsEnoughAndANameStandsInForALabel() {
        XCTAssertEqual(SecureRun.parse("List the apps\nuse fly-io-api-token\nrun fly apps list")?.asks, [.init(.hypergate, "fly-io-api-token")])
        XCTAssertEqual(SecureRun.parse("Check it\nsecret KEY: https://example.com\nrun gh a")?.asks, [.init(.secret, "KEY")])
        XCTAssertEqual(SecureRun.parse("Run the release\nsecret KEY: k\nrun gh a")?.title, "Run the release")
    }

    func testAnythingElseStaysCode() {
        for body in ["", "Just a title", "Title\nrun gh a", "Title\nsecret KEY: k", "secret KEY: k\nrun gh a", "Title\nsecret KEY: k\nrun gh a\nrun gh b",
                     "Title\nsecret KEY: k\nplease run it\nrun gh a", "Title\u{202E}\nsecret KEY: k\nrun gh a", "Title\u{E0041}\nsecret KEY: k\nrun gh a", "Title\nuse\nrun gh a",
                     "Title\nsecret KEY: k\nrun gh " + String(repeating: "a", count: 9000)] {
            XCTAssertNil(SecureRun.parse(body), String(body.prefix(60)))
        }
        XCTAssertTrue(SecureRun.isFence(" Secure-Run "))
        for lang in ["", "sh", "secure", "choices"] { XCTAssertFalse(SecureRun.isFence(lang), lang) }
    }

    func testHowItEnded() {
        let run = SecureRun.parse("Set up push\nsecret KEY: k\nrun gh a")!
        XCTAssertNil(run.outcome(in: []))
        XCTAssertNil(run.outcome(in: ["What does this do?", "Ran: Something else. It worked.", "I ran: Set up push. It worked.", "Skipped: Set up push. Not now"]))
        XCTAssertEqual(run.outcome(in: ["Ran: Set up push. It worked."]), .worked)
        XCTAssertEqual(run.outcome(in: ["Wait", "Skipped: Set up push."]), .skipped)
        XCTAssertEqual(run.outcome(in: ["Stopped: Set up push."]), .stopped)
        XCTAssertEqual(run.outcome(in: ["Ran: Set up push. It failed."]), .failed(code: nil))
        XCTAssertEqual(run.outcome(in: ["Ran: Set up push. It failed with exit code 1.\r\n\r\n```text\nno such app\n```"]), .failed(code: 1))
        // Shared, then tried again on the computer.
        XCTAssertEqual(run.outcome(in: ["Ran: Set up push. It failed with exit code 1.", "Ran: Set up push. It worked."]), .worked)
        XCTAssertEqual(run.outcome(in: ["Ran: Set up push. It worked.", "Skipped: Set up push."]), .worked)
    }

    func testALaterCardIsNotEndedByAnEarlierMessage() {
        func chat(_ extra: [String: JSONValue] = [:]) -> Session {
            let rows = [("a1", "assistant", "one"), ("u1", "user", "Ran: Set up push. It worked."), ("a2", "assistant", "two"), ("u2", "user", "Thanks")]
            let messages: JSONValue = .array(rows.map { ["id": .string($0.0), "role": .string($0.1), "content": .string($0.2)] })
            return Session.from(.object(["id": "s", "title": "T", "messages": messages].merging(extra) { $1 }))!
        }
        let run = SecureRun.parse("Set up push\nsecret KEY: k\nrun gh a")!
        let session = chat()
        XCTAssertEqual(session.saidAfter("a1").flatMap(run.outcome), .worked)
        XCTAssertEqual(session.saidAfter("a2"), ["Thanks"])
        XCTAssertNil(session.saidAfter("live"), "not saved yet")
        XCTAssertNil(chat(["parentSessionId": "p"]).saidAfter("a1"))
        XCTAssertNil(chat(["executionMode": "sandbox"]).saidAfter("a1"))
    }
}
