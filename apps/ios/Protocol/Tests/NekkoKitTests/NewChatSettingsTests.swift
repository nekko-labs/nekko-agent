import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// A computer whose gate wants a signature for the guarded settings and folders, as
/// `PHONE_GUARDED_OPTION_KEYS` does, and which remembers what each chat was given.
private final class GuardedComputer: Caller, @unchecked Sendable {
    let inner = FakeComputer()
    private let lock = NSLock()
    private var kept: [String: JSONValue] = [:]
    private var signedCalls: [(String, [JSONValue])] = []
    var signed: [(String, [JSONValue])] { lock.withLock { signedCalls } }

    func chat(_ id: String) -> JSONValue { lock.withLock { kept[id] ?? .null } }

    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        try answer(channel, args, proof: false)
    }

    func confirm(_ channel: String, _ args: [JSONValue]) async throws -> JSONValue {
        lock.withLock { signedCalls.append((channel, args)) }
        return try answer(channel, args, proof: true)
    }

    private func answer(_ channel: String, _ args: [JSONValue], proof: Bool) throws -> JSONValue {
        let id = args.first?.string ?? ""
        if channel == Channels.sessionSetSupportingWorkspaces || channel == Channels.sessionSetOptions {
            var patch = args.dropFirst().first?.object ?? [:]
            if channel == Channels.sessionSetSupportingWorkspaces { patch = ["supportingWorkspaceIds": args[1]] }
            let guarded = NewChatStart.needsConfirming(patch) || patch["supportingWorkspaceIds"] != nil
            if guarded && !proof { throw RelayError("Not allowed from a paired phone (proof-required): \(channel)", fromComputer: true) }
            lock.withLock {
                var chat = kept[id]?.object ?? [:]
                chat.merge(patch) { _, new in new }
                if let own = patch["gitIsolation"]?.bool { chat["executionMode"] = own ? "worktree" : "unified" }
                kept[id] = .object(chat)
            }
        }
        let reply = try inner.handle(channel, args)
        guard channel == Channels.sessionGet || channel == Channels.sessionCreate, var o = reply.object, let made = o["id"]?.string else { return reply }
        lock.withLock { o.merge(kept[made]?.object ?? ["executionMode": "worktree"]) { _, new in new } }
        return .object(o)
    }
}

/// New chat's Advanced settings from the draft to the started chat, waiting included (#5724).
@MainActor
final class NewChatSettingsTests: XCTestCase {
    private var n = 0

    private func drafts(_ files: OfflineFiles? = nil) -> DraftStore {
        let d = DraftStore(files: files, debounce: 0)
        d.load("c1")
        return d
    }

    private func outbox(_ pc: GuardedComputer?, files: OfflineFiles? = nil, drafts: DraftStore, signs: Bool = true) -> Outbox {
        let o = Outbox(files: files, drafts: drafts, caller: { pc }, newId: { self.n += 1; return "cm-\(self.n)" }, now: { 5 },
                       pollInterval: 0.01, confirmTimeout: 0.5)
        if signs, let pc { o.confirm = { try await pc.confirm($0, $1) } }
        o.load("c1")
        return o
    }

    private func online(_ computer: ProofComputer) async throws -> ComputersStore {
        computer.now = Int64(Date().timeIntervalSince1970 * 1000)
        let store = await StoreChangeTests.pairedStore(computer)
        store.changeSigner = SoftwareChangeSigner()
        return store
    }

    private let chosen: [String: JSONValue] = ["gitIsolation": false, "memory": "off", "readOtherChats": false, "savedPromptIds": ["p1"], "toolApproach": "list"]

    private var spec: NewChatSpec {
        NewChatSpec(providerId: "p", modelId: "m", workspaceId: "app", mode: "ask", supportingWorkspaceIds: ["docs"], options: chosen)
    }

    func testTheDraftKeepsItsSettingsThroughARestartAndAReturnFromTheOutbox() async {
        let files = MemoryOfflineFiles()
        let d = drafts(files)
        d.set(DraftStore.newChat, Draft(useDefaultFolders: false, options: chosen))
        d.flush()
        XCTAssertEqual(drafts(files).draft(DraftStore.newChat).options, chosen, "settings alone are worth keeping")

        d.clear(DraftStore.newChat)
        let first = outbox(nil, files: files, drafts: d)
        first.add(chatId: nil, text: "Look at both", newChat: spec)
        let again = outbox(nil, files: files, drafts: d)
        XCTAssertEqual(again.items.first?.newChat, spec, "a waiting chat is on disk with its settings")
        again.takeBack(again.items[0].id)
        let back = d.draft(DraftStore.newChat)
        XCTAssertEqual(back.options, chosen)
        XCTAssertEqual(back.supportingWorkspaceIds, ["docs"])
        XCTAssertEqual(back.useDefaultFolders, false)
    }

    func testAWaitingChatStartsWithEverySettingSigned() async {
        let pc = GuardedComputer()
        let o = outbox(pc, drafts: drafts())
        o.add(chatId: nil, text: "Look at both", newChat: spec)
        await o.flush()
        XCTAssertTrue(o.items.isEmpty)
        let chat = Session.from(.object((pc.chat("made-1").object ?? [:]).merging(["id": "made-1"]) { a, _ in a }))!
        XCTAssertEqual(chat.executionMode, "unified")
        XCTAssertEqual(chat.runOptions["memory"], "off")
        XCTAssertEqual(chat.readOtherChats, false)
        XCTAssertEqual(chat.savedPromptIds, ["p1"])
        XCTAssertEqual(chat.mode, "ask")
        XCTAssertEqual(chat.supportingWorkspaceIds, ["docs"])
        XCTAssertEqual(pc.signed.map(\.0), [Channels.sessionSetOptions, Channels.sessionSetSupportingWorkspaces], "one signature for the settings, one for the folders")
        XCTAssertEqual(pc.inner.chat("made-1").prompts, ["Look at both"])
    }

    func testAPromptNeverGoesOutWithoutItsSettingsAndHoldsBackOnlyItsOwnChat() async {
        let pc = GuardedComputer()
        pc.inner.set { $0.chats["other"] = .init() }
        let o = outbox(pc, drafts: drafts())
        var asked = 0
        var allow = false
        o.confirm = { channel, args in
            asked += 1
            guard allow else { throw CancellationError() }
            return try await pc.confirm(channel, args)
        }
        o.canConfirm = { false }
        let item = o.add(chatId: nil, text: "private", newChat: spec)
        o.add(chatId: "other", text: "unrelated")
        await o.flush()
        XCTAssertEqual(asked, 0, "nobody is there to ask")
        XCTAssertEqual(o.items.map(\.id), [item.id], "the other chat's prompt went")
        XCTAssertEqual(o.items.first?.lastError, Outbox.needsConfirming)
        XCTAssertEqual(o.unconfirmed, [item.id])
        XCTAssertNil(o.items.first?.chatId, "no chat is made until its settings can be confirmed")
        XCTAssertEqual(pc.inner.chat("made-1").prompts, [])

        // In front of the app: asked once, and a no is not asked again until Send now.
        o.canConfirm = { true }
        await o.flush()
        await o.flush()
        XCTAssertEqual(asked, 1)
        XCTAssertEqual(o.items.first?.draftKey, DraftStore.newChat, "its chat has none of the settings yet: Edit goes back to New chat")
        XCTAssertEqual(o.items.first?.asDraft().options, chosen)
        XCTAssertEqual(pc.inner.chat("made-1").prompts, [])
        o.add(chatId: "made-1", text: "and then this")
        await o.flush()
        XCTAssertEqual(o.items.count, 2, "a later prompt waits behind it")

        allow = true
        await o.flush(asking: true)
        XCTAssertTrue(o.items.isEmpty)
        XCTAssertTrue(o.unconfirmed.isEmpty)
        XCTAssertEqual(pc.inner.chat("made-1").prompts, ["private", "and then this"])
        XCTAssertEqual(pc.inner.count(Channels.sessionCreate), 1)
    }

    func testAnAlreadyDeliveredPromptAsksForNothing() async {
        let pc = GuardedComputer()
        pc.inner.set { $0.chats["made-1"] = .init(ids: ["cm-x"], prompts: ["once"]) }
        let files = MemoryOfflineFiles()
        let sent = OutboxItem(id: "cm-x", chatKey: "new-cm-x", chatId: "made-1", text: "once", newChat: spec, createdAt: 1)
        files.save("c1", "outbox", ["v": 1, "items": .array([sent.json])])
        let o = outbox(pc, files: files, drafts: drafts(files))
        XCTAssertEqual(o.items.count, 1)
        await o.flush()
        XCTAssertTrue(o.items.isEmpty)
        XCTAssertEqual(pc.signed.count, 0)
        XCTAssertEqual(pc.inner.chat("made-1").prompts, ["once"])
    }

    func testSettingsThatNeedNoSignatureGoWithTheModel() async {
        let pc = GuardedComputer()
        let o = outbox(pc, drafts: drafts(), signs: false)
        o.add(chatId: nil, text: "go", newChat: NewChatSpec(providerId: "p", modelId: "m", options: ["toolApproach": "list", "approachSkills": ["review"]]))
        await o.flush()
        XCTAssertTrue(o.items.isEmpty)
        XCTAssertEqual(pc.inner.lastCall(Channels.sessionSetOptions), ["made-1", ["providerId": "p", "modelId": "m", "toolApproach": "list", "approachSkills": ["review"]]])
    }

    func testStartingOnlineSendsTheSettingsInOneSignedCallAndOnlyWhatDiffers() async throws {
        let computer = ProofComputer(deviceId: "id-1")
        let store = try await online(computer)
        _ = try await store.createChat(providerId: "p", modelId: "m", workspaceId: nil, mode: .guardrails,
                                       settings: ["incognito": true, "offline": false, "readOtherChats": false])
        let sent = computer.lock.withLock { computer.calls.filter { $0.0 == Channels.sessionSetOptions } }
        XCTAssertEqual(sent.last?.1, ["s-new", ["providerId": "p", "modelId": "m", "mode": "guardrails", "incognito": true, "readOtherChats": false]])
        XCTAssertEqual(sent.map { $0.2 != nil }, [false, true])
    }

    func testThePanelReadsAndWritesTheDraftsChoices() async throws {
        let store = try await online(ProofComputer(deviceId: "id-1"))
        var start = NewChatStart()
        let chat = NewChatSettings(store: store, providerId: "p", skills: [], current: { start }, loadSkills: {},
                                   set: { start.options[$0] = $1 }, setFolders: { start.workspaceId = $0; start.supportingWorkspaceIds = $1 })
        try await chat.setTool("bash", on: false)
        try await chat.setTool("write_file", on: false)
        try await chat.setTool("bash", on: true)
        try await chat.setMcpServer("m", on: false)
        try await chat.setApproachSkill("review", on: true)
        try await chat.setRunOption("readOtherChats", false)
        XCTAssertEqual(start.options, ["disabledTools": ["write_file"], "disabledMcpServers": ["m"], "approachSkills": ["review"], "readOtherChats": false])
        XCTAssertEqual(chat.disabledTools, ["write_file"])
        XCTAssertFalse(chat.running)
        _ = try await chat.addSavedFolder(WorkspaceFolder(id: "app", name: "app", path: "/app"))
        _ = try await chat.addSavedFolder(WorkspaceFolder(id: "docs", name: "docs", path: "/docs"))
        XCTAssertEqual(start.workspaceId, "app", "the first folder is the main one")
        XCTAssertEqual(start.supportingWorkspaceIds, ["docs"])
        chat.makeMain("docs")
        XCTAssertEqual([start.workspaceId ?? ""] + start.supportingWorkspaceIds, ["docs", "app"], "the old main folder stays in the chat")
        try await chat.removeFolder("docs")
        XCTAssertEqual(start.workspaceId, "app", "the next one is the main folder")
        XCTAssertEqual(start.supportingWorkspaceIds, [])
        try await chat.removeFolder("app")
        XCTAssertNil(start.workspaceId)
    }
}
