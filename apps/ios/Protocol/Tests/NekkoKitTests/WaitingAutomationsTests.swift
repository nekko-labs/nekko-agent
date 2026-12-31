import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Answering a waiting automation from the phone (#5806).
@MainActor
final class WaitingAutomationsTests: XCTestCase {
    private var reply: JSONValue = ["ok": true]
    private var list: JSONValue = []

    private func question(_ id: String = "r1", _ more: [String: JSONValue] = [:]) -> JSONValue {
        .object(["runId": .string(id), "workflowId": "w1", "name": "Send the invoice", "step": "Send it?", "hash": .string("h-" + id),
                 "text": "To Dana", "askedAt": 5, "expiresAt": 9, "files": [["name": "invoice.pdf", "size": 12]]].merging(more) { _, new in new })
    }

    private func makeStore() async throws -> (ComputersStore, SigningConnection) {
        var made: SigningConnection?
        let s = ComputersStore(
            store: MemoryStore(),
            makeConnection: { cfg in
                let c = SigningConnection(config: cfg)
                c.replies = [
                    Channels.automationsWaiting: { _ in self.list },
                    Channels.workflowAnswer: { _ in self.reply },
                    Channels.automationsFile: { _ in ["path": "invoice.pdf", "name": "invoice.pdf", "size": 4, "kind": "binary", "base64": "JVBERg=="] },
                ]
                made = c
                return c
            },
            deviceName: { "iPhone" }, deriveKey: { _, _ in Data(repeating: 7, count: 32) }, summariesDebounce: 0.01)
        s.changeSigner = SoftwareChangeSigner()
        s.load()
        try await s.pair(PairingLink(relayUrl: "wss://r", room: "a1b2c3d4e5f60718", key: "00112233445566778899aabbccddeeff", hostKey: testHostKey))
        let c = try XCTUnwrap(made)
        c.online()
        await settle()
        return (s, c)
    }

    private func settle() async {
        for _ in 0..<20 { await Task.yield() }
        try? await Task.sleep(nanoseconds: 30_000_000)
    }

    func testAnythingNotShownWholeOffersNoYes() throws {
        func block(_ more: [String: JSONValue]) throws -> WaitingAutomation.Block? { try XCTUnwrap(WaitingAutomation.from(question("r", more))).block }
        XCTAssertNil(try block([:]))
        XCTAssertEqual(try block(["blocked": "hidden"]), .hidden)
        XCTAssertEqual(try block(["blocked": "size"]), .size)
        XCTAssertEqual(try block(["blocked": "something new"]), .other)
        XCTAssertEqual(try block(["files": [["name": "a.pdf", "size": 1, "blocked": "size"]]]), .size)
        XCTAssertEqual(try block(["files": [["name": "app.zip", "size": 1]]]), .kind("app.zip"))
        XCTAssertEqual(try block(["files": [["size": 1]]]), .kind(""), "a file without a name is never skipped")
        XCTAssertEqual(try block(["files": .null]), .other)
        XCTAssertEqual(try block(["text": .null]), .other)
        XCTAssertNil(WaitingAutomation.from(question("r", ["hash": ""])), "nothing to answer to")
    }

    func testTheAnswerNamesTheQuestionAndCarriesOnlyAnAllowedChange() throws {
        let plain = try XCTUnwrap(WaitingAutomation.from(question()))
        XCTAssertEqual(plain.answer(yes: true, edited: "To Eve"), ["runId": "r1", "hash": "h-r1", "yes": true], "its text is not the phone's to change")
        let edits = try XCTUnwrap(WaitingAutomation.from(question("r1", ["editable": true])))
        XCTAssertEqual(edits.answer(yes: true, edited: "To Eve"), ["runId": "r1", "hash": "h-r1", "yes": true, "text": "To Eve"])
        XCTAssertEqual(edits.answer(yes: true, edited: "To Dana"), ["runId": "r1", "hash": "h-r1", "yes": true])
        XCTAssertEqual(edits.answer(yes: false, edited: "To Eve"), ["runId": "r1", "hash": "h-r1", "yes": false])
    }

    func testAnAnswerIsSignedAndSaysWhatBecameOfIt() async throws {
        list = [question()]
        let (s, c) = try await makeStore()
        let m = WaitingAutomationsModel(store: s)
        await m.load()
        let q = try XCTUnwrap(m.runs.first)
        list = []
        let counted = try await m.answer(q, yes: true)
        XCTAssertEqual(counted, .counted)
        XCTAssertEqual(c.callsTo(Channels.workflowAnswer), [[["runId": "r1", "hash": "h-r1", "yes": true]]])
        XCTAssertEqual(c.signed.filter { $0.0 == Channels.workflowAnswer }.count, 1, "signed with this phone's key")
        XCTAssertTrue(m.runs.isEmpty)
        for (why, want) in [("answered", WaitingAutomation.Reply.answered), ("expired", .expired), ("changed", .changed)] {
            reply = ["ok": false, "why": .string(why)]
            let got = try await m.answer(q, yes: false)
            XCTAssertEqual(got, want)
        }
        let sent = c.callsTo(Channels.workflowAnswer).count
        let hidden = try XCTUnwrap(WaitingAutomation.from(question("r1", ["blocked": "hidden"])))
        do { _ = try await m.answer(hidden, yes: true); XCTFail("not shown whole") } catch {}
        c.status(RelayStatus(.offline))
        await settle()
        do { _ = try await m.answer(q, yes: true); XCTFail("never sent later") } catch {}
        XCTAssertEqual(c.callsTo(Channels.workflowAnswer).count, sent)
    }

    func testTheListFollowsTheComputerAndTellsOnlyWhenOneWaits() async throws {
        let (s, c) = try await makeStore()
        let m = WaitingAutomationsModel(store: s)
        await m.load()
        m.follow()
        var told: [String] = []
        s.onAutomationWaiting = { told.append($0) }
        list = [question()]
        c.emit(Events.workflowsUpdated, ["workflows": [["id": "w1", "lastStatus": "waiting"]], "runs": []])
        await settle()
        XCTAssertEqual(m.runs.map(\.runId), ["r1"])
        XCTAssertEqual(told, [try XCTUnwrap(s.activeId)])
        let found = await s.waitingAutomation(tag: E2E.activityTag("run:r1"))
        XCTAssertEqual(found?.runId, "r1")
        let none = await s.waitingAutomation(tag: E2E.activityTag("r1"))
        XCTAssertNil(none)
        list = []
        c.emit(Events.workflowsUpdated, ["workflows": [["id": "w1", "lastStatus": "success"]], "runs": []])
        await settle()
        XCTAssertTrue(m.runs.isEmpty, "answered elsewhere")
        XCTAssertEqual(told.count, 1)
    }

    func testAnOlderComputerIsAnsweredThere() async throws {
        let (s, c) = try await makeStore()
        c.replies[Channels.automationsWaiting] = { _ in
            throw RelayError("Not allowed from a paired phone (channel-denied): automations:waiting", fromComputer: true)
        }
        let m = WaitingAutomationsModel(store: s)
        await m.load()
        XCTAssertFalse(m.supported)
        XCTAssertNil(m.error)
        XCTAssertTrue(m.runs.isEmpty)
    }

    func testOnlyTheQuestionsOwnFilesOpen() async throws {
        list = [question()]
        let (s, c) = try await makeStore()
        let m = WaitingAutomationsModel(store: s)
        await m.load()
        let q = try XCTUnwrap(m.runs.first)
        let loader = m.files(of: q)
        guard case .artifact(let path) = WaitingAutomationsModel.link(q.files[0]).target else { return XCTFail("a file") }
        let body = try await loader.artifact(q.runId, path)
        XCTAssertEqual(body.data, Data("%PDF".utf8))
        XCTAssertEqual(c.callsTo(Channels.automationsFile), [["r1", "h-r1", 0]])
        do { _ = try await loader.artifact(q.runId, "/etc/passwd"); XCTFail("not one of its files") } catch {}
        do { _ = try await loader.fetch(q.runId, URL(string: "http://localhost:3000/")!); XCTFail("not a file") } catch {}
        XCTAssertEqual(c.callsTo(Channels.automationsFile).count, 1)
    }
}
