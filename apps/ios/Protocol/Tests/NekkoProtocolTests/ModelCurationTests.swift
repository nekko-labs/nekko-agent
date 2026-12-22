import XCTest
@testable import NekkoProtocol

/// The cases of packages/shared/src/model-curation.test.ts, so the phone lists what the desktop lists.
final class ModelCurationTests: XCTestCase {
    private func models(_ ids: String...) -> [ModelInfo] { ids.map { ModelInfo(id: $0, providerId: "p", name: $0, loaded: false) } }

    func testTheNewestClaudeOfEachFamilyLeads() {
        let c = ModelCuration.curate(models("opus", "anthropic/claude-opus-5.9", "us.anthropic.claude-opus-5-10-v1:0", "claude-haiku-4-5",
                                            "claude-haiku-5-5-20261001", "claude-sonnet-5-5", "claude-fable-5-2"))
        XCTAssertEqual(c.featured.map(\.id), ["claude-fable-5-2", "us.anthropic.claude-opus-5-10-v1:0", "claude-sonnet-5-5", "claude-haiku-5-5-20261001"])
        XCTAssertEqual(c.more.map(\.id), ["anthropic/claude-opus-5.9", "opus", "claude-haiku-4-5"])
    }

    func testGeminiTiersNotPreviewsOfTheSameVersion() {
        let c = ModelCuration.curate(models("gemini-3-pro", "models/gemini-4-hydrogen-preview", "google/gemini-4-hydrogen", "google/gemini-4-neon", "gemini-4.2-neon", "gemini-4-carbon"))
        XCTAssertEqual(c.featured.map(\.id), ["google/gemini-4-hydrogen", "gemini-4.2-neon", "gemini-4-carbon"])
    }

    func testLocalQwenByGenerationThenSize() {
        let all = models("qwen3.9:72b", "qwen3.10:14b", "vision/unsloth_Qwen4-35B-A3B-GGUF/Qwen4-35B-A3B-Q4_K_M", "qwen4:8b", "qwen4-35b-q8", "qwen2.5:110b")
        let c = ModelCuration.curate(all, local: true)
        XCTAssertEqual(c.featured, [all[2], all[3]])
        XCTAssertEqual(c.more, [all[4], all[1], all[0], all[5]])
    }

    func testKeptIdsStayAndLongCatalogsFold() {
        let c = ModelCuration.curate(models("claude-haiku-4-5", "claude-haiku-5-5", "claude-fable-5-2", "whisper-large", "custom", "claude-sonnet-4-6"),
                                     keep: ["claude-haiku-4-5", "custom"])
        XCTAssertEqual(c.featured.map(\.id), ["claude-fable-5-2", "claude-sonnet-4-6", "claude-haiku-5-5", "claude-haiku-4-5", "custom"])
        XCTAssertEqual(c.more.map(\.id), ["whisper-large"])
        let plain = ModelCuration.curate(models("a", "b", "c", "d", "e", "f"))
        XCTAssertEqual(plain.featured.map(\.id), ["a", "b", "c", "d"])
        XCTAssertEqual(plain.more.map(\.id), ["e", "f"])
    }

    func testRecentModelsNewestFirstEachOnce() {
        func chat(_ id: String, _ provider: String?, _ model: String?, _ at: Int64) -> JSONValue {
            var o: [String: JSONValue] = ["id": .string(id), "title": "t", "updatedAt": .int(at)]
            if let provider { o["providerId"] = .string(provider) }
            if let model { o["modelId"] = .string(model) }
            return .object(o)
        }
        let chats = SessionSummary.list(.array([chat("1", "p", "old", 1), chat("2", "p", "new", 5), chat("3", "p", "old", 3), chat("4", nil, "x", 9)]))
        XCTAssertEqual(ModelCuration.recent(chats), ["p::new", "p::old"])
    }
}
