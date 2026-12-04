import XCTest
@testable import NekkoProtocol

/// The composer's context ring and breakdown, as the desktop's `ContextGauge` works them out.
final class ContextReadingTests: XCTestCase {
    private let usage = ContextUsage(usedTokens: 11_200, contextWindow: 128_000, sources: [
        .init(source: "system", tokens: 7200), .init(source: "guideline", tokens: 2800), .init(source: "memory", tokens: 1200),
    ])

    func testCountsAsTheDesktopWritesThem() {
        XCTAssertEqual(MonitorFormat.contextTokens(950), "950")
        XCTAssertEqual(MonitorFormat.contextTokens(1500), "1.5k")
        XCTAssertEqual(MonitorFormat.contextTokens(1250), "1.3k")
        XCTAssertEqual(MonitorFormat.contextTokens(12_400), "12k")
        XCTAssertEqual(MonitorFormat.contextTokens(200_000), "200k")
        XCTAssertEqual(MonitorFormat.contextTokens(1_000_000), "1m")
        XCTAssertEqual(MonitorFormat.contextTokens(1_250_000), "1.3m")
    }

    func testGuessedWindowGetsATilde() throws {
        let guessed = try XCTUnwrap(ContextReading(usage: usage))
        XCTAssertEqual(guessed.provenance, .estimated)
        XCTAssertEqual(guessed.count, "11k / ~128k")
        let catalog = try XCTUnwrap(ContextReading(usage: usage, catalogWindow: 200_000))
        XCTAssertEqual(catalog.provenance, .catalog)
        XCTAssertEqual(catalog.window, 200_000, "the catalog's window beats the computer's guess")
        XCTAssertEqual(catalog.count, "11k / 200k")
        XCTAssertNil(ContextReading(usage: nil), "nothing to count yet")
    }

    func testTonesFollowFillTone() throws {
        func tone(_ used: Int64) -> MonitorTone? { ContextReading(usage: ContextUsage(usedTokens: used, contextWindow: 100))?.tone }
        XCTAssertEqual(tone(59), .ok)
        XCTAssertEqual(tone(60), .warn)
        XCTAssertEqual(tone(84), .warn)
        XCTAssertEqual(tone(85), .hot)
    }

    func testRowsFreeSpaceAndTotalCountTheDraftAndReply() throws {
        let r = try XCTUnwrap(ContextReading(usage: usage, catalogWindow: 200_000, live: 50, draft: 1200))
        XCTAssertEqual(r.used, 12_450)
        XCTAssertEqual(r.rows.map(\.source), ["system", "guideline", "draft", "memory", "reply"], "biggest first, ties by name")
        XCTAssertEqual(r.free, 187_550)
        XCTAssertEqual(r.percent(7200), "3.6")
        XCTAssertEqual(r.percent(50), "<0.1")
        XCTAssertEqual(r.percentUsed, 6)
    }

    func testClaudeCodeFigureReplacesTheSources() throws {
        let r = try XCTUnwrap(ContextReading(usage: usage, reported: (used: 42_000, window: 1_000_000)))
        XCTAssertEqual(r.rows.map(\.source), ["claude-code"])
        XCTAssertEqual(r.used, 42_000)
        XCTAssertEqual(r.provenance, .claudeCode(windowReported: true))
        XCTAssertEqual(r.count, "42k / 1m")
        let noWindow = try XCTUnwrap(ContextReading(usage: nil, reported: (used: 42_000, window: nil)))
        XCTAssertNil(noWindow.window)
        XCTAssertEqual(noWindow.count, "42k")
    }

    func testDraftTokensAsTheDesktopEstimates() {
        XCTAssertEqual(ContextReading.draftTokens("   "), 0)
        XCTAssertEqual(ContextReading.draftTokens("abcde"), 2)
    }

    func testSessionKeepsClaudeCodesFigureOnlyForItsModel() throws {
        let same = try XCTUnwrap(Session.from(try JSONValue.parse(#"{"id":"a","modelId":"opus","claudeCodeContext":{"modelId":"opus","used":42000,"window":200000}}"#)))
        XCTAssertEqual(same.claudeCodeUsed, 42000)
        XCTAssertEqual(same.claudeCodeWindow, 200000)
        let other = try XCTUnwrap(Session.from(try JSONValue.parse(#"{"id":"a","modelId":"sonnet","claudeCodeContext":{"modelId":"opus","used":42000}}"#)))
        XCTAssertNil(other.claudeCodeUsed)
    }
}
