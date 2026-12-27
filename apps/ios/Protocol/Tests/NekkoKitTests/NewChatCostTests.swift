import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

@MainActor
final class NewChatCostTests: XCTestCase {
    /// `NEKKO_COST=1 swift test -c release -Xswiftc -enable-testing --filter NewChatCostTests`
    func testCosts() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["NEKKO_COST"] != nil)
        let helper = FleetTests()
        let s = helper.makeStore()
        s.load()
        for room in ["aaaa", "bbbb", "cccc"] {
            _ = try await s.pair(helper.link(room))
            let c = try XCTUnwrap(helper.connections.last)
            let rows: [JSONValue] = (0..<1500).map { i in
                ["id": .string("\(room)-\(i)"), "title": .string("Chat \(i) on \(room)"), "updatedAt": .int(Int64(i)), "providerId": "p", "modelId": .string("m\(i % 12)"),
                 "firstUserText": "Please look at this", "lastReplyText": "Done, and here is what changed", "exchangeCount": 3]
            }
            c.replies[Channels.sessionsSummaries] = { _ in .array(rows) }
            c.online()
            await helper.settle()
        }
        XCTAssertEqual(s.chats(on: nil).count, 4500)
        func time(_ name: String, _ n: Int = 20, _ f: () -> Void) {
            let clock = ContinuousClock()
            let all = (0..<n).map { _ in clock.measure(f) }.sorted()
            print("COST \(name): median \(all[n / 2]) worst \(all[n - 1])")
        }
        time("combined list") { _ = s.chats(on: nil) }
        time("activity") { _ = s.activity(on: nil) }
        let chats = s.chats(on: nil)
        time("chats that need you, activity read per chat", 3) { _ = s.chats(on: nil).filter { s.activity(on: nil)[$0.id] == .needsYou } }
        time("owner of every chat", 3) { for c in chats { _ = s.computerId(ofChat: c.id) } }
        for by in ChatListView.GroupBy.allCases {
            var view = ChatListView.standard
            view.groupBy = by
            let sources = s.computers.map { ChatSource(id: $0.id, name: $0.name) }
            time("groups by \(by)", 3) { _ = ChatSections.make(chats, folders: [], view: view, activity: [:], sources: sources, sourceOf: { s.computerId(ofChat: $0.id) }, now: 1_800_000_000_000) }
        }
        let catalog = (0..<400).map { ModelInfo(id: "vendor\($0 % 40)/some-model-\($0)-instruct", providerId: "p", name: "Vendor: Some Model \($0) Instruct", loaded: false) }
        time("400 models, folded and curated", 5) { _ = ModelSnapshots.fold(catalog.map(\.id)); _ = ModelCuration.curate(catalog) }
        time("recent models") { _ = ModelCuration.recent(s.summaries) }
        let listed: JSONValue = .array((0..<1500).map { i in
            ["id": .string("x-\(i)"), "title": .string("Chat \(i)"), "updatedAt": .int(Int64(i)), "providerId": "p", "modelId": .string("m\(i % 12)"),
             "firstUserText": "Please look at this", "lastReplyText": "Done, and here is what changed", "exchangeCount": 3, "prUrls": ["https://github.com/a/b/pull/1"]]
        })
        time("one computer's list, parsed") { _ = SessionSummary.visible(listed); _ = SessionSummary.subagents(listed); _ = SessionSummary.list(listed) }
        let photo = "data:image/jpeg;base64," + String(repeating: "Ab3/", count: 200_000)
        let draft = Draft(text: "Hello there", images: [photo, photo])
        let value: JSONValue = .object(["v": 1, "drafts": .object(["new": draft.json])])
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("nekko-cost.json")
        time("draft with two photos, encode and write") { try! JSONEncoder().encode(value).write(to: url, options: .atomic) }
        try? FileManager.default.removeItem(at: url)
    }
}
