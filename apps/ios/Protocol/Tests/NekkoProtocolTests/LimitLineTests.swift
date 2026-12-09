import XCTest
@testable import NekkoProtocol

final class LimitLineTests: XCTestCase {
    private func limits(_ windows: [(String, Double, String)]) -> ProviderLimits? {
        let list: [JSONValue] = windows.map { w in
            .object(["id": .string(w.0), "label": .string(w.0), "usedPercent": .double(w.1), "status": .string(w.2)])
        }
        return ProviderLimits.from(.object(["windows": .array(list)]))
    }

    func testNoWindowsMeansNoLine() {
        XCTAssertNil(LimitLine.tightest(nil))
        XCTAssertNil(LimitLine.tightest(limits([])))
    }

    func testTheTightestWindowWins() {
        let line = LimitLine.tightest(limits([("5-hour", 34, "allowed"), ("Weekly", 61, "allowed")]))
        XCTAssertEqual(line?.window.id, "Weekly")
        XCTAssertEqual(line?.percent, 61)
        XCTAssertEqual(line?.level, .quiet)
    }

    func testALimitedWindowWinsOverAFullerOne() {
        let line = LimitLine.tightest(limits([("5-hour", 99, "allowed"), ("Weekly", 40, "rate_limited")]))
        XCTAssertEqual(line?.window.id, "Weekly")
        XCTAssertEqual(line?.level, .reached)
    }

    func testOnlyTheSelectedModelsWindowsCompeteWithAccountWindows() {
        let account = ProviderLimits.Window(id: "week", label: "7-day", usedPercent: 30, resetAt: 123, status: "allowed")
        let astra = ProviderLimits.Window(id: "astra", label: "5-hour", usedPercent: 61, resetAt: 456, status: "allowed",
                                          scope: "model", modelFamily: "Astra")
        let sol = ProviderLimits.Window(id: "sol", label: "30-day", usedPercent: 0, resetAt: 789, status: "rate_limited",
                                        scope: "model", modelFamily: "sol")
        let unknown = ProviderLimits.Window(id: "unknown", label: "Unknown", usedPercent: 100, resetAt: nil, status: "rate_limited",
                                            scope: "model", modelFamily: "")
        let limits = ProviderLimits(planType: nil, windows: [account, astra, sol, unknown], updatedAt: nil)
        XCTAssertEqual(LimitLine.tightest(limits, modelId: "gpt-6.2-astra")?.window, astra)
        XCTAssertEqual(LimitLine.tightest(limits, modelId: "gpt-6.2-sol")?.window, sol)
        XCTAssertEqual(LimitLine.tightest(limits, modelId: "other")?.window, account)
        XCTAssertEqual(LimitLine.tightest(limits, modelId: autoModelId)?.window, account)
        XCTAssertEqual(LimitLine.tightest(limits)?.window, account)
        XCTAssertNil(LimitLine.tightest(ProviderLimits(planType: nil, windows: [sol], updatedAt: nil), modelId: "gpt-6.2-astra"))
    }

    func testLevels() {
        XCTAssertEqual(LimitLine.tightest(limits([("a", 74.4, "allowed")]))?.level, .quiet)
        XCTAssertEqual(LimitLine.tightest(limits([("a", 75, "allowed")]))?.level, .near)
        XCTAssertEqual(LimitLine.tightest(limits([("a", 20, "warning")]))?.level, .near)
        XCTAssertEqual(LimitLine.tightest(limits([("a", 100, "allowed")]))?.level, .reached)
    }
}
