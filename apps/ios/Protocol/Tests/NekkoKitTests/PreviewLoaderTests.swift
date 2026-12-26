import XCTest
@testable import NekkoKit
import NekkoProtocol

private final class ThumbnailResult { var value = 0 }

@MainActor
final class PreviewLoaderTests: XCTestCase {
    /// How many loads run at once, and the most that ever did.
    @MainActor final class Gauge {
        var running = 0
        var peak = 0
    }

    final class Calls: @unchecked Sendable {
        var requests: [PreviewRequest] = []
    }

    func testReadsOnceAndReloadsOnRequest() async throws {
        let calls = Calls()
        let loader = PreviewLoader(read: { r in
            calls.requests.append(r)
            return try JSONValue.parse(#"{"path":"/p/index.html","mime":"text/html","size":4,"kind":"text","content":"<b>","truncated":false}"#)
        })
        let a = try await loader.artifact("s1", "/p/index.html")
        XCTAssertEqual(a.mime, "text/html")
        XCTAssertEqual(a.charset, "utf-8")
        XCTAssertEqual(String(data: a.data, encoding: .utf8), "<b>")
        _ = try await loader.artifact("s1", "/p/index.html")
        XCTAssertEqual(calls.requests.count, 1, "the card's thumbnail and the window share one read")
        XCTAssertNotNil(loader.cached(artifact: "s1", "/p/index.html"))
        _ = try await loader.artifact("s1", "/p/index.html", reload: true)
        XCTAssertEqual(calls.requests.count, 2)
        _ = try await loader.artifact("s2", "/p/index.html")
        XCTAssertEqual(calls.requests.count, 3, "cached per chat")
        loader.forget("s1")
        XCTAssertNil(loader.cached(artifact: "s1", "/p/index.html"))
        XCTAssertNotNil(loader.cached(artifact: "s2", "/p/index.html"))
    }

    func testReadsTheSyncedCopyWhileTheComputerIsAwayAndTheLiveFileOnceItIsBack() async throws {
        final class Link: @unchecked Sendable { var up = false }
        let link = Link()
        let loader = PreviewLoader(read: { _ in
            guard link.up else { throw RelayError("Your computer is offline.") }
            return try JSONValue.parse(#"{"path":"/p/a.html","mime":"text/html","size":4,"kind":"text","content":"live","truncated":false}"#)
        })
        loader.synced = { $0 == "/p/a.html" ? Data("copy".utf8) : nil }
        let copy = try await loader.artifact("s1", "/p/a.html")
        XCTAssertEqual(String(data: copy.data, encoding: .utf8), "copy")
        XCTAssertEqual(copy.mime, "text/html")
        XCTAssertEqual(copy.charset, "utf-8")
        do {
            _ = try await loader.artifact("s1", "/p/other.html")
            XCTFail("a file with no copy still says why")
        } catch { XCTAssertEqual((error as? RelayError)?.message, "Your computer is offline.") }
        link.up = true
        let live = try await loader.artifact("s1", "/p/a.html")
        XCTAssertEqual(String(data: live.data, encoding: .utf8), "live", "the copy is not kept over the computer's file")
    }

    func testOnlyTheChatsOwnComputerLendsACopy() {
        func entry(_ device: String, _ name: String, thumbOnly: Bool = false) -> LibraryEntry {
            LibraryEntry(id: device, deviceId: device, device: name, path: "/p/a.html", title: "", kind: "design", chat: "",
                         modifiedAt: 1, size: 1, thumbOnly: thumbOnly, hasThumb: false, fileName: "a.html")
        }
        let entries = [entry("d1", "Laptop"), entry("d2", "Studio")]
        func own(_ id: String, _ name: String, _ list: [LibraryEntry]) -> String? {
            LibraryMatch.ownCopy(for: "/p/a.html", in: list, computerId: id, computerName: name)?.id
        }
        XCTAssertEqual(own(Computer.accountPrefix + "d2", "Renamed", entries), "d2")
        XCTAssertEqual(own("paired", "laptop", entries), "d1")
        XCTAssertNil(own("paired", "Desk", entries))
        XCTAssertNil(own("d1", "Laptop", [entry("d1", "Laptop", thumbOnly: true)]))
    }

    func testFetchesLoopbackPagesAndRefusesRedirectsAway() async throws {
        let loader = PreviewLoader(read: { r in
            let url = r.args[1].string ?? ""
            if url.hasSuffix("/moved") { return try JSONValue.parse(#"{"status":302,"contentType":"","base64":""}"#) }
            return try JSONValue.parse(#"{"url":"x","status":200,"contentType":"text/css; charset=utf-8","base64":"Yg=="}"#)
        })
        let css = try await loader.fetch("s1", try XCTUnwrap(URL(string: "http://localhost:5173/a.css")))
        XCTAssertEqual(css.mime, "text/css")
        XCTAssertEqual(css.charset, "utf-8")
        XCTAssertEqual(css.status, 200)
        do {
            _ = try await loader.fetch("s1", try XCTUnwrap(URL(string: "http://localhost:5173/moved")))
            XCTFail("a redirect away is not followed")
        } catch {}
    }

    func testTruncatedFilesAndErrorsSayWhy() async throws {
        let loader = PreviewLoader(read: { r in
            if r.channel == PreviewRequest.fetchChannel { throw RelayError("unreachable: nothing is listening on 5173", fromComputer: true) }
            return try JSONValue.parse(#"{"path":"/a.pdf","mime":"application/pdf","size":12000000,"kind":"binary","truncated":true}"#)
        })
        do {
            _ = try await loader.artifact("s1", "/a.pdf")
            XCTFail()
        } catch {
            XCTAssertEqual(PreviewLoader.message(error, loopback: false), "Too large to open on a phone (12 MB).")
        }
        do {
            _ = try await loader.fetch("s1", try XCTUnwrap(URL(string: "http://localhost:5173/")))
            XCTFail()
        } catch {
            XCTAssertEqual(PreviewLoader.message(error, loopback: true), "The preview server on your computer isn’t running.")
        }
    }

    func testALargeTextFileComesCut() async throws {
        let loader = PreviewLoader(read: { _ in
            try JSONValue.parse(#"{"path":"/big.txt","mime":"text/plain","size":3000000,"kind":"text","content":"start","truncated":true}"#)
        })
        let body = try await loader.artifact("s", "/big.txt")
        XCTAssertTrue(body.truncated)
        XCTAssertEqual(body.size, 3_000_000)
        XCTAssertEqual(String(data: body.data, encoding: .utf8), "start")
    }

    func testTheCacheKeepsToItsLimit() async throws {
        let loader = PreviewLoader(read: { r in
            .object(["path": r.args[1], "mime": "text/plain", "kind": "text", "content": .string(String(repeating: "x", count: 600))])
        }, byteLimit: 1000)
        _ = try await loader.artifact("s", "/a.txt")
        _ = try await loader.artifact("s", "/b.txt")
        XCTAssertNil(loader.cached(artifact: "s", "/a.txt"), "the oldest is dropped")
        XCTAssertNotNil(loader.cached(artifact: "s", "/b.txt"))
    }

    func testThumbnailSlotKeepsNonSendableResultOnMainActor() async {
        let loader = PreviewLoader(read: { _ in .null }, thumbnailSlots: 1)
        let value = ThumbnailResult()
        let result = await loader.withThumbnailSlot {
            MainActor.assertIsolated()
            await Task.yield()
            return value
        }
        XCTAssertTrue(result === value)
    }

    func testThumbnailSlotIsReleasedAfterThrowing() async {
        let loader = PreviewLoader(read: { _ in .null }, thumbnailSlots: 1)
        do {
            try await loader.withThumbnailSlot { throw RelayError("read failed") }
            XCTFail("expected the read error")
        } catch {
            let result = await loader.withThumbnailSlot { 42 }
            XCTAssertEqual(result, 42)
        }
    }

    func testThumbnailSlotsLimitConcurrentLoads() async {
        let loader = PreviewLoader(read: { _ in .null }, thumbnailSlots: 2)
        let gauge = Gauge()
        // Five main-actor tasks at once, awaited together.
        let loads = (0..<5).map { _ in
            Task {
                await loader.withThumbnailSlot {
                    gauge.running += 1
                    gauge.peak = max(gauge.peak, gauge.running)
                    await Task.yield()
                    try? await Task.sleep(nanoseconds: 5_000_000)
                    gauge.running -= 1
                }
            }
        }
        for load in loads { await load.value }
        XCTAssertEqual(gauge.peak, 2)
        XCTAssertEqual(gauge.running, 0)
    }

    func testPresenceOfANamedFile() async {
        func loader(_ answer: @escaping @Sendable () throws -> JSONValue) -> PreviewLoader { PreviewLoader(read: { _ in try answer() }) }
        let there = loader { try JSONValue.parse(#"{"path":"/a.svg","mime":"image/svg+xml","size":3,"kind":"text","content":"<s>","truncated":false}"#) }
        let present = await there.presence(artifact: "s", "/a.svg")
        XCTAssertEqual(present, .present)
        let gone = loader { throw RelayError("not-found: no such file", fromComputer: true) }
        let missing = await gone.presence(artifact: "s", "/a.svg")
        XCTAssertEqual(missing, .missing)
        let folder = loader { throw RelayError("not-a-file: that is a folder", fromComputer: true) }
        let isFolder = await folder.presence(artifact: "s", "/a.svg")
        XCTAssertEqual(isFolder, .missing)
        let big = loader { try JSONValue.parse(#"{"path":"/a.pdf","mime":"application/pdf","size":12000000,"kind":"binary","truncated":true}"#) }
        let tooBig = await big.presence(artifact: "s", "/a.pdf")
        XCTAssertEqual(tooBig, .present, "too large for a phone is still there")
        // A refusal, a lost chat or no answer says nothing about the file.
        for (message, fromComputer) in [("not-linked: this file was not linked in this chat", true), ("not-found: chat gone", true),
                                        ("Not allowed from a paired phone (channel-denied): x", true), ("not-found: offline", false)] {
            let other = loader { throw RelayError(message, fromComputer: fromComputer) }
            let state = await other.presence(artifact: "s", "/a.svg")
            XCTAssertEqual(state, .unknown, message)
        }
    }
}
