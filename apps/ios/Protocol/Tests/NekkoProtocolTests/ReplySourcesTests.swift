import XCTest
@testable import NekkoProtocol

final class ReplySourcesTests: XCTestCase {
    private let search = #"Web search results for query: "h200"\n\nLinks: [{"title":"NEAR AI  Cloud","url":"https://cloud.near.ai/pricing#gpu"},{"title":"H200","url":"https://www.llm24.net/h200"}]\n\nSummary"#
        .replacingOccurrences(of: "\\n", with: "\n")

    func testAFetchNamesItsPage() {
        XCTAssertEqual(ReplySources.of(name: "fetch_url", input: ["url": .string("https://www.amcompute.com")]),
                       [ReplySource(url: "https://www.amcompute.com/", host: "amcompute.com")])
        XCTAssertEqual(ReplySources.of(name: "fetch_url", input: ["url": .string("file:///etc/hosts")]), [])
        XCTAssertEqual(ReplySources.of(name: "read_file", input: ["url": .string("https://a.dev")]), [])
    }

    func testASearchNamesItsResultsWithTitles() {
        let found = ReplySources.of(name: "web_search", input: [:], output: search)
        XCTAssertEqual(found.map(\.host), ["cloud.near.ai", "llm24.net"])
        XCTAssertEqual(found.first?.title, "NEAR AI Cloud")
        XCTAssertEqual(found.first?.url, "https://cloud.near.ai/pricing")
    }

    func testASearchWithoutJSONFallsBackToLinksInTheText() {
        let found = ReplySources.of(name: "web_search", input: [:], output: "See [Docs](https://docs.a.dev/x) and https://b.dev/y.")
        XCTAssertEqual(found.map(\.url), ["https://docs.a.dev/x", "https://b.dev/y"])
        XCTAssertEqual(found.first?.title, "Docs")
    }

    func testEachTurnsSourcesGoOnItsLastReply() {
        let tool = { (id: String, name: String, input: [String: JSONValue], output: String?, status: ToolStatus) in
            Block.tool(id: id, name: name, label: name, status: status, output: output, input: input)
        }
        let reply = { (id: String, text: String) in Block.assistant(id: id, text: text, reasoning: nil, streaming: false, interrupted: false) }
        let map = ReplySources.byReply([
            .user(id: "u1", text: "Who rents H200s?", at: nil, images: 0),
            reply("a0", "Looking."),
            tool("s", "web_search", [:], search, .ok),
            tool("f", "fetch_url", ["url": .string("https://cloud.near.ai/pricing")], "page", .ok),
            tool("bad", "web_search", [:], "Links: [{\"url\":\"https://nope.dev\"}]", .error),
            reply("a1", "NEAR AI Cloud rents them."),
            .user(id: "u2", text: "Thanks", at: nil, images: 0),
            reply("a2", "Any time."),
        ])
        XCTAssertEqual(Array(map.keys), ["a1"])
        XCTAssertEqual(map["a1"]?.map(\.host), ["cloud.near.ai", "llm24.net"])
    }

    func testHostileOutputStaysFast() {
        let hostile = [String(repeating: "Links:[", count: 20_000), String(repeating: "[!](http://", count: 20_000),
                       "https://a.dev/" + String(repeating: "!", count: 50_000)]
        let start = Date()
        for out in hostile { _ = ReplySources.of(name: "web_search", input: [:], output: out) }
        XCTAssertLessThan(Date().timeIntervalSince(start), 2)
    }
}
