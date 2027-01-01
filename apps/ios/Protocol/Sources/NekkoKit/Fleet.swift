import Foundation
import NekkoProtocol

/// The fleet (2026-11-04): with `stayConnected`, every paired computer other
/// than the active one keeps a link of its own, so the chat list can show every
/// computer's chats at once and nothing waits on a Connect button. A link reads
/// only what the list needs (the chats, their folders, what needs you) and
/// follows the event stream for who is running. Making a computer active takes
/// its link over as it is; the computer left behind hands its link back.
/// Each link reconnects by itself, as the active connection does.

/// What the phone knows about one fleet computer.
public struct Peer: Equatable, Sendable {
    public var conn: RelayState = .connecting
    public var route: String?
    public var detail: String?
    public var denied: DenyReason?
    public var summaries: [SessionSummary] = []
    /// Its chats' sub-agents, by the parent's id.
    public var subagents: [String: [SessionSummary]] = [:]
    public var activity: [String: Activity] = [:]
    public var workspaces: [WorkspaceFolder] = []
    /// The computer answered on this link (not only a saved list).
    public var loaded = false
    /// The list shown is the phone's saved copy, from then.
    public var savedAt: Int64?
    public var hostProtocol: Int?
}

/// One fleet computer's live link.
@MainActor
final class PeerLink {
    let client: RemoteConnection
    var pump: Task<Void, Never>?
    var summariesTask: Task<Void, Never>?
    var summariesDirty = false
    /// Closed while the app is in the background; `resumeFleet` dials again.
    var suspended = false

    init(client: RemoteConnection) { self.client = client }

    func stop() {
        pump?.cancel()
        pump = nil
        summariesTask?.cancel()
        summariesTask = nil
    }
}

/// Every computer's chats read together. A view asks for these many times per redraw (the list, each row's
/// activity and computer), and each answer walks every chat, so it is kept until a list changes (#5956).
struct FleetMemo {
    var chats: [SessionSummary]?
    var activity: [String: Activity]?
    var newer: [String: (computer: String, chat: SessionSummary)]?
    var owners: [String: String]?
}

private enum PeerSignal: Sendable {
    case status(RelayStatus)
    case event(String, JSONValue)
    case welcome(Int)
    case control(RelayControl)
}

extension ComputersStore {
    // MARK: Reading the fleet (views)

    /// A computer's connection state, active or not.
    public func state(of computerId: String) -> RelayState {
        computerId == activeId ? conn : peers[computerId]?.conn ?? .idle
    }

    /// A saved pairing URL need not be the socket that connected.
    public func liveRoute(of computerId: String) -> String? {
        guard state(of: computerId) == .online else { return nil }
        return computerId == activeId ? route : peers[computerId]?.route
    }

    /// Prefer the original over a synced copy, breaking ties active first, then in pairing order.
    /// Never use a cloud device id as a pairing or a destination.
    public func computerId(ofChat sessionId: String) -> String? {
        observeFleet()
        if let owners = fleetMemo.owners { return owners[sessionId] }
        let owners = chatOwners()
        fleetMemo.owners = owners
        return owners[sessionId]
    }

    private func chatOwners() -> [String: String] {
        var originals: [String: String] = [:]
        var copies: [String: String] = [:]
        func add(_ chat: SessionSummary, _ computer: String) {
            if chat.isSyncedCopy {
                if copies[chat.id] == nil { copies[chat.id] = computer }
            } else if originals[chat.id] == nil { originals[chat.id] = computer }
        }
        func add(_ computer: String, _ chats: [SessionSummary], _ kids: [String: [SessionSummary]]) {
            for chat in chats { add(chat, computer) }
            for list in kids.values { for chat in list { add(chat, computer) } }
        }
        if let activeId { add(activeId, summaries, subagents) }
        for id in fleetOrder { if let peer = peers[id] { add(id, peer.summaries, peer.subagents) } }
        return originals.merging(copies) { original, _ in original }
    }

    /// An answer kept in `fleetMemo` reads no list, so the view asking is tied to them here:
    /// it still redraws when one changes.
    private func observeFleet() {
        _ = (computers, activeId, conn, summaries, subagents, peers)
    }

    /// Keep a lone copy readable, but never let it hide an original in the combined list,
    /// unless the original is out of date (see `newerCopies`): then its row shows the copy's state.
    public func chats(on computerId: String?) -> [SessionSummary] {
        if let computerId { return computerId == activeId ? summaries : peers[computerId]?.summaries ?? [] }
        observeFleet()
        if let chats = fleetMemo.chats { return chats }
        let chats = combinedChats()
        fleetMemo.chats = chats
        return chats
    }

    private func combinedChats() -> [SessionSummary] {
        let all = summaries + fleetOrder.flatMap { peers[$0]?.summaries ?? [] }
        let originals = Set(all.lazy.filter { !$0.isSyncedCopy }.map { $0.id })
        let newer = newerCopies()
        var seen = Set<String>()
        return all.compactMap { chat in
            guard (!chat.isSyncedCopy || !originals.contains(chat.id)) && seen.insert(chat.id).inserted else { return nil }
            guard !chat.isSyncedCopy, var copy = newer[chat.id]?.chat else { return chat }
            // Still the original's row (it opens and answers there), with what the copy knows now.
            copy.homeDeviceId = chat.homeDeviceId
            return copy
        }
    }

    /// Finish alerts are for top-level chats. A sub-agent can still ask for an answer itself.
    public func chatForNotification(_ chatId: String, kind: PushKind, on computerId: String) -> SessionSummary? {
        if let chat = chats(on: computerId).first(where: { $0.id == chatId }) { return chat }
        guard kind == .needsYou else { return nil }
        let children = computerId == activeId ? subagents : peers[computerId]?.subagents ?? [:]
        return children.values.joined().first { $0.id == chatId }
    }

    /// The sub-agents from the same computer as the parent, oldest first.
    public func subagents(of chatId: String) -> [SessionSummary] {
        guard var owner = computerId(ofChat: chatId) else { return [] }
        if state(of: owner) != .online, let copy = newerCopies()[chatId] { owner = copy.computer }
        return (owner == activeId ? subagents[chatId] : peers[owner]?.subagents[chatId]) ?? []
    }

    /// The chat a notification's opaque tag stands for, on any computer: one in the list, or a sub-agent under one.
    public func chat(tag: String) -> String? {
        let kids = subagents.values.joined() + fleetOrder.flatMap { (peers[$0]?.subagents ?? [:]).values.joined() }
        return (chats(on: nil) + kids).first { E2E.activityTag($0.id) == tag }?.id
    }

    /// `activity(on:)` for the list: a chat whose sub-agent waits for an answer waits too,
    /// since a sub-agent's own row can be folded away.
    public func listActivity(on computerId: String?) -> [String: Activity] {
        var all = activity(on: computerId)
        guard all.values.contains(.needsYou) else { return all }
        let sources = computerId.map { [$0] } ?? [activeId].compactMap { $0 } + fleetOrder
        for source in sources {
            for (parent, kids) in (source == activeId ? subagents : peers[source]?.subagents) ?? [:]
            where kids.contains(where: { all[$0.id] == .needsYou }) { all[parent] = .needsYou }
        }
        return all
    }

    /// Which chats run or need you, on one computer or every one (nil).
    public func activity(on computerId: String?) -> [String: Activity] {
        if let computerId { return computerId == activeId ? activity : peers[computerId]?.activity ?? [:] }
        observeFleet()
        _ = activity
        if let all = fleetMemo.activity { return all }
        let all = combinedActivity()
        fleetMemo.activity = all
        return all
    }

    private func combinedActivity() -> [String: Activity] {
        var all = fleetOrder.reduce(activity) { all, id in all.merging(peers[id]?.activity ?? [:]) { a, _ in a } }
        // An out-of-date original's last known state, and its sub-agents', give way to the copy's computer.
        for (id, copy) in newerCopies() {
            let now = activity(on: copy.computer)
            for chat in staleSubagents(of: id) { all[chat] = now[chat] }
            all[id] = now[id]
        }
        return all
    }

    /// Chats whose original only the phone's memory of a computer that isn't answering lists,
    /// while another computer lists a copy that changed since: the newest such copy, and where.
    /// The copy has heard what the saved list missed (a run that ended after the phone last read
    /// that computer), so the combined list shows its state rather than the stale one.
    func newerCopies() -> [String: (computer: String, chat: SessionSummary)] {
        observeFleet()
        if let newer = fleetMemo.newer { return newer }
        let newer = readNewerCopies()
        fleetMemo.newer = newer
        return newer
    }

    private func readNewerCopies() -> [String: (computer: String, chat: SessionSummary)] {
        let lists = (activeId.map { [($0, summaries)] } ?? []) + fleetOrder.map { ($0, peers[$0]?.summaries ?? []) }
        var stale: [String: Int64] = [:]
        var live = Set<String>()
        for (computer, list) in lists {
            for chat in list where !chat.isSyncedCopy {
                if state(of: computer) == .online { live.insert(chat.id) } else { stale[chat.id] = max(stale[chat.id] ?? 0, chat.updatedAt) }
            }
        }
        var out: [String: (computer: String, chat: SessionSummary)] = [:]
        for (computer, list) in lists {
            for chat in list where chat.isSyncedCopy && !live.contains(chat.id) {
                guard let original = stale[chat.id], chat.updatedAt > max(original, out[chat.id]?.chat.updatedAt ?? 0) else { continue }
                out[chat.id] = (computer, chat)
            }
        }
        return out
    }

    /// The sub-agents an out-of-date original's computer last listed under it.
    private func staleSubagents(of chatId: String) -> [String] {
        let lists = (activeId.map { [($0, subagents)] } ?? []) + fleetOrder.map { ($0, peers[$0]?.subagents ?? [:]) }
        return lists.flatMap { computer, kids in state(of: computer) == .online ? [] : (kids[chatId] ?? []).map(\.id) }
    }

    /// The project folders, on one computer or every one (nil), each once.
    public func folders(on computerId: String?) -> [WorkspaceFolder] {
        if let computerId { return computerId == activeId ? workspaces : peers[computerId]?.workspaces ?? [] }
        var seen = Set(workspaces.map(\.id))
        var all = workspaces
        for id in fleetOrder {
            for w in peers[id]?.workspaces ?? [] where seen.insert(w.id).inserted { all.append(w) }
        }
        return all
    }

    /// Chats needing you on every paired computer.
    public var fleetNeedsYouCount: Int { computers.reduce(0) { $0 + (attention[$1.id]?.pending.count ?? 0) } }

    /// Opening a chat that is on another computer makes that computer active
    /// first, so the chat screen talks to it. Its link is taken over: no wait.
    public func focus(chat sessionId: String) {
        guard let id = computerId(ofChat: sessionId), id != activeId else { return }
        connect(id)
    }

    /// Dial a computer again now, active or not (the Reconnect button). A fleet
    /// link is opened afresh, keeping the list it showed meanwhile.
    public func reconnect(computer id: String) {
        guard connectionEnabled(id) else { return }
        if id == activeId {
            if conn == .denied || client == nil { connect(id) } else { reconnect() }
            return
        }
        guard stayConnected, computers.contains(where: { $0.id == id }) else { return }
        let kept = peers[id]
        dropLink(id)
        openLink(id)
        if let kept, var peer = peers[id], peer.savedAt == nil || kept.loaded {
            peer.summaries = kept.summaries
            peer.subagents = kept.subagents
            peer.workspaces = kept.workspaces
            peer.activity = kept.activity
            peers[id] = peer
        }
    }

    /// Re-read every fleet computer that is online (pull to refresh).
    public func refreshFleet() async {
        for id in fleetOrder where peers[id]?.conn == .online { await refreshPeer(id) }
    }

    /// Paired computers other than the active one, in the order they were paired.
    private var fleetOrder: [String] { computers.map(\.id).filter { $0 != activeId } }

    // MARK: Keeping the links

    /// A link for every paired computer but the active one; none for a forgotten one.
    func syncFleet() {
        guard stayConnected else { return }
        let wanted = Set(fleetOrder.filter { connectionEnabled($0) })
        for id in Set(links.keys).union(peers.keys) where !wanted.contains(id) { dropLink(id) }
        for id in fleetOrder where wanted.contains(id) && links[id] == nil && peers[id] == nil { openLink(id) }
    }

    /// Dial one fleet computer, showing its saved list until it answers.
    func openLink(_ id: String) {
        guard connectionEnabled(id) else { return }
        invalidateAttention(id)
        guard let computer = computers.first(where: { $0.id == id }), let secret = secret(id),
              let keyBytes = E2E.fromHex(secret.keyHex) else { return }
        var peer = Peer()
        if let saved = chatListCache?.load(id) {
            peer.summaries = saved.summaries
            peer.subagents = saved.subagents
            peer.workspaces = saved.folders
            peer.savedAt = saved.savedAt
            peer.activity = saved.activity
            listReadAt[id] = saved.savedAt
        }
        guard let hostKey = secret.pinned else {
            // Paired before the computer could prove itself: only a fresh QR helps (as `connect`).
            peer.conn = .denied
            peer.denied = .badKey
            peers[id] = peer
            return
        }
        peers[id] = peer
        let c = makeConnection(relayConfig(computer, secret, hostKey: hostKey, keyBytes: keyBytes))
        if networkPath != .unknown { c.setNetworkPath(networkPath) }
        let link = PeerLink(client: c)
        listen(id, link, hadCode: secret.pair != nil)
        if suspended { link.suspended = true } else { c.connect() }
    }

    /// The active computer's connection, kept in the fleet as `peer` says it was.
    func adopt(_ id: String, _ client: RemoteConnection, as peer: Peer, suspended: Bool) {
        let (keptAttention, keptRead) = (attention[id], listReads[id])
        dropLink(id)
        attention[id] = keptAttention
        listReads[id] = keptRead
        peers[id] = peer
        let link = PeerLink(client: client)
        link.suspended = suspended
        listen(id, link, hadCode: false)
    }

    /// Hand a fleet link to the active connection: its client, still open, and what it knew.
    func takeLink(_ id: String) -> (client: RemoteConnection, peer: Peer, suspended: Bool)? {
        guard let link = links.removeValue(forKey: id) else { return nil }
        link.stop()
        let peer = peers.removeValue(forKey: id) ?? Peer()
        return (link.client, peer, link.suspended)
    }

    /// Close and forget one fleet link.
    func dropLink(_ id: String) {
        if let link = links.removeValue(forKey: id) {
            link.stop()
            link.client.close()
        }
        peers[id] = nil
        listReads[id] = nil
        invalidateAttention(id)
    }

    func suspendFleet() {
        for (id, link) in links where !link.suspended {
            invalidateAttention(id)
            listReads[id] = nil
            link.suspended = true
            link.client.close()
        }
    }

    func resumeFleet() {
        for link in links.values where link.suspended {
            link.suspended = false
            if networkPath != .unknown { link.client.setNetworkPath(networkPath) }
            link.client.connect()
        }
    }

    /// Back in the foreground: dial now, and re-read the lists of the computers already online.
    func nudgeFleet() {
        for (id, link) in links {
            link.client.nudge()
            if peers[id]?.conn == .online { Task { await refreshPeer(id) } }
        }
    }

    private func listen(_ id: String, _ link: PeerLink, hadCode: Bool) {
        links[id] = link
        let (stream, sink) = AsyncStream<PeerSignal>.makeStream(bufferingPolicy: .unbounded)
        link.client.setHandlers(
            onStatus: { sink.yield(.status($0)) },
            onEvent: { sink.yield(.event($0, $1)) },
            onWelcome: { sink.yield(.welcome($0.protocolVersion)) })
        link.client.setControlHandler { sink.yield(.control($0)) }
        link.pump = Task { @MainActor [weak self, weak link] in
            for await signal in stream {
                guard let self, let link, self.links[id] === link else { return }
                self.handle(signal, peer: id, hadCode: hadCode)
            }
        }
    }

    private func handle(_ signal: PeerSignal, peer id: String, hadCode: Bool) {
        guard peers[id] != nil else { return }
        switch signal {
        case .status(let s):
            if s.state != .online { invalidateAttention(id); listReads[id] = nil }
            noteAccountStatus(id, s)
            peers[id]?.conn = s.state
            peers[id]?.route = s.route
            peers[id]?.detail = s.detail
            if let d = s.denied { peers[id]?.denied = d } else if s.state == .online { peers[id]?.denied = nil }
            if s.state == .online {
                Task { await refreshPeer(id) }
                registerPush(peer: id)
                withdrawCard(peer: id)
            }
        case .welcome(let version):
            peers[id]?.hostProtocol = version
            if hadCode { dropPairCode(id) }
        case .control(.dismiss(let tag)):
            dismissAttention(tag: tag, on: id)
        case .control:
            break
        case .event(let channel, let payload):
            if channel == Events.workflowsUpdated, AutomationWorkflow.list(payload["workflows"]).contains(where: \.waits) { onAutomationWaiting?(id) }
            guard channel == Events.agentEvent, let e = AgentEvent.from(payload), let before = peers[id]?.activity else { return }
            let next = ActivityTracker.next(before, e)
            if next != before { peers[id]?.activity = next }
            receiveAttention(e, on: id)
            onComputerEvent?(id, e)
            // The list stays fresh when a turn ends there, as the active computer's does.
            if e.changesList { schedulePeerSummaries(id) }
        }
    }

    /// Read what the list shows from one fleet computer.
    func refreshPeer(_ id: String) async {
        guard peers[id]?.conn == .online, let c = links[id]?.client else { return }
        let ticket = beginAttention(id)
        let before = peers[id]?.activity ?? [:]
        async let list = orNil { try await c.call(Channels.sessionsSummaries) }
        async let folders = orNil { try await c.call(Channels.workspaceList) }
        async let pending = orNil { try await c.call(Channels.chatPending, [], timeout: 5) }
        async let info = orNil { try await c.call(Channels.appInfo) }
        let r = (await list, await folders, await pending, await info)
        guard links[id]?.client === c, peers[id] != nil else { return }
        if let l = r.0 {
            peers[id]?.summaries = SessionSummary.visible(l)
            peers[id]?.subagents = SessionSummary.subagents(l)
            peers[id]?.loaded = true
            peers[id]?.savedAt = nil
            // Read first: writing through `peers[id]?` while reading it is an access conflict.
            let known = peers[id]?.activity ?? [:]
            peers[id]?.activity = ActivityTracker.reconciled(known, before: before, listed: SessionSummary.list(l))
            noteListRead(id, .fresh)
        } else if listReads[id] == nil { noteListRead(id, .failed) }
        if r.1 != nil { peers[id]?.workspaces = WorkspaceFolder.list(r.1) }
        // Approvals and questions already waiting when the link (re)connects.
        replaceAttention(r.2, on: id, ticket: ticket)
        if r.3 != nil {
            let appInfo = AppInfo.from(r.3)
            learnPlatform(appInfo.platform, for: id, name: appInfo.computerName ?? appInfo.hostname)
            learnIcon(appInfo.machineIcon, for: id)
        }
        savePeerList(id)
    }

    func schedulePeerSummaries(_ id: String) {
        guard let link = links[id] else { return }
        link.summariesDirty = true
        guard link.summariesTask == nil else { return }
        let delay = summariesDebounce
        link.summariesTask = Task { @MainActor [weak self] in
            defer { link.summariesTask = nil }
            repeat {
                try? await Task.sleep(nanoseconds: UInt64(delay * 1e9))
                guard let self, self.links[id] === link, !Task.isCancelled else { return }
                link.summariesDirty = false
                let list = try? await link.client.call(Channels.sessionsSummaries)
                guard self.links[id] === link, !Task.isCancelled else { return }
                if let list {
                    self.peers[id]?.summaries = SessionSummary.visible(list)
                    self.peers[id]?.subagents = SessionSummary.subagents(list)
                    self.peers[id]?.loaded = true
                    self.peers[id]?.savedAt = nil
                    self.savePeerList(id)
                }
            } while link.summariesDirty
        }
    }

    /// A fleet computer's live list, as the phone's saved copy (only when the user keeps one).
    func savePeerList(_ id: String) {
        guard let cache = chatListCache, let peer = peers[id], peer.loaded else { return }
        cache.save(id, SavedChatList(savedAt: now(), summaries: peer.summaries, folders: peer.workspaces,
                                     subagents: peer.subagents, activity: peer.activity))
    }
}
