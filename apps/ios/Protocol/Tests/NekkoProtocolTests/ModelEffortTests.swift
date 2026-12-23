import XCTest
@testable import NekkoProtocol

/// The same cases as `modelEffortLevels` in packages/shared/src/model-capabilities.test.ts.
final class ModelEffortTests: XCTestCase {
    func testPublishedEffortComesFromTheProvider() throws {
        let value: JSONValue = .array([
            .object(["id": .string("same"), "providerId": .string("a"), "effort": .object([
                "levels": .array(["xhigh", "normal", "low", "unknown", "xhigh"].map { .object(["effort": .string($0)]) }),
                "default": .string("low")
            ])]),
            .object(["id": .string("same"), "providerId": .string("b"), "effort": .object(["levels": .array([])])]),
            .object(["id": .string("claude-opus-5-5")])
        ])
        let models = ModelInfo.list(value)
        let published = try XCTUnwrap(models[0].effort)
        XCTAssertEqual(published.levels, [.xhigh, .low])
        XCTAssertEqual(published.default, .low)
        XCTAssertEqual(models[1].effort?.levels, [])
        XCTAssertNil(models[2].effort)
        XCTAssertTrue(Effort.levels(for: models[2].id).isEmpty)
        XCTAssertEqual(Effort.effective(.xhigh, for: "same", effort: published), .xhigh)
        XCTAssertEqual(Effort.effective(.normal, for: "same", effort: published), .low)
        XCTAssertEqual(Effort.effective(.high, for: "same", effort: ModelEffort(levels: [.low])), .normal)
        for id in ["claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"] {
            XCTAssertEqual(Effort.effective(.normal, for: id), .medium, id)
        }
        for id in ["claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-2"] {
            XCTAssertEqual(Effort.effective(.normal, for: id), .high, id)
        }
        XCTAssertEqual(Effort.effective(.max, for: "gpt-5"), .max)
        XCTAssertEqual(Effort(rawValue: "normal"), .normal)
    }

    func testReadsComputerEffortWithoutExposingASettingsWrite() {
        XCTAssertEqual(PcSettings.from(.object(["effort": .string("xhigh")])).effort, .xhigh)
        XCTAssertNil(PcSettings.from(.object(["effort": .string("invalid")])).effort)
        XCTAssertNil(PcSettings.from(nil).effort)
        XCTAssertNil(PcSettings.patch(mode: .ask)["effort"])
    }

    func testReadsTheComputersDelegationStrategy() {
        XCTAssertEqual(PcSettings.from(.object(["orchestration": .object(["strategy": .string("solo")])])).orchestrationStrategy, "solo")
        XCTAssertNil(PcSettings.from(.object([:])).orchestrationStrategy, "a computer from before this says nothing")
    }

    func testOffersASubagentOnlyWhereDelegationCanRun() throws {
        let reply: [String: JSONValue] = ["id": "s", "messages": .array([.object(["id": "a", "role": "assistant", "content": "Done"])])]
        func chat(_ extra: [String: JSONValue] = [:]) throws -> Session { try XCTUnwrap(Session.from(.object(reply.merging(extra) { _, new in new }))) }
        XCTAssertTrue(try chat().canOfferSubagent(strategy: "balanced"))
        XCTAssertTrue(try chat().canOfferSubagent(strategy: nil))
        XCTAssertFalse(try chat().canOfferSubagent(strategy: "solo"))
        XCTAssertFalse(try chat(["messages": .array([.object(["id": "u", "role": "user", "content": "Hi"])])]).canOfferSubagent(strategy: nil), "needs a reply to follow up on")
        for extra: [String: JSONValue] in [["parentSessionId": "p"], ["incognito": true], ["offline": true], ["executionMode": "sandbox"],
                                           ["disabledTools": .array(["spawn_agent"])], ["chatType": "image"]] {
            XCTAssertFalse(try chat(extra).canOfferSubagent(strategy: nil), "\(extra)")
        }
    }

    func testAskingForASubagentKeepsTheMessageWhole() {
        XCTAssertEqual(Session.inSubagent("Fix the tests"), "Do this in a subagent, then report back:\n\nFix the tests")
    }
}
