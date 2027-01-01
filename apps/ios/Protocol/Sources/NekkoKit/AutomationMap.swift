import Foundation
import NekkoProtocol
import Observation

/// What the screen says when something needs saying, in the screen's own words.
public enum MapNotice: Equatable, Sendable {
    case offline
    case changedSince
    case gone
    case notSaved
    /// A reply was lost after the save was sent: it may have been saved.
    case maybeSaved
    case refused(String)
    case needsModel
    case failed(String)
    case kept
    case turnedOn
}

/// Where reading one automation's flow stands.
public enum MapFlow: Equatable, Sendable {
    case none
    case loading
    case ready(FlowDetail)
    /// A computer from before `automations:flow`, or an automation with no steps to read: its stops are told on the computer.
    case older
    case gone
    case failed(String)
}

public struct MapComputer: Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var active: Bool
    public var online: Bool
    public var asOf: Date?
}

public struct MapBubble: Equatable, Sendable {
    public var text: String
    public var busy: Bool
    public var chatId: String?
    /// The stop it is about, when one was tagged.
    public var at: String?
    public var asks = false
    /// What the person did with the draft: the old words go and only this stays, with Open chat.
    public var settled: MapNotice?
}

/// The Automations map (flow-map.md): every paired computer's automations as rows, what is tagged, one opened
/// automation read in full, the chat that talks about it, and the draft that chat brings back. Nothing is saved
/// until a press: Keep, Turn on and Undo are the only ways in, and none is retried or queued.
@MainActor
@Observable
public final class AutomationMapModel {
    public private(set) var items: [FlowItem] = []
    /// What the connected computer's chat-made automations last answered, by id. Never kept on the phone.
    public private(set) var results: [String: String] = [:]
    public private(set) var computers: [MapComputer] = []
    public private(set) var loaded = false
    public private(set) var error: String?
    public var page: FlowItems.Page = .fleet
    public private(set) var tags = FlowTags()
    public private(set) var openKey: String?
    public private(set) var step: String?
    public private(set) var flow: MapFlow = .none
    public private(set) var proposal: Proposal?
    public private(set) var working = false
    public private(set) var notice: MapNotice?
    public private(set) var bubble: MapBubble?
    public private(set) var lastChat: String?
    /// Run now was sent for these since the lists were read.
    public private(set) var started: Set<String> = []
    /// The computer the open automation, and so any draft, belongs to.
    public var openComputer: String? { openKey.flatMap { k in items.first { $0.key == k }?.computer } }

    private let store: ComputersStore
    @ObservationIgnored private var chats: [String: String] = [:]
    @ObservationIgnored private var seenCalls = Set<String>()
    @ObservationIgnored private var words = ""
    /// Chats whose last draft was turned down: the next message there says so once, or the agent would draft it again.
    @ObservationIgnored private var takenBack = Set<String>()
    @ObservationIgnored private var asking: String?
    /// Chats whose answer the person already dealt with (Stop, Undo, Keep) while it was still arriving: the rest of its
    /// words stay in the chat and are not shown here.
    @ObservationIgnored private var hushed = Set<String>()
    @ObservationIgnored private var spoken = ScopeWords.english
    @ObservationIgnored private var following: [UUID] = []
    @ObservationIgnored private var automationFollow: UUID?
    @ObservationIgnored private var reads = 0

    public init(store: ComputersStore) { self.store = store }

    /// The connected computer runs a version whose agent cannot draft or change automations for a phone yet.
    public var computerIsOlder: Bool { store.pcSettings.known && !store.pcSettings.newAutomations }
    public var activeName: String { store.active?.name ?? "your computer" }
    public func name(of computer: String) -> String? { store.computers.first { $0.id == computer }?.name }

    // MARK: Reading the lists

    /// What the phone keeps of a computer between reads: its rows (name, state, times, shape) and when they were read.
    public struct Cached: Codable, Sendable {
        public var at: Date
        public var rows: [ListedAutomation]
        public init(at: Date, rows: [ListedAutomation]) { self.at = at; self.rows = rows }
    }
    public nonisolated static func cacheKey(_ id: String) -> String { "automationmap.v1." + id }

    private func cached(_ id: String) -> Cached? {
        store.store.get(Self.cacheKey(id)).flatMap { try? JSONDecoder().decode(Cached.self, from: Data($0.utf8)) }
    }

    public func load() async {
        reads += 1
        let read = reads
        let active = store.activeId
        var out: [FlowItem] = [], list: [MapComputer] = []
        var failure: String?
        var answers: [String: String] = [:]
        let order = store.computers.sorted { ($0.id == active ? 0 : 1) < ($1.id == active ? 0 : 1) }
        for c in order {
            var rows: [ListedAutomation]?
            var asOf: Date?
            if c.id == active, store.conn == .online {
                do {
                    let r = try store.remote()
                    async let w = r.call(Channels.workflowsList)
                    async let t = r.call(Channels.tasksList)
                    let (workflows, tasks) = (try await w, try await t)
                    rows = ListedAutomation.list(workflows: workflows, tasks: tasks)
                    for t in AutomationTask.list(tasks) { answers[t.id] = t.lastResult }
                    asOf = Date()
                } catch { failure = store.readable(error).localizedDescription }
            } else if c.id != active, store.state(of: c.id) == .online, let lists = await store.automationLists(on: c.id) {
                rows = ListedAutomation.list(workflows: lists.workflows, tasks: lists.tasks)
                asOf = Date()
            }
            if let rows, let asOf {
                if let data = try? JSONEncoder().encode(Cached(at: asOf, rows: rows)) { store.store.set(Self.cacheKey(c.id), String(decoding: data, as: UTF8.self)) }
            } else if let saved = cached(c.id) {
                rows = saved.rows
                asOf = saved.at
            }
            let online = store.state(of: c.id) == .online && rows != nil && asOf.map { Date().timeIntervalSince($0) < 60 } == true
            list.append(MapComputer(id: c.id, name: c.name, active: c.id == active, online: online, asOf: asOf))
            let remote = c.id != active
            let shown: Date? = (remote || !online) ? asOf : nil
            out += (rows ?? []).map { FlowItems.item($0, computer: c.id, remote: remote || !online, asOf: shown) }
        }
        guard read == reads else { return }
        items = out
        results = answers
        computers = list
        error = out.isEmpty ? failure : nil
        loaded = true
        if let k = openKey, !items.contains(where: { $0.key == k }) { close() }
    }

    public func follow() {
        guard following.isEmpty else { return }
        following.append(store.subscribe { [weak self] e in Task { @MainActor in self?.hear(e) } })
        automationFollow = store.subscribeAutomations { [weak self] in Task { @MainActor in await self?.load() } }
    }

    public func unfollow() {
        for id in following { store.unsubscribe(id) }
        following = []
        if let automationFollow { store.unsubscribeAutomations(automationFollow) }
        automationFollow = nil
    }

    // MARK: Tags and what is open

    public var visible: [FlowItem] { items.filter(tags.hits) }

    public func tap(_ kind: FlowTags.Kind, _ value: String) {
        tags = tags.tapped(kind, value, items: items)
        if let k = openKey, let i = items.first(where: { $0.key == k }), !tags.hits(i) { close() }
    }

    public func untag(_ kind: FlowTags.Kind) { tags = tags.removing(kind) }

    public func clearTags() { tags = FlowTags(); step = nil }

    public func open(_ key: String) async {
        guard let item = items.first(where: { $0.key == key }) else { return }
        openKey = key
        step = nil
        bubble = nil
        if proposal?.rowKey.map({ FlowItems.key(item.computer, $0) }) != key { if proposal?.isNew != true { proposal = nil } }
        await readFlow(item)
    }

    public func close() {
        openKey = nil
        step = nil
        flow = .none
        if proposal?.isNew != true { proposal = nil }
        bubble = nil
    }

    public func pick(step key: String) { step = step == key ? nil : key }

    private func readFlow(_ item: FlowItem) async {
        guard !item.remote, !item.isTask, store.conn == .online else { flow = .older; return }
        flow = .loading
        do {
            let v = try await store.call(read: Channels.automationsFlow, [.string(item.id)])
            guard openKey == item.key else { return }
            if v.isNull { flow = .gone } else if let d = FlowDetail.from(v) { flow = .ready(d) } else { flow = .older }
        } catch let e as ChangeRefused where e.code == "channel-denied" {
            if openKey == item.key { flow = .older }
        } catch {
            if openKey == item.key { flow = .failed(store.readable(error).localizedDescription) }
        }
    }

    /// The open automation's stops: from its flow when it was read, from its shape otherwise, with a draft laid over them.
    public var stops: [FlowStop] {
        guard let k = openKey, let item = items.first(where: { $0.key == k }) else { return [] }
        if let proposal, case .ready(let d) = flow, proposal.rowKey == item.id { return Flow.stops(with: proposal, saved: d) }
        if case .ready(let d) = flow { return d.stops }
        return item.stops
    }

    /// The open automation as it was read, when its computer gave it.
    public var detail: FlowDetail? { if case .ready(let d) = flow { return d } else { return nil } }

    /// What the open automation needs its person for. Not while a draft is laid over it: that is what is looked at then.
    public var problems: [FlowProblem] {
        guard proposal == nil, let k = openKey, items.first(where: { $0.key == k })?.state == .needs else { return [] }
        return detail?.problems ?? []
    }

    /// What the draft is, as stops to draw: a new automation's, or the open one's with the change on it.
    public var draftStops: [FlowStop] {
        guard let proposal, proposal.isNew else { return [] }
        return Flow.stops(with: proposal, saved: nil)
    }

    // MARK: The chat

    public func ask(_ text: String, words scope: ScopeWords = .english) async {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        guard store.conn == .online else { notice = .offline; return }
        let item = openKey.flatMap { k in items.first { $0.key == k } }
        if let item, item.remote { notice = .offline; return }
        let at = step
        let stepName: String? = at.flatMap { s in stops.first { $0.key == s } }.flatMap { st -> String? in if case .text(let t) = st.name { return t } else { return nil } }
        let topic = openKey ?? page.rawValue
        var message = withScope(text, tags: tags, item: item, step: stepName, computerName: { [store] id in store.computers.first { $0.id == id }?.name }, words: scope)
        notice = nil
        spoken = scope
        bubble = MapBubble(text: "", busy: true, chatId: chats[topic], at: at)
        words = ""
        var tookBack: String?
        do {
            let id: String
            let brain = try await model(scope)
            guard case .use(let providerId, let modelId) = brain else {
                if case .say(let why) = brain { bubble = MapBubble(text: why, busy: false, chatId: nil, at: at) } else { notice = .needsModel; bubble = nil }
                return
            }
            if let known = chats[topic] { id = known } else {
                id = try await store.createChat(providerId: providerId, modelId: modelId, workspaceId: nil, mode: .ask)
                chats[topic] = id
                _ = try? await store.call(raising: Channels.sessionSetOptions, [.string(id), ["title": .string(item?.title ?? "Automations")]])
            }
            // Said once. The send answers only when the turn ends, so an Undo during it must not be forgotten here.
            tookBack = takenBack.remove(id)
            if tookBack != nil { message = "\(scope.tookBack)\n\(message)" }
            hushed.remove(id)
            lastChat = id
            asking = id
            bubble?.chatId = id
            _ = try await store.remote().call(Channels.chatSend, [sendOptions(sessionId: id, providerId: providerId, modelId: modelId, text: message)], timeout: turnTimeout)
        } catch {
            if let tookBack { takenBack.insert(tookBack) }
            bubble = nil
            notice = .failed(store.readable(error).localizedDescription)
        }
    }

    private enum Brain { case use(String, String), say(String), none }

    /// Agent apps bring their own tools, so their chats cannot draft an automation (`OWN_TOOLS` on the computer).
    private static let ownTools: Set<String> = ["claude-code", "acp-agent"]

    /// The model a new chat opens on: the computer's usual one, or when that is an agent app the first other one the phone
    /// can see. A provider the phone cannot tell the kind of is not guessed at: it is taken as it comes.
    private func model(_ scope: ScopeWords) async throws -> Brain {
        guard let p = store.defaults.defaultProviderId, let m = store.defaults.defaultModelId else { return .none }
        let providers = PublicProvider.list(try? await store.remote().call(Channels.providersList))
        let usual = providers.first { $0.id == p }
        guard let usual, Self.ownTools.contains(usual.kind) else { return .use(p, m) }
        for other in providers where other.enabled && !Self.ownTools.contains(other.kind) && !other.kind.isEmpty {
            if let first = ModelInfo.list(try? await store.remote().call(Channels.modelsList, [.string(other.id)])).first { return .use(other.id, first.id) }
        }
        return .say(scope.agentApp(usual.label))
    }

    /// Stop the answer being waited for.
    public func stop(words scope: ScopeWords = .english) {
        guard let id = asking, bubble?.busy == true else { return }
        asking = nil
        hushed.insert(id)
        bubble = MapBubble(text: scope.stopped, busy: false, chatId: id, at: bubble?.at)
        Task { _ = try? await store.remote().call(Channels.chatAbort, [.string(id)]) }
    }

    private func hear(_ e: AgentEvent) {
        guard chats.values.contains(e.sessionId) else { return }
        let id = e.sessionId
        switch e {
        case .text(_, let delta):
            guard !hushed.contains(id) else { return }
            words += delta
            bubble?.text = Self.plain(words); bubble?.busy = true; bubble?.chatId = id
        case .toolCall: words = ""
        case .toolResult(_, let r):
            if let p = Proposal.from(r.automation, callId: r.toolCallId, sessionId: id), seenCalls.insert(r.toolCallId).inserted { show(p) }
        case .question, .approvalRequired:
            bubble?.asks = true; bubble?.busy = false
        case .error(_, let m):
            bubble = MapBubble(text: m, busy: false, chatId: id, at: bubble?.at)
        case .done:
            guard bubble?.busy == true || bubble?.chatId == id else { return }
            asking = nil
            if hushed.contains(id) { return }
            bubble?.busy = false
            let said = Self.plain(words)
            if !said.isEmpty { bubble?.text = said }
            Task {
                await self.scan(id)
                // No words and no draft: say so, never "Done".
                if self.bubble?.chatId == id, self.bubble?.text.isEmpty == true, self.bubble?.settled == nil, self.proposal?.sessionId != id { self.bubble?.text = self.spoken.noAnswer }
            }
        default: break
        }
    }

    static func plain(_ s: String) -> String {
        s.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "__", with: "").replacingOccurrences(of: "`", with: "")
            .split(separator: "\n", omittingEmptySubsequences: false).map { $0.drop { $0 == "#" }.drop { $0 == " " } }.joined(separator: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Reading the chat again: a draft that did not arrive live, and not one already answered.
    public func scan(_ chat: String) async {
        guard let v = try? await store.call(read: Channels.sessionGet, [.string(chat)]) else { return }
        let answered = Set(v["automationAnswers"]?.object?.keys.map { $0 } ?? [])
        var found: [Proposal] = []
        for m in v["messages"]?.array ?? [] {
            guard let r = ChatMessage.from(m)?.toolResult, let p = Proposal.from(r.automation, callId: r.toolCallId, sessionId: chat) else { continue }
            found.append(p)
        }
        guard let last = found.last, !answered.contains(last.callId), seenCalls.insert(last.callId).inserted || proposal?.callId != last.callId else { return }
        if proposal?.callId != last.callId { show(last) }
    }

    private func show(_ p: Proposal) {
        notice = nil
        proposal = p
        if p.isNew { openKey = nil; flow = .none; step = nil }
        else if let id = p.rowKey, let item = items.first(where: { $0.id == id && !$0.remote }) {
            if openKey != item.key { Task { await open(item.key) } }
        }
    }

    /// Show a draft that did not come through the chat (a fixture, a test).
    public func present(_ p: Proposal) { show(p) }

    /// Run now on one the owner already set up: sent at once, never later.
    public func run(_ item: FlowItem) async {
        guard store.conn == .online, !item.remote else { notice = .offline; return }
        do {
            _ = try await store.remote().call(item.isTask ? Channels.taskRunNow : Channels.workflowRun, [.string(item.id)])
            started.insert(item.key)
            Task { @MainActor [weak self] in
                for seconds in [1.5, 4, 10, 20] as [Double] {
                    try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9))
                    guard let self, self.store.conn == .online else { return }
                    let keep = self.started
                    await self.load()
                    self.started = keep
                }
            }
        } catch {
            notice = .failed(store.readable(error).localizedDescription)
        }
    }

    /// Turn an automation that paused itself back on: one signed change, sent once.
    public func turnBackOn() async {
        guard let d = detail, d.paused != nil, !d.enabled, !working else { return }
        guard store.conn == .online else { notice = .offline; return }
        working = true
        notice = nil
        defer { working = false }
        do {
            let saved = try await store.call(guarded: Channels.workflowUpdate, [.string(d.id), ["enabled": true]])
            notice = saved.isNull ? .notSaved : .turnedOn
        } catch let e as ChangeRefused {
            notice = .refused(e.message)
            return
        } catch {
            notice = .maybeSaved
        }
        await load()
        if let k = openKey, let item = items.first(where: { $0.key == k }) { await readFlow(item) }
    }

    // MARK: Undo, Keep, Turn on

    /// Undo (a change) and Not now (a new one): the draft goes, nothing is saved.
    public func dismiss() async {
        guard let p = proposal, !working else { return }
        proposal = nil
        notice = nil
        takenBack.insert(p.sessionId)
        hushed.insert(p.sessionId)
        bubble = MapBubble(text: "", busy: false, chatId: p.sessionId, at: nil)
        await answer(p, did: "dismissed", workflowId: nil)
    }

    public func keep() async {
        guard let p = proposal, case .change(let id, _, _, _) = p.kind, !p.atComputer, !working else { return }
        guard store.conn == .online else { notice = .offline; return }
        working = true
        defer { working = false }
        var sent = false
        do {
            // Read it as it is now: the change is laid over that, never over what the chat remembers.
            let live = FlowDetail.from(try await store.call(read: Channels.automationsFlow, [.string(id)]))
            let (workflowId, patch) = try Flow.keepPatch(p, live: live)
            sent = true
            let saved = try await store.call(guarded: Channels.workflowUpdate, [.string(workflowId), patch])
            guard !saved.isNull else { notice = .notSaved; return }
            proposal = nil
            hushed.insert(p.sessionId)
            bubble = MapBubble(text: "", busy: false, chatId: p.sessionId, at: nil, settled: .kept)
            await answer(p, did: "kept", workflowId: workflowId)
            await load()
            if let k = openKey, let item = items.first(where: { $0.key == k }) { await readFlow(item) }
        } catch Flow.KeepError.changed {
            notice = .changedSince
        } catch Flow.KeepError.gone {
            notice = .gone
        } catch let e as ChangeRefused {
            notice = .refused(e.message)
        } catch {
            if sent {
                notice = .maybeSaved
                if let k = openKey, let item = items.first(where: { $0.key == k }) { await readFlow(item) }
            } else {
                notice = .failed(store.readable(error).localizedDescription)
            }
        }
    }

    public func turnOn() async {
        guard let p = proposal, case .new(let draft) = p.kind, !p.atComputer, p.refused == nil, !working else { return }
        guard store.conn == .online else { notice = .offline; return }
        working = true
        defer { working = false }
        var sent = false
        do {
            sent = true
            let made = try await store.call(guarded: Channels.workflowCreate, [Flow.turnOn(draft)])
            guard let id = made.str("id") else { notice = .notSaved; return }
            proposal = nil
            hushed.insert(p.sessionId)
            bubble = MapBubble(text: "", busy: false, chatId: p.sessionId, at: nil, settled: .turnedOn)
            await answer(p, did: "on", workflowId: id)
            await load()
        } catch let e as ChangeRefused {
            notice = .refused(e.message)
        } catch {
            if sent { notice = .maybeSaved; await load() } else { notice = .failed(store.readable(error).localizedDescription) }
        }
    }

    /// What the person did, noted on the chat so its own copy says the same. Best effort: it saves nothing.
    private func answer(_ p: Proposal, did: String, workflowId: String?) async {
        var a: [String: JSONValue] = ["did": .string(did)]
        if let workflowId { a["workflowId"] = .string(workflowId) }
        _ = try? await store.call(raising: Channels.sessionSetOptions, [.string(p.sessionId), ["automationAnswers": [p.callId: .object(a)]]])
    }

    public func clearNotice() { notice = nil }
    public func clearBubble() { bubble = nil }
}

extension ComputersStore {
    /// One other computer's automation lists, over the fleet's link to it; nil when it does not answer.
    public func automationLists(on computer: String) async -> (workflows: JSONValue?, tasks: JSONValue?)? {
        guard let c = try? caller(computer) else { return nil }
        async let w = try? c.call(Channels.workflowsList)
        async let t = try? c.call(Channels.tasksList)
        let (workflows, tasks) = await (w, t)
        return workflows == nil && tasks == nil ? nil : (workflows, tasks)
    }
}

extension ComputersStore {
    /// Keep a computer's rows as the phone read them (a fixture and a test seed with this; the model writes it itself).
    public func keepAutomationRows(_ cached: AutomationMapModel.Cached, for computer: String) {
        if let data = try? JSONEncoder().encode(cached) { store.set(AutomationMapModel.cacheKey(computer), String(decoding: data, as: UTF8.self)) }
    }
}
