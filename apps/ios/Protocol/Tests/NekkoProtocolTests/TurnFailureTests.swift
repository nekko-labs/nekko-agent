import XCTest
@testable import NekkoProtocol

/// Why a reply stopped, and when a limit resets (the twin of packages/shared/src/limit-reset.test.ts).
final class TurnFailureTests: XCTestCase {
    /// 2026-11-15 10:00 in Tokyo (01:00 UTC).
    let now = utc(2026, 11, 15, 1, 0)

    static func utc(_ y: Int, _ mo: Int, _ d: Int, _ h: Int = 0, _ mi: Int = 0) -> Int64 {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return Int64(c.date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))!.timeIntervalSince1970 * 1000)
    }
    private func utc(_ y: Int, _ mo: Int, _ d: Int, _ h: Int = 0, _ mi: Int = 0) -> Int64 { Self.utc(y, mo, d, h, mi) }

    func testKnowsASpentLimit() {
        for m in ["You've hit your usage limit.", "You've hit your session limit · resets 3pm (Asia/Tokyo)", "Claude AI usage limit reached|1763215200",
                  "5-hour limit reached ∙ resets 3pm", "Weekly limit reached ∙ resets Nov 20, 10am", "429 Rate limit exceeded",
                  "You've hit your 5-hour limit · resets 7:50pm (Asia/Tokyo) · out of usage credits"] {
            XCTAssertTrue(UsageLimit.isLimit(m), m)
        }
        for m in ["openai 400: This model's maximum context length is 8192 tokens", "The reply hit the output limit (max_tokens).", "terminated"] {
            XCTAssertFalse(UsageLimit.isLimit(m), m)
        }
    }

    func testReadsTheResetInTheMessage() {
        func at(_ m: String, _ n: Int64? = nil) -> Int64? { UsageLimit.resetTime(in: m, now: n ?? now) }
        XCTAssertEqual(at("Claude AI usage limit reached|1763215200"), 1_763_215_200_000)
        XCTAssertEqual(at("usage limit reached|1763215200000"), 1_763_215_200_000)
        XCTAssertEqual(at("You've hit your session limit · resets 3pm (Asia/Tokyo)"), utc(2026, 11, 15, 6))
        XCTAssertEqual(at("limit reached ∙ resets 7:30pm (America/New_York)"), utc(2026, 11, 16, 0, 30))
        XCTAssertEqual(at("Session limit reached ∙ resets 9am (Asia/Tokyo)"), utc(2026, 11, 16))
        XCTAssertEqual(at("Weekly limit reached ∙ resets Nov 20, 10am (Asia/Tokyo)"), utc(2026, 11, 20, 1))
        XCTAssertEqual(at("Weekly limit reached ∙ resets Jan 2 at 10am (UTC)", utc(2026, 12, 30)), utc(2027, 1, 2, 10))
        XCTAssertEqual(at("Rate limit reached, resets in 2h 15m"), now + 135 * 60_000)
        XCTAssertEqual(at("resets in 40 minutes"), now + 40 * 60_000)
        XCTAssertNil(at("resets 3 times"))
        XCTAssertNil(at("You've hit your usage limit."))
    }

    private func limits(_ windows: [JSONValue]) -> ProviderLimits? {
        ProviderLimits.from(["providerId": "p", "windows": .array(windows)])
    }

    func testFallsBackToTheSpentWindows() {
        let l = limits([
            ["id": "a", "label": "a", "scope": "session", "usedPercent": 100, "status": "rate_limited", "resetAt": .int(now + 3_600_000)],
            ["id": "b", "label": "b", "scope": "session", "usedPercent": 40, "status": "allowed", "resetAt": .int(now + 9_000_000)],
            ["id": "c", "label": "c", "scope": "session", "usedPercent": 100, "status": "allowed", "resetAt": .int(now + 7_200_000)],
        ])
        XCTAssertEqual(l?.windows.count, 3)
        XCTAssertEqual(UsageLimit.resetAt("You've hit your usage limit.", limits: l, now: now), now + 7_200_000)
        XCTAssertEqual(UsageLimit.resetAt("Session limit reached ∙ resets 3pm (Asia/Tokyo)", limits: l, now: now), utc(2026, 11, 15, 6))
        XCTAssertNil(UsageLimit.resetAt("terminated", limits: l, now: now))
        XCTAssertNil(UsageLimit.resetAt("You've hit your usage limit.", limits: nil, now: now))
    }

    private func session(_ extra: [String: JSONValue], last: JSONValue = ["id": "a1", "role": "assistant", "content": "Half"]) -> Session {
        var o: [String: JSONValue] = ["id": "s", "title": "T", "messages": [["id": "u1", "role": "user", "content": "Go"], last]]
        o.merge(extra) { $1 }
        return Session.from(.object(o))!
    }

    func testALimitSaysWhenItResets() {
        let s = session(["turnFailure": ["message": "You've hit your 5-hour limit · resets 7:50pm (Asia/Tokyo) · out of usage credits", "afterMessageId": "a1"]])
        let stopped = s.stoppedReply(now: now)
        XCTAssertEqual(stopped?.kind, .limit)
        XCTAssertEqual(stopped?.resetAt, utc(2026, 11, 15, 10, 50))
        XCTAssertEqual(stopped?.continues, false)
    }

    func testOpenedAfterTheReset() {
        // Said at 10:00 Tokyo; opened at 20:30, after the 19:50 it named.
        let s = session(["turnFailure": ["message": "You've hit your 5-hour limit · resets 7:50pm (Asia/Tokyo)", "afterMessageId": "a1"]],
                        last: ["id": "a1", "role": "assistant", "content": "Half", "createdAt": .int(now)])
        let later = s.stoppedReply(now: utc(2026, 11, 15, 11, 30))
        XCTAssertEqual(later?.hasReset, true)
        XCTAssertNil(later?.resetAt)
        XCTAssertEqual(s.stoppedReply(now: now + 60_000)?.hasReset, false)
    }

    func testTheSavedCopyKeepsTheReason() {
        let f = TurnFailure(message: "terminated", afterMessageId: "a1", continueAt: 5)
        XCTAssertEqual(TurnFailure.from(f.json), f)
    }

    func testTheKindsOfStop() {
        XCTAssertEqual(session(["turnFailure": ["message": "terminated", "afterMessageId": "a1"]]).stoppedReply(now: now)?.kind, .failed)
        let paused = session(["turnFailure": ["message": "Stopped", "afterMessageId": "a1"]]).stoppedReply(now: now)
        XCTAssertEqual(paused?.kind, .paused)
        XCTAssertEqual(paused?.continues, true)
        let cut: JSONValue = ["id": "a1", "role": "assistant", "content": "Half", "interrupted": true]
        XCTAssertEqual(session([:], last: cut).stoppedReply(now: now)?.kind, .interrupted)
        XCTAssertNil(session(["turnFailure": .null], last: cut).stoppedReply(now: now), "dismissed on the computer")
    }

    func testAReplyStoppedBeforeItWroteAnything() {
        let s = Session.from(["id": "s", "title": "T", "messages": [["id": "u1", "role": "user", "content": "Go"]],
                              "turnFailure": ["message": "Stopped", "afterMessageId": "u1"]])!
        XCTAssertEqual(s.stoppedReply(now: now)?.nothingWritten, true)
    }

    func testAWatchsWakeUpIsNotThePersonsToEdit() {
        func prompt(_ text: String) -> String? {
            Session.from(["id": "s", "title": "T", "messages": [["id": "u1", "role": "user", "content": .string(text)]]])?.promptToEdit?.id
        }
        XCTAssertEqual(prompt("Go"), "u1")
        XCTAssertNil(prompt("[Agent watch w1]\nThe PR merged"))
        XCTAssertEqual(prompt("[Agent watch w1] is broken"), "u1")
    }

    private func options(_ s: Session) -> [JSONValue] { BegunTurns.options(s, providerId: "p", modelId: "m") }

    func testChangesCountFromWhatTheTurnWasSentWith() {
        let before = session([:])
        let next: [String: JSONValue] = ["messages": [["id": "u2", "role": "user", "content": "Next"]]]
        let after = session(next.merging(["effort": "high"]) { $1 }), plain = session(next)
        var turns = BegunTurns()
        turns.sending("s", before, options(before))
        turns.read("s", before, options(before), live: true) // The computer hasn't listed the prompt yet.
        XCTAssertFalse(turns.changed("s", before, options(before)))
        turns.read("s", after, options(after), live: true)
        XCTAssertTrue(turns.changed("s", after, options(after)), "changed while it ran")
        XCTAssertFalse(turns.changed("s", plain, options(plain)), "changed back")
        turns.resuming("s", after, options(after))
        XCTAssertFalse(turns.changed("s", after, options(after)), "continued with them")
    }

    func testATurnBegunElsewhereCountsFromWhenItWasFirstSeen() {
        let s = session(["disabledTools": ["a", "b"], "offline": false]), low = session(["disabledTools": ["a", "b"], "effort": "low"])
        var turns = BegunTurns()
        turns.read("s", s, options(s), live: false)
        XCTAssertFalse(turns.changed("s", low, options(low)), "a finished chat has nothing to compare")
        turns.read("s", s, options(s), live: true)
        turns.read("s", low, options(low), live: true)
        XCTAssertTrue(turns.changed("s", low, options(low)))
        // Unset, off, empty and a list's order are not changes; neither is a tool allowed while it ran.
        let same = session(["disabledTools": ["b", "a"], "disabledMcpServers": [], "allowedMcpTools": ["mcp__x__y"]])
        XCTAssertFalse(turns.changed("s", same, options(same)))
    }

    func testNothingToSayOnceTheChatMovedOn() {
        XCTAssertNil(session([:]).stoppedReply(now: now))
        XCTAssertNil(session(["turnFailure": ["message": "terminated", "afterMessageId": "u1"]]).stoppedReply(now: now))
        XCTAssertNil(session(["turnFailure": ["message": "terminated", "afterMessageId": "a1"], "activeRun": ["startedAt": 1]]).stoppedReply(now: now))
    }
}
