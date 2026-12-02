import XCTest
@testable import NekkoProtocol

/// The shared plan fixture (packages/shared/fixtures/claude-plan-models.json), the same cases the
/// desktop (Vitest) and the Kotlin port run (#2465).
final class ClaudePlanTests: XCTestCase {
    private func fixture() throws -> JSONValue {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("packages/shared/fixtures/claude-plan-models.json")
        return try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: file))
    }

    func testCatalogIsTheDesktops() throws {
        let f = try fixture()
        XCTAssertEqual(f["staleDays"]?.double.map { Int($0) }, ClaudePlan.staleDays)
        let rules = try XCTUnwrap(f["rules"]?.array)
        XCTAssertEqual(rules.count, ClaudePlan.rules.count)
        for (want, got) in zip(rules, ClaudePlan.rules) {
            XCTAssertEqual(want.str("family"), got.family)
            XCTAssertEqual(want["models"]?.array?.compactMap(\.string), got.models)
            XCTAssertEqual(want["plans"]?.array?.compactMap(\.string), got.plans)
            XCTAssertEqual(want.str("access"), got.access.rawValue)
            XCTAssertEqual(want["capPercent"]?.double.map { Int($0) }, got.capPercent)
            XCTAssertEqual(want.str("from"), got.from)
            XCTAssertEqual(want.str("until"), got.until)
            XCTAssertEqual(want.str("source"), got.source)
            XCTAssertEqual(want.str("reviewedAt"), got.reviewedAt)
        }
    }

    func testCases() throws {
        let cases = try XCTUnwrap(fixture()["cases"]?.array)
        XCTAssertGreaterThanOrEqual(cases.count, 15)
        for c in cases {
            let name = c.str("name") ?? ""
            let model = try XCTUnwrap(c.str("modelId"))
            let now = try XCTUnwrap(c.str("now").flatMap(ClaudePlan.epochMs), name)
            let limits = ProviderLimits.from(c["limits"])
            XCTAssertEqual(ClaudePlan.note(modelId: model, plan: c.str("plan"), now: now)?.access, c.str("access"), name)
            XCTAssertEqual(ClaudePlan.notice(modelId: model, plan: c.str("plan"), limits: limits, now: now)?.kind, c.str("notice"), name)
            XCTAssertEqual(limits?.needsCredits(model) ?? false, c.flag("needsCredits"), name)
            XCTAssertEqual(ClaudePlan.rowState(modelId: model, plan: c.str("plan"), limits: limits, now: now).name, c.str("row"), name)
        }
    }

    func testNoticeCarriesWhatTheWordsNeed() {
        let now = ClaudePlan.epochMs("2026-11-20T00:00:00Z")!
        XCTAssertEqual(ClaudePlan.notice(modelId: "claude-fable-5-2", plan: " Pro ", limits: nil, now: now),
                       .planOnCredits(family: "Fable", plan: "Pro"))
        let warm = ProviderLimits(planType: nil, windows: [
            .init(id: "weekly-fable", label: "This week (Fable)", usedPercent: 85.4, resetAt: 0, status: "warning", scope: "model", modelFamily: "fable"),
        ], updatedAt: nil)
        XCTAssertEqual(ClaudePlan.notice(modelId: "claude-fable-5-2", plan: "max", limits: warm, now: now), .nearLimit(family: "Fable", percent: 85))
        XCTAssertEqual(ClaudePlan.note(modelId: "claude-fable-5-2", plan: "pro", now: ClaudePlan.epochMs("2026-11-12T12:00:00Z")!),
                       .included(until: ClaudePlan.epochMs("2026-11-17T07:59:59Z")))
        XCTAssertEqual(ClaudePlan.note(modelId: "claude-fable-5-2", plan: "max", now: now), .capped(percent: 50))
    }

    func testFamilyNeedsAClaudePrefix() {
        XCTAssertEqual(ClaudePlan.ruledFamily("claude-fable-5-2"), "fable")
        XCTAssertEqual(ClaudePlan.ruledFamily("anthropic/claude-fable-5-2"), "fable")
        XCTAssertEqual(ClaudePlan.ruledFamily("us.anthropic.claude-fable-5-2"), "fable")
        XCTAssertNil(ClaudePlan.ruledFamily("xclaude-fable-5"))
        XCTAssertNil(ClaudePlan.ruledFamily("claude-fables"))
        XCTAssertNil(ClaudePlan.ruledFamily("claude-opus-5-5"))
    }
}
