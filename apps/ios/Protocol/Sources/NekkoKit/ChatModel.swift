import Foundation
import NekkoProtocol
import Observation

/// A prompt that didn't reach the computer, with what was attached to it.
public struct UnsentPrompt: Equatable, Sendable {
    public let text: String
    public let skill: SkillSummary?
    public let images: [String]

    public init(text: String, skill: SkillSummary?, images: [String]) {
        self.text = text
        self.skill = skill
        self.images = images
    }
}

/// A turn can run for hours (long agent runs); don't time the request out.
public let turnTimeout: TimeInterval = 12 * 60 * 60

/// A chat that lives on the computer: Android's `ChatController` (itself the
/// logic of the Expo app's `useRemoteChat`). The saved session is the source
/// of truth; while a turn runs, `agent:event`s fold into a live overlay, and
/// the session is re-read when the turn ends (or after a reconnect, in case
/// events were missed while the phone was asleep).
@MainActor
@Observable
public final class ChatModel {
    public let sessionId: String
    public private(set) var session: Session? {
        // Parsed once per read, not on every streamed token.
        didSet {
            savedBlocks = session.map { Transcript.fromMessages($0.messages) } ?? []
            updateTurnMetadata()
            // What the computer lists has arrived: it leaves the outbox.
            if let ids = session?.clientMessageIds, !ids.isEmpty { store.outbox.confirm(sessionId, ids) }
        }
    }
    private var savedBlocks: [Block] = [] { didSet { merge() } }
    /// Saved block id → the live id the view already shows it under (see `Transcript.carriedIds`).
    private var shownIds: [String: String] = [:] { didSet { merge(); updateTurnMetadata() } }
    /// Only the current outgoing prompt, until the computer returns its thumbnails.
    private var outgoingPhotos: (id: String, images: [String])?
    public private(set) var turn = LiveTurn() {
        didSet {
            if running != turn.running { running = turn.running }
            // A streamed token adds its own length; anything else recounts.
            liveChars = streamed.map { liveChars + $0 } ?? Self.characters(turn.blocks)
            if turn.blocks != oldValue.blocks {
                let appended = streamed != nil && oldValue.blocks.count == turn.blocks.count
                if !(appended && patchLastBlock()) { merge() }
            }
            streamed = nil
            countContext()
        }
    }
    /// Set for the one `turn` write that folds a streamed text or reasoning delta: its length.
    private var streamed: Int?
    /// Characters in `turn.blocks`, kept as tokens stream rather than recounted per token.
    private(set) var liveChars = 0

    /// The saved transcript with the live overlay merged in, as the view shows it.
    /// Stored, not computed: a streamed token patches only the last block
    /// (`patchLastBlock`) instead of merging the whole transcript again.
    public private(set) var blocks: [Block] = []
    /// Persisted turn footers under the same ids the transcript actually shows.
    /// Rebuilt only on saved reads/id changes, never on streamed tokens.
    public private(set) var turnDetails: [String: TurnDetails] = [:]

    /// Strategy sections, keyed by the displayed ids of their persisted prompts.
    public private(set) var turnStrategies: [String: TurnStrategy] = [:]

    private func updateTurnMetadata() {
        let messages = session?.messages ?? []
        let next = TurnDetails.footers(messages, shownIds: shownIds)
        if next != turnDetails { turnDetails = next }
        let strategies = TurnStrategy.sections(messages, shownIds: shownIds)
        if strategies != turnStrategies { turnStrategies = strategies }
    }
    /// Bumped whenever `blocks` changes anywhere but its last block, so a view
    /// can keep what it derived from the earlier blocks across streamed tokens.
    public private(set) var blocksLayout = 0
    /// Bumped on every change to `blocks`: cheap to observe (scroll to follow).
    public private(set) var blocksRevision = 0

    private func merge() {
        let merged = QuestionReplies.project(Transcript.mergeLive(saved: savedBlocks, live: turn.blocks))
        blocks = shownIds.isEmpty ? merged : merged.map { b in shownIds[b.id].map { b.withId($0) } ?? b }
        blocksLayout += 1
        blocksRevision += 1
    }

    /// A streamed token grew the turn's last reply and nothing else: when the
    /// merge would keep that reply as it is and it is already the last block on
    /// screen, replace just that block. False when a full merge is needed.
    private func patchLastBlock() -> Bool {
        guard let live = turn.blocks.last, case .assistant = live, let last = blocks.last,
              Transcript.keepsLiveReplies(saved: savedBlocks, live: turn.blocks) else { return false }
        let shown = shownIds[live.id].map { live.withId($0) } ?? live
        guard last.id == shown.id else { return false }
        blocks[blocks.count - 1] = shown
        blocksRevision += 1
        return true
    }

    static func characters(_ blocks: [Block]) -> Int {
        blocks.reduce(0) { n, b in
            switch b {
            case .compaction(_, let text, _, _): return n + text.utf16.count
            case .assistant(_, let text, let reasoning, _, _): return n + text.utf16.count + (reasoning?.utf16.count ?? 0)
            case .tool(_, _, let label, _, let output, _): return n + label.utf16.count + (output?.utf16.count ?? 0)
            case .user(_, let text, _, _): return n + text.utf16.count
            }
        }
    }
    /// `turn.running`, changing only when it does: views that need just this
    /// (the composer's Send / Stop) don't redraw on every streamed token.
    public private(set) var running = false {
        didSet {
            guard running != oldValue else { return }
            if running {
                // A new turn: the old suggestion and any read in flight are stale.
                suggestion = nil
                suggestTask?.cancel()
                wantsSuggestion = false
            } else {
                wantsSuggestion = true
            }
        }
    }
    /// The next message the computer suggests after a turn (`chat:suggest`), pinned to the assistant
    /// message it followed. Read `suggestedNext`, which drops it once it is stale.
    private var suggestion: ChatSuggestion?
    /// A turn just ended: ask once the re-read shows its last message.
    private var wantsSuggestion = false
    private var suggestTask: Task<Void, Never>?
    /// A prompt the computer never started on, handed back to the composer.
    public private(set) var unsent: UnsentPrompt?
    public private(set) var loadError: String?
    /// When the transcript on screen is the phone's saved copy (the computer
    /// hasn't answered since it opened), when that copy was saved; nil once
    /// the computer has sent the chat (OF-5, OF-6).
    public private(set) var savedAt: Int64?
    public private(set) var paged = false
    public private(set) var loadingEarlier = false
    public private(set) var earlierFailed = false

    // Never join across a gap, or splice a saved (photo-free) copy into live history.
    private func joined(_ next: Session) -> Session {
        guard savedAt == nil, let held = session, held.id == next.id else { return next }
        let at = next.omittedMessages - held.omittedMessages
        guard at > 0, at < held.messages.count, held.messages[at].id == next.messages.first?.id else { return next }
        var result = next
        result.messages.insert(contentsOf: held.messages.prefix(at), at: 0)
        result.omittedMessages = held.omittedMessages
        return result
    }

    /// One read of older messages. The computer sends fewer when they are large.
    static let earlierPage = 100
    /// One load reads on until it has this many prompts: a turn's tool steps are messages too,
    /// and fold to a line, so a page alone can add nothing to read.
    static let earlierPrompts = 5
    static let earlierReads = 4

    private func older(_ chat: Session, via r: RemoteConnection) async throws -> Session {
        guard let first = chat.messages.first,
              let page = Session.from(try await r.call(Channels.sessionPage, [.string(sessionId), .string(first.id), .int(Int64(Self.earlierPage))])),
              page.id == chat.id, !page.messages.isEmpty, page.omittedMessages == chat.omittedMessages - page.messages.count
        else { throw RelayError("The earlier messages changed.") }
        var result = chat
        result.messages.insert(contentsOf: page.messages, at: 0)
        result.omittedMessages = page.omittedMessages
        return result
    }

    public func loadEarlier() async {
        guard paged, savedAt == nil, !loadingEarlier, let held = session, held.omittedMessages > 0,
              let r = try? store.remote(), r.sessionPages else { return }
        loadingEarlier = true
        earlierFailed = false
        defer { loadingEarlier = false }
        var read = held
        var failure: Error?
        for _ in 0..<Self.earlierReads {
            do { read = try await older(read, via: r) } catch { failure = error; break }
            let added = read.messages.dropLast(held.messages.count)
            if read.omittedMessages == 0 || added.filter({ $0.role == "user" }).count >= Self.earlierPrompts { break }
        }
        guard !Task.isCancelled, (try? store.remote()) === r else { return }
        // A running turn may have re-read the chat meanwhile: the older messages still go before the same first one.
        if var now = session, savedAt == nil, now.omittedMessages == held.omittedMessages, now.messages.first?.id == held.messages.first?.id {
            now.messages.insert(contentsOf: read.messages.dropLast(held.messages.count), at: 0)
            now.omittedMessages = read.omittedMessages
            if now.omittedMessages < held.omittedMessages { session = now }
        }
        if let failure {
            earlierFailed = true
            if failure.localizedDescription.contains("message-gone") { await reload() }
        }
    }
    /// The saved copy on screen was read while a turn ran.
    private var savedRunning = false
    /// When the computer last sent this chat, and whether that was on its present connection.
    private var readAt: Int64?
    public private(set) var confirmed = false
    /// `running` came from a read, with no event since: a turn that ends unheard must not run forever.
    private var runningByRead = false

    /// Whether what is on screen is what the computer says now, or what it last said (#5606).
    public var sync: ListSync.Phase {
        guard session != nil else { return .synced }
        if confirmed && savedAt == nil { return .synced }
        if store.conn == .online && loadError != nil { return .unreachable }
        return ListSync.phase(conn: store.conn, read: nil, suspended: store.suspended)
    }
    /// When the copy on screen was read.
    public var lastReadAt: Int64? { savedAt ?? readAt }
    /// A turn was running when this chat was last heard from.
    public var wasRunning: Bool { savedAt != nil ? savedRunning : running }

    /// True while the computer is not reachable, so recordings cannot be fetched or redone.
    public var computerUnreachable: Bool { store.conn != .online }
    /// The computer's runnable skills, re-read with the chat.
    public private(set) var skills: [SkillSummary] = []
    public private(set) var sending = false
    /// Prompts sent from this chat screen whose reply then finished (`done`), for
    /// the GitHub star ask (spec/platform/github-star-ask.md). Not a failed or
    /// stopped reply, a queued follow-up, an outbox resend or a turn started elsewhere.
    public private(set) var promptReplies = 0
    /// Bumped on every prompt sent from here, queued or not: the star ask's card goes.
    public private(set) var promptsSent = 0
    /// The running turn is one this screen started with a prompt.
    private var promptedTurn = false
    /// The chat's context window as the computer counts it (`context:preview`,
    /// totals only): read with the chat and after each turn. Kept when a read
    /// fails; nil from a computer too old to answer.
    public private(set) var context: ContextUsage? {
        didSet { countContext() }
    }
    /// The chat's durable watches (`session:watches`), for the watch rows' live chips.
    public private(set) var watches: [AgentWatch] = []
    /// This chat's subagent chats (the list hides them), for the delegation rows' status and model.
    public private(set) var children: [SessionSummary] = []

    private let computerId: String?
    public var isOnActiveComputer: Bool { computerId != nil && store.activeId == computerId }
    private let store: ComputersStore
    private let now: () -> Int64
    private var subscription: UUID?
    /// The re-read scheduled after a turn ends (tests await it instead of sleeping).
    private(set) var reloadTask: Task<Void, Never>?
    /// The `chat:send` of the last prompt, which resolves when its turn ends (tests await it).
    private(set) var sendTask: Task<Void, Never>?
    /// Includes image discovery and Change authorization, so Stop also fences a late dispatch.
    private var imageSendTask: Task<String, Error>?
    /// Events and answers so far, so a re-read can tell whether the cards changed while it waited.
    private var cardChanges = 0
    private var agentStateTask: Task<Void, Never>?
    private var agentStateRead: Task<Void, Never>?
    private var agentStateDirty = false
    private var lastConn: RelayState = .idle

    public init(sessionId: String, store: ComputersStore, now: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }) {
        self.sessionId = sessionId
        self.store = store
        self.computerId = store.activeId
        self.now = now
    }

    /// Start following the computer's events for this chat. A saved copy, if
    /// the phone has one, is on screen at once; the computer's answer then
    /// replaces it in place (the same message ids, so nothing jumps).
    /// Returns the first read, so a caller (a test) can await it; nil when already started.
    @discardableResult
    public func start() -> Task<Void, Never>? {
        guard subscription == nil else { return nil }
        subscription = store.subscribe { [weak self] e in self?.onEvent(e) }
        showSavedCopy()
        let first = Task { await reload(refreshSkills: true, resync: true) }
        pollAgentState()
        return first
    }

    /// While a watch is armed, its chip is re-read every 15 s (the desktop's cadence).
    private func pollAgentState() {
        agentStateTask?.cancel()
        agentStateTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                guard let self, !Task.isCancelled else { return }
                if self.watches.contains(where: { $0.status == .active }) { await self.refreshAgentState() }
                if self.runningByRead, self.running, self.store.conn == .online { await self.reload(resync: true) }
            }
        }
    }

    /// Whether this tool result can change the watches or the child chats: it
    /// belongs to a watch, a clip or a sub-agent call. The result's call is already
    /// in `blocks`; a result whose call we never saw (joined mid-turn) is read, to be safe.
    func changesAgentState(_ result: ToolResult) -> Bool {
        guard let name = blocks.lazy.compactMap({ block -> String? in
            if case .tool(let id, let name, _, _, _, _) = block, id == result.toolCallId { return name } else { return nil }
        }).first else { return true }
        return name == AgentRows.watchTool || name == AgentRows.subagentTool || AgentRows.clipTools.contains(name)
    }

    /// Ask for a re-read of the agent state. One runs at a time; a burst of results
    /// while it is in flight is answered by one more read after it, not one each.
    func requestAgentStateRefresh() {
        agentStateDirty = true
        guard agentStateRead == nil else { return }
        agentStateRead = Task { @MainActor [weak self] in
            while let self, self.agentStateDirty, !Task.isCancelled {
                self.agentStateDirty = false
                await self.refreshAgentState()
            }
            self?.agentStateRead = nil
        }
    }

    /// Re-read what the agent-work rows show beyond the transcript: the watches,
    /// and the child chats when the transcript delegates. Failures keep the last state.
    public func refreshAgentState() async {
        guard let r = try? store.remote() else { return }
        let hasAgent = blocks.contains { if case .tool(_, let name, _, _, _, _) = $0 { return name == AgentRows.subagentTool } else { return false } }
        // Always asked for: a clip, a PR Nekko watches by itself and a Claude Code watcher leave no `agent_watch` call in the chat.
        if let raw = try? await r.call(Channels.sessionWatches, [.string(sessionId)]) { watches = AgentWatch.list(raw) }
        if hasAgent, let raw = try? await r.call(Channels.sessionsSummaries) {
            let id = sessionId
            children = SessionSummary.list(raw).filter { $0.parentSessionId == id }
        }
    }

    /// Cancel one of the chat's watchers and wait until it is gone. Throws what to say when it is not.
    public func cancelWatch(_ id: String) async throws {
        let r = try store.remote(), chat = JSONValue.string(sessionId)
        watches = try await Watchers.cancel([id], list: { AgentWatch.list(try await r.call(Channels.sessionWatches, [chat])) },
                                            cancel: { _ = try await r.call(Channels.sessionCancelWatch, [chat, .string($0)]) })
    }

    /// Paint the saved copy while nothing better is on screen.
    private func showSavedCopy() {
        guard session == nil, let saved = store.transcripts.saved(sessionId) else { return }
        session = saved.session
        savedAt = saved.savedAt
        savedRunning = saved.wasRunning
        store.transcripts.touch(sessionId)
    }

    public func stop() {
        flushDeltas()
        if let subscription { store.unsubscribe(subscription) }
        subscription = nil
        agentStateTask?.cancel()
        agentStateTask = nil
        agentStateRead?.cancel()
        agentStateRead = nil
        agentStateDirty = false
        suggestTask?.cancel()
    }

    /// The connection came back: re-read, in case events were missed.
    public func connectionChanged(_ state: RelayState) {
        defer { lastConn = state }
        if state != .online { confirmed = false }
        if state == .online && lastConn != .online && subscription != nil { Task { await reload(refreshSkills: true, resync: true) } }
    }

    /// Read the chat again. The runnable skills are read with it only when this is the
    /// first read, the connection came back, or none has been read yet; the turn ending,
    /// a card answered or a setting changed do not change them (#3388, audit item 10).
    /// `resync`: the chat was just opened or its connection came back, so events were missed and the
    /// computer's own word on whether a turn runs is taken. Not on other reads: right after `done`
    /// the computer may still list the turn for a moment.
    public func reload(refreshSkills: Bool = false, resync: Bool = false) async {
        flushDeltas()
        let readSkills = refreshSkills || !skillsRead
        let cardChangesBefore = cardChanges
        do {
            let r = try store.remote()
            let pages = r.sessionPages
            async let raw = r.call(pages ? Channels.sessionPage : Channels.sessionGet, [.string(sessionId)])
            async let pendingRaw = orNil { try await r.call(Channels.chatPending) }
            let (s, p) = (try await raw, await pendingRaw)
            // Alongside the rest of the read, and part of it: awaiting a reload awaits these too.
            async let skillsDone: Void = readSkills ? loadSkills() : ()
            // Between turns only: while one runs the live estimate covers it, and the
            // computer is busy with the reply (done, send and session_meta all re-read).
            async let contextRead: Void = loadContext(unless: turn.running)
            guard var session = Session.from(s) else {
                loadError = "This chat was deleted on your computer."
                store.transcripts.remove(sessionId)
                if savedAt != nil {
                    savedAt = nil
                    self.session = nil
                }
                return
            }
            if pages, paged, savedAt == nil, let held = self.session, !held.messages.isEmpty {
                while session.omittedMessages >= held.omittedMessages + held.messages.count,
                      (1..<300).contains(session.messages.count), !Task.isCancelled {
                    guard let more = try? await older(session, via: r) else { break }
                    session = more
                }
            }
            guard !Task.isCancelled, (try? store.remote()) === r else { return }
            let newest = session
            if pages { session = joined(session) }
            paged = pages
            earlierFailed = false
            let mine = PendingInput.map(p)[sessionId]
            let shown = blocks
            // Before the session that shows it: the notice says "with changes" from its first frame.
            store.begunTurns.read(sessionId, session, optionsOf(session), live: turn.running || session.running || session.stoppedReply(now: now()) != nil)
            self.session = session
            savedAt = nil
            readAt = now()
            confirmed = true
            loadError = nil
            // Mid-turn the overlay keeps streaming; mergeLive hides what the
            // re-read session already holds. After the turn the session has it all.
            var t = turn
            let heard = cardChanges != cardChangesBefore
            if resync, !heard, !sending, !isImageChat, !isVoiceChat, !isVideoChat {
                t.running = session.running
                runningByRead = session.running
            }
            if !t.running { t.blocks = [] }
            // The computer's pending inputs are the authority, unless an event or an
            // answer came in while the re-read was in flight: then that is newer than its
            // answer. A stale "nothing pending" took a card down while the computer still
            // waited on it, and a stale "waiting" would bring an answered one back (#1228).
            if cardChanges == cardChangesBefore {
                t.approval = mine?.approval
                t.question = mine?.question
            }
            t.running = t.running || mine != nil
            turn = t
            store.transcripts.save(newest, running: t.running)
            // Keep the ids of what was on screen when the saved transcript replaces the live one.
            let carried = Transcript.carriedIds(shown: shown, next: Transcript.mergeLive(saved: savedBlocks, live: turn.blocks))
            if !carried.isEmpty { shownIds.merge(carried) { a, _ in a } }
            if let outgoingPhotos, session.messages.contains(where: { (shownIds[$0.id] ?? $0.id) == outgoingPhotos.id }) {
                self.outgoingPhotos = nil
            }
            // Rust image turns have no session.activeRun. The phone's authorized
            // monitor view projects chat:running; the raw channel is computer-only.
            // It is capped, so absence cannot prove this chat is idle.
            if isImageChat || isVoiceChat, !sending {
                let readVersion = cardChanges
                if let raw = try? await r.call(Channels.monitorSummary), let summary = MonitorSummary.from(raw),
                   summary.running.contains(where: { $0.id == sessionId }),
                   cardChanges == readVersion, !sending, (try? store.remote()) === r {
                    turn.running = true
                }
            }
            await refreshAgentState()
            _ = await (skillsDone, contextRead)
            askSuggestion()
        } catch {
            // Out of reach: the saved copy (if any) says so itself, under "Saved copy from …".
            showSavedCopy()
            if savedAt != nil, !((error as? RelayError)?.fromComputer ?? false) { return }
            loadError = store.readable(error).localizedDescription
        }
    }

    /// What the agent changed in this chat; the computer refuses unless it allows phones to see changes.
    public func changes() async throws -> PhoneChanges {
        PhoneChanges.from(try await store.remote().call(Channels.changesList, [.string(sessionId)]))
    }

    /// This chat's audit trail: every turn, tool call and approval, and who answered.
    public func auditTrail() async throws -> [AuditEvent] {
        AuditEvent.trail(try await store.remote().call(Channels.auditRead, [.string(sessionId)]))
    }

    /// The suggestion for the box's ghost placeholder: only while the chat is idle and its last
    /// message is still the assistant's one the suggestion was asked after.
    public var suggestedNext: String? {
        guard let suggestion, suggestion.isCurrent(running: running, anchor: ChatSuggestion.anchor(session?.messages ?? [])) else { return nil }
        return suggestion.next
    }

    /// After a turn ends and the chat is re-read, ask the computer for the next message. Never offline,
    /// in an image chat or on the phone's saved copy; any error just means no suggestion.
    private func askSuggestion() {
        guard wantsSuggestion, !running, !isImageChat, !isVoiceChat, savedAt == nil, store.conn == .online,
              let anchor = ChatSuggestion.anchor(session?.messages ?? []), let r = try? store.remote() else { return }
        wantsSuggestion = false
        suggestTask?.cancel()
        let id = sessionId
        suggestTask = Task { [weak self] in
            let raw = try? await r.call(MonitorChannels.chatSuggest, [.string(id)])
            guard let self, !Task.isCancelled, let found = ChatSuggestion.from(raw, messageId: anchor),
                  found.isCurrent(running: self.running, anchor: ChatSuggestion.anchor(self.session?.messages ?? [])) else { return }
            self.suggestion = found
        }
    }

    /// One `context:preview` at a time; a re-read asked for meanwhile is dropped.
    public func loadContext() async {
        guard !readingContext else { return }
        readingContext = true
        defer { readingContext = false }
        guard let r = try? store.remote(), let raw = try? await r.call(MonitorChannels.contextPreview, [.string(sessionId)]),
              let c = ContextUsage.from(raw) else { return }
        context = c
    }
    private var readingContext = false

    /// Privacy Shield's marks for the draft (decision 0141, #2600): the values the
    /// computer will replace before a cloud model reads them. Empty while the shield is
    /// off, the model is local, or the computer is too old to answer.
    public private(set) var privacyMarks: [PrivacyMark] = []
    /// Whether the shield covers this chat, asked with an empty draft, for the model and
    /// shield setting in `key`: a draft leaves the phone only when it would be shielded.
    private var shieldProbe: (key: String, shields: Bool)?

    /// Called a moment after the draft stops changing (the composer waits).
    public func previewPrivacy(_ draft: String) async {
        guard !isImageChat, !isVoiceChat, !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              (draft as NSString).length <= PrivacyChannels.draftChars, let r = try? store.remote() else {
            if !privacyMarks.isEmpty { privacyMarks = [] }
            return
        }
        let key = "\(providerId ?? "")|\(modelId ?? "")|\(runOptions["privacy"].map { "\($0)" } ?? "")"
        if shieldProbe?.key != key {
            let probe = try? await r.call(PrivacyChannels.preview, [.string(sessionId), .string("")])
            shieldProbe = (key, PrivacyPreview.from(probe)?.shields == true)
        }
        guard shieldProbe?.shields == true else {
            if !privacyMarks.isEmpty { privacyMarks = [] }
            return
        }
        guard let raw = try? await r.call(PrivacyChannels.preview, [.string(sessionId), .string(draft)]),
              let preview = PrivacyPreview.from(raw) else { return }
        if preview.marks != privacyMarks { privacyMarks = preview.marks }
    }

    /// The draft was sent or cleared: no marks until the next one.
    public func clearPrivacyMarks() {
        if !privacyMarks.isEmpty { privacyMarks = [] }
    }

    private func loadContext(unless running: Bool) async {
        if !running { await loadContext() }
    }

    /// Tokens in the window now: the computer's count, plus what the running
    /// reply has streamed since (about four characters a token, as the
    /// desktop's live gauge counts), since it is replayed in the next request.
    /// While a reply streams it moves in steps of `contextStep`, so the gauge
    /// redraws a few times a reply rather than on every streamed token (which
    /// also kept the app from ever going idle under UI tests).
    public private(set) var contextTokens: Int64?
    public nonisolated static let contextStep: Int64 = 256

    private func countContext() {
        var next: Int64? = nil
        if let context {
            next = context.usedTokens
            if turn.running {
                let streamed = Int64((liveChars + 3) / 4)
                next = context.usedTokens + streamed / Self.contextStep * Self.contextStep
            }
        }
        if next != contextTokens { contextTokens = next }
    }

    /// The composer ring's reading: the computer's count, or Claude Code's own figure,
    /// against the catalog's window when it has one, plus the streaming reply and the draft.
    public func contextReading(draft: Int64 = 0) -> ContextReading? {
        let reported = session.flatMap { s in s.claudeCodeUsed.map { (used: $0, window: s.claudeCodeWindow) } }
        let catalog = providerId.flatMap { p in store.models[p]?.first { $0.id == modelId }?.contextLength }
        let live = context.flatMap { c in contextTokens.map { $0 - c.usedTokens } } ?? 0
        return ContextReading(usage: context, reported: reported, catalogWindow: catalog, live: live, draft: draft)
    }

    /// The chat's own effort; nil follows the computer's setting.
    public var effort: Effort? { session?.effort.flatMap(Effort.init(rawValue:)).map { Effort.effective($0, for: modelId ?? "") } }

    /// The skills list has been read at least once (a reload skips re-reading it).
    private var skillsRead = false

    public func loadSkills() async {
        guard let r = try? store.remote(), let raw = try? await r.call(Channels.skillsRunnable) else { return }
        guard isOnActiveComputer, (try? store.remote()) === r, !Task.isCancelled else { return }
        skills = SkillSummary.list(raw)
        skillsRead = true
    }

    /// Fold one event; re-reads the saved transcript when the turn ends.
    public func onEvent(_ e: AgentEvent) {
        guard e.sessionId == sessionId else { return }
        cardChanges += 1
        runningByRead = false
        switch e {
        case .text(_, let delta), .reasoning(_, let delta):
            // Streamed text arrives faster than the screen draws. Fold it once per frame.
            guard deltaInterval > 0 else { streamed = delta.utf16.count; break }
            pendingDeltas.append(e)
            pendingDeltaChars += delta.utf16.count
            scheduleDeltaFlush()
            return
        default:
            // Anything else lands after the text before it.
            flushDeltas()
        }
        turn = Transcript.apply(turn, e)
        switch e {
        case .done where promptedTurn:
            promptedTurn = false
            promptReplies += 1
        // A failure or a stop (an error "Stopped") ends the turn without counting it.
        case .error: promptedTurn = false
        default: break
        }
        switch e {
        case .done, .error, .sessionMeta: scheduleReload()
        // A watch is armed or cancelled at a tool result, and a delegation's child appears then.
        // Any other tool's result cannot change either, so it reads nothing.
        case .toolResult(_, let result) where changesAgentState(result): requestAgentStateRefresh()
        // Claude Code started or ended a background watcher.
        case .other(_, "claude_code_background"): requestAgentStateRefresh()
        default: break
        }
    }

    /// How long streamed text waits to be folded in: one display frame. Zero applies
    /// every delta as it arrives. The app sets this from the screen's refresh rate.
    public static var defaultDeltaInterval: TimeInterval = 1.0 / 60
    public var deltaInterval: TimeInterval = ChatModel.defaultDeltaInterval
    private var pendingDeltas: [AgentEvent] = []
    private var pendingDeltaChars = 0
    private var deltaTick: Task<Void, Never>?
    /// How many times streamed text was folded into the turn (one per frame, not per delta).
    public private(set) var deltaApplications = 0

    private func scheduleDeltaFlush() {
        guard deltaTick == nil else { return }
        let nanos = UInt64(deltaInterval * 1_000_000_000)
        deltaTick = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: nanos)
            guard !Task.isCancelled else { return }
            self?.flushDeltas()
        }
    }

    /// Fold the text and reasoning deltas that arrived since the last frame into the
    /// turn in one write: one projection, one set of changes for the view, however many arrived.
    public func flushDeltas() {
        deltaTick?.cancel()
        deltaTick = nil
        guard !pendingDeltas.isEmpty else { return }
        var t = turn
        for e in pendingDeltas { t = Transcript.apply(t, e) }
        streamed = pendingDeltaChars
        pendingDeltas = []
        pendingDeltaChars = 0
        deltaApplications += 1
        turn = t
    }

    private func scheduleReload() {
        reloadTask?.cancel()
        reloadTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 150_000_000)
            guard !Task.isCancelled else { return }
            await self?.reload()
        }
    }

    /// Send a prompt. From this moment until the computer's copy of the chat
    /// lists its `clientMessageId`, it is on the phone's disk (the outbox), so
    /// a crash, iOS ending the app or a dropped connection never loses it.
    /// Offline it waits there and goes when the computer is back; online this
    /// chat sends it at once. Throws when the computer refused it, so the
    /// composer can keep the text. `images` are `data:image/jpeg;base64,…`
    /// URLs. Returns the prompt's `clientMessageId`.
    @discardableResult
    public func send(_ text: String, skill: SkillSummary? = nil, images: [String] = [], attachment: String? = nil) async throws -> String {
        try Task.checkCancellation()
        flushDeltas()
        promptsSent += 1
        // Load the authoritative chat kind before routing. Never guess text for an unread chat.
        if session == nil { await reload() }
        guard store.activeId == computerId else { throw RelayError("This chat belongs to another computer.") }
        guard let currentSession = session else { throw RelayError("Read this chat before sending. Your prompt has not been sent.") }
        if currentSession.chatType == "image" { return try await sendImage(text, skill: skill, images: images) }
        if currentSession.chatType == "voice" { return try await sendVoice(text, skill: skill, images: images, attachment: attachment) }
        let outbox = store.outbox
        let id = outbox.newId()
        guard store.conn == .online, let r = try? store.remote() else {
            outbox.add(chatId: sessionId, text: text, skill: skill, images: images, id: id)
            return id
        }
        // Anything already waiting for this chat goes first, in order.
        if !outbox.items(for: sessionId).isEmpty {
            outbox.add(chatId: sessionId, text: text, skill: skill, images: images, id: id)
            store.flushOutbox()
            return id
        }
        outbox.add(chatId: sessionId, text: text, skill: skill, images: images, id: id, direct: true)
        if turn.running {
            // Same as the desktop: a prompt sent mid-run waits its turn.
            do {
                let raw = try await callWithId(r, Channels.chatQueue, id) { cid in
                    [.string(self.sessionId), queuePrompt(text: text, skill: skill, images: images, clientMessageId: cid)]
                }
                if let s = Session.from(raw) { session = joined(s) }
                // Listed (confirmed by the didSet), or a computer too old to list it: done either way.
                outbox.drop(id)
            } catch let e as RelayError where e.fromComputer {
                outbox.drop(id)
                throw store.readable(e)
            } catch {
                // No answer: the outbox finds out, with the same id, when the computer is back.
                outbox.endDirect(id)
            }
            return id
        }
        let (providerId, modelId) = Self.resolveModel(session, store.defaults)
        guard let providerId, let modelId else {
            outbox.drop(id)
            throw RelayError("Choose a default model on your computer first.")
        }
        let at = now()
        let shown = skill.map { "/\($0.name) \(text)".trimmingCharacters(in: .whitespaces) } ?? text
        outgoingPhotos = images.isEmpty ? nil : ("pending-\(at)", images)
        promptedTurn = true
        store.begunTurns.sending(sessionId, currentSession, optionsOf(currentSession))
        turn = LiveTurn(running: true, blocks: [.user(id: "pending-\(at)", text: shown, at: at, images: images.count)], startedAt: at)
        sending = true
        // Resolves only when the whole turn ends; the events carry the progress.
        sendTask = Task { @MainActor in
            defer { self.sending = false }
            do {
                _ = try await self.callWithId(r, Channels.chatSend, id, timeout: turnTimeout) { cid in
                    [sendOptions(sessionId: self.sessionId, providerId: providerId, modelId: modelId, text: text, skill: skill,
                                 images: images, clientMessageId: cid)]
                }
                // The turn ended. The re-read confirms the prompt; if the chat
                // doesn't list it, the outbox settles it (a refusal comes back as a draft).
                await self.reload()
                if outbox.direct.contains(id) {
                    outbox.endDirect(id)
                    self.store.flushOutbox()
                }
            } catch {
                self.flushDeltas()
                self.promptedTurn = false
                self.store.begunTurns.notSent(self.sessionId)
                var t = self.turn
                let started = t.blocks.contains { $0.id != "pending-\(at)" }
                if !started {
                    t.blocks.removeAll { $0.id == "pending-\(at)" }
                    self.outgoingPhotos = nil
                }
                t.running = false
                if let e = error as? RelayError, e.fromComputer {
                    // The computer turned it down: the prompt goes back to the composer.
                    outbox.drop(id)
                    if !started { self.unsent = UnsentPrompt(text: text, skill: skill, images: images) }
                    t.error = self.store.readable(e).localizedDescription
                } else {
                    // No answer (the connection dropped): it may or may not have
                    // arrived. The outbox sends it again with the same id once the
                    // computer is back, and the computer takes it only once.
                    outbox.endDirect(id)
                }
                self.turn = t
            }
        }
        return id
    }

    public var isImageChat: Bool { session?.chatType == "image" }
    public var isVoiceChat: Bool { session?.chatType == "voice" }
    /// A Video chat is an agent chat whose clips use the chat's video model and shape (`imageParams`).
    public var isVideoChat: Bool { session?.chatType == "video" }

    /// Files already attached to this chat that `task` can use, newest first, by name.
    public func attachedNames(for task: VoiceTask) -> [String] { VoiceAttachments.names(of: session?.attachedPaths ?? [], for: task) }

    /// A Video chat's model and shape, saved on the chat (`session:setOptions`, agent class, so no proof).
    public func setVideoParams(_ params: ImageChatParams) async throws {
        guard isVideoChat, !running, !sending, store.conn == .online else {
            throw RelayError("Reconnect and wait for this to finish before changing its video settings.")
        }
        guard params.modelId != nil, params.shapeValid else { throw RelayError("Choose a video model and a shape the computer accepts.") }
        let r = try store.remote()
        let saved = try await r.call(Channels.sessionSetOptions, [.string(sessionId), params.videoOptions])
        guard let confirmed = Session.from(saved), confirmed.chatType == "video", confirmed.imageParams?.modelId == params.modelId,
              confirmed.imageParams?.width == params.width, confirmed.imageParams?.height == params.height else {
            throw RelayError("The computer did not save the video settings. Update Nekko Agent on the computer.")
        }
        await reload()
    }

    /// Change what this chat is (the mode chip: Chat, Photo, Video or Voice; `multimodal` is Chat). Its messages stay.
    /// A mode with no settings yet starts in its starred configuration, as on the desktop.
    public func setChatType(_ type: String) async throws {
        guard savedAt == nil, !running, !sending, store.conn == .online else {
            throw RelayError("Reconnect and wait for this to finish before changing the mode.")
        }
        let saved = try await store.remote().call(Channels.sessionSetOptions, [.string(sessionId),
            .object(["chatType": .string(type), "configurationsOpen": .bool(type != "multimodal")])])
        guard let confirmed = Session.from(saved), (confirmed.chatType ?? "multimodal") == type else {
            throw RelayError("The computer did not change the mode. Update Nekko Agent on the computer.")
        }
        await reload()
        let settings = store.pcSettings
        if let mode = configurationMode, mode == .voice ? session?.voiceParams == nil : session?.imageParams == nil,
           let id = settings.defaultMediaConfigurations[mode], let starred = settings.mediaConfigurations.first(where: { $0.id == id }) {
            try await applyConfiguration(starred)
        }
    }

    /// Remember whether this chat's Configurations panel is open (`configurationsOpen`, as the desktop keeps it). A failure is not worth a message.
    public func setConfigurationsOpen(_ open: Bool) async {
        guard savedAt == nil, store.conn == .online, let r = try? store.remote() else { return }
        _ = try? await r.call(Channels.sessionSetOptions, [.string(sessionId), .object(["configurationsOpen": .bool(open)])])
    }

    /// Put one of the computer's saved configurations on this chat. The computer does the merge and answers with the chat.
    public func applyConfiguration(_ config: MediaConfiguration) async throws {
        guard !running, !sending, store.conn == .online else {
            throw RelayError("Reconnect and wait for this to finish before applying a configuration.")
        }
        let r = try store.remote()
        let saved = try await r.call(Channels.mediaConfigurationsApply, MediaConfiguration.applyArgs(chatId: sessionId, configId: config.id))
        guard Session.from(saved)?.id == sessionId else {
            throw RelayError("The computer did not apply that configuration. Update Nekko Agent on the computer.")
        }
        await reload()
    }

    /// The configuration mode of this chat's panel, nil for an ordinary chat.
    public var configurationMode: MediaConfiguration.Mode? {
        if isVoiceChat { return .voice }
        if isImageChat { return .photo }
        if isVideoChat { return .video }
        return nil
    }

    /// Save this chat's current settings (as the computer holds them: the panel's changes are saved first) under `name`.
    public func saveConfiguration(name: String) async throws {
        guard let mode = configurationMode, savedAt == nil, !running, !sending, store.conn == .online else {
            throw RelayError("Reconnect and wait for this to finish before saving a configuration.")
        }
        try await store.writeMediaConfigurations(Channels.mediaConfigurationsSave, MediaConfiguration.saveArgs(chatId: sessionId, mode: mode, name: name))
    }

    /// Start new chats of this mode with `config`, or with none (nil clears the star).
    public func setDefaultConfiguration(_ mode: MediaConfiguration.Mode, to config: MediaConfiguration?) async throws {
        guard store.conn == .online else { throw RelayError("Reconnect to change the default.") }
        try await store.writeMediaConfigurations(Channels.mediaConfigurationsSetDefault, MediaConfiguration.setDefaultArgs(mode: mode, configId: config?.id))
    }

    public func deleteConfiguration(_ config: MediaConfiguration) async throws {
        guard store.conn == .online else { throw RelayError("Reconnect to delete a configuration.") }
        try await store.writeMediaConfigurations(Channels.mediaConfigurationsDelete, MediaConfiguration.deleteArgs(configId: config.id))
    }

    /// Read a part or line again, switch takes, or redo all: one signed Change call, then the chat is read again so
    /// the card shows the new takes. The recording is fetched again when it is played or saved.
    public func redoVoice(_ request: (channel: String, args: [JSONValue])?) async throws {
        guard isVoiceChat, savedAt == nil, !running, !sending, store.conn == .online else {
            throw RelayError("Reconnect and wait for this to finish before reading it again.")
        }
        guard let request else { throw RelayError("Those words or that voice are outside what the computer accepts.") }
        sending = true
        defer { sending = false }
        do {
            _ = try await store.call(change: request.channel, request.args, timeout: turnTimeout)
        } catch {
            await reload()
            throw store.readable(error)
        }
        await reload()
    }

    /// Voice settings are saved on the chat (`session:setOptions`, agent class), so fractions such as 1.25 are fine.
    public func setVoiceParams(_ params: VoiceChatParams) async throws {
        guard isVoiceChat, !running, !sending, store.conn == .online else {
            throw RelayError("Reconnect and wait for this to finish before changing its voice settings.")
        }
        guard params.valid else { throw RelayError("These voice settings are outside what the computer accepts.") }
        let r = try store.remote()
        let saved = try await r.call(Channels.sessionSetOptions, [.string(sessionId), params.sessionOptions])
        guard let confirmed = Session.from(saved), confirmed.chatType == "voice", confirmed.voiceParams == params else {
            throw RelayError("The computer did not save the voice settings. Update Nekko Agent on the computer.")
        }
        await reload()
    }

    /// Run the chat's task on the computer. Narrate reads `text`; the other tasks work on the recording this
    /// phone uploaded (the computer picks the chat's own upload, never a path). The request carries no
    /// settings: the chat's saved ones are used. Never queued as text.
    private func sendVoice(_ text: String, skill: SkillSummary?, images: [String], attachment: String?) async throws -> String {
        guard skill == nil, images.isEmpty else { throw RelayError("Voice chats take words and a recording, not skills or photos.") }
        let params = session?.voiceParams ?? VoiceChatParams()
        guard params.valid else { throw RelayError("These voice settings are outside what the computer accepts.") }
        if params.task == .convert, params.voiceId == nil { throw RelayError("Choose the voice to convert to first.") }
        // Narrate reads typed words, or a text or Markdown file attached to the chat when nothing is typed.
        let typed = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if params.task == .narrate, !typed, !(attachment.map(VoiceAttachments.isScript) ?? false) {
            throw RelayError("Write or paste something to read aloud, or attach a text or Markdown file.")
        }
        // Typed words are the script: the file is only named when there are none (as on the desktop).
        var named = params.task == .narrate && typed ? nil : attachment
        guard store.conn == .online else { throw RelayError("Reconnect to run this on your computer. Voice work is never queued as text.") }
        guard !running, !sending, session?.running != true else { throw RelayError("Wait for this to finish, or stop it first.") }
        // The computer may have kept an upload under another name when one of that name was there (`name-2`):
        // read the chat's files again and take the name it holds, else the newest that fits the task.
        if named != nil {
            await reload()
            let names = attachedNames(for: params.task)
            if let n = named, !names.contains(n) { named = params.task == .narrate ? names.first : nil }
            if params.task == .narrate, named == nil { throw RelayError("That file is not attached to this chat any more. Attach it again.") }
        }
        let request = params.turn(sessionId: sessionId, prompt: text, attachment: named)
        let r = try store.remote()
        sending = true
        flushDeltas()
        let at = now()
        let shown = typed ? text : (named ?? params.task.rawValue)
        turn = LiveTurn(running: true, blocks: [.user(id: "pending-voice-\(at)", text: shown, at: at, images: 0)], startedAt: at)
        let task = Task { @MainActor in
            do {
                guard try store.remote() === r else { throw RelayError("The selected computer changed. Your request has not been sent.") }
                _ = try await store.call(change: Channels.chatVoiceTurn, [request], timeout: turnTimeout)
                try Task.checkCancellation()
                await reload()
                if let error = turn.error { throw RelayError(error, fromComputer: true) }
                store.reloadList()
                return "voice-\(now())"
            } catch {
                await reload()
                throw store.readable(error)
            }
        }
        imageSendTask = task
        defer { imageSendTask = nil; sending = false; turn.running = false }
        return try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
        }
    }

    public func setImageParams(_ params: ImageChatParams) async throws {
        guard isImageChat, !running, !sending, store.conn == .online else {
            throw RelayError("Reconnect and wait for this image turn to finish before changing its settings.")
        }
        let r = try store.remote()
        let models = try await store.loadImageModels()
        guard params.valid, models.contains(where: { $0.id == params.modelId }) else {
            throw RelayError("Choose an available local image model and valid image settings.")
        }
        guard try store.remote() === r else { throw RelayError("The selected computer changed.") }
        let saved = try await r.call(Channels.sessionSetOptions, [.string(sessionId), params.sessionOptions])
        guard let confirmed = Session.from(saved), confirmed.chatType == "image", confirmed.imageParams == params else {
            throw RelayError("The host did not save image settings. Re-read this chat before generating.")
        }
        await reload()
    }

    /// No image outbox: the host has no exactly-once image-turn contract. A lost
    /// answer is ambiguous, so re-read rather than automatically replaying as text.
    private func sendImage(_ text: String, skill: SkillSummary?, images: [String]) async throws -> String {
        guard skill == nil else { throw RelayError("Image generation accepts a text prompt only. Remove attachments and skills first.") }
        // Photos make it an edit (decision 0069). Whether the chosen model can edit is the computer's call:
        // it refuses with the reason, so the phone keeps no model capability list.
        try Self.checkPhotosToEdit(images)
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw RelayError(images.isEmpty ? "Describe the image to generate." : "Describe the change to make.")
        }
        guard store.conn == .online, store.imageGeneration else {
            throw RelayError("Reconnect to an image-capable computer to generate. Your draft stays here; it will not be sent as text.")
        }
        guard !running, !sending, session?.running != true else { throw RelayError("Wait for this image to finish, or stop it before sending another prompt.") }
        guard let params = session?.imageParams, params.valid else {
            throw RelayError("Choose valid Image settings first. Existing Change proofs require a whole-number CFG; fractional settings are never rounded silently.")
        }
        let r = try store.remote()
        // Reserve before discovery's first await: a second send must not pass the same guard.
        sending = true
        flushDeltas()
        turn = LiveTurn(running: true, blocks: [], startedAt: now())
        let task = Task { @MainActor in
            do {
                let models = try await store.loadImageModels()
                try Task.checkCancellation()
                guard models.contains(where: { $0.id == params.modelId }) else { throw RelayError("This image model is unavailable. Choose a local image model.") }
                guard try store.remote() === r else { throw RelayError("The selected computer changed. Your prompt has not been sent.") }
                _ = try await store.call(change: Channels.chatGenerateImage, [params.generation(sessionId: sessionId, prompt: text, images: images)], timeout: turnTimeout)
                try Task.checkCancellation()
                await reload()
                // Rust image turns can emit an error and still resolve the RPC with null.
                // Returning success here would make the composer discard the failed prompt.
                if let error = turn.error { throw RelayError(error, fromComputer: true) }
                store.reloadList()
                return "image-\(now())"
            } catch {
                await reload()
                throw store.readable(error)
            }
        }
        imageSendTask = task
        defer { imageSendTask = nil; sending = false; turn.running = false }
        return try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
        }
    }

    /// Photos an image chat can send to edit: at most four PNG, JPEG or WebP
    /// data URLs, the first with a readable size (the edit takes its shape).
    nonisolated static func checkPhotosToEdit(_ images: [String]) throws {
        guard images.count <= PhotoEdit.maxPhotos else { throw RelayError("A message takes four photos at most.") }
        guard images.allSatisfy(PhotoEdit.accepts) else { throw RelayError("Only PNG, JPEG and WebP photos can be edited.") }
        guard PhotoEdit.fitsTotal(images) else {
            throw RelayError("These photos are too large to send together (6 MB at most). Remove one and try again.")
        }
        if let first = images.first, PhotoEdit.size(of: first) == nil { throw RelayError("That photo couldn’t be read. Try another one.") }
    }

    /// The id the computer saved a reply under (a shown id can be a live one until the chat is re-read).
    public func savedMessageId(_ messageId: String) -> String { shownIds.first { $0.value == messageId }?.key ?? messageId }

    /// The computers store this chat reads through (the views fetch a voice reply's files with it).
    public var computers: ComputersStore { store }

    /// Image and Voice chats run on the computer with no model: no modes, no queue, no skills, no suggestions.
    public var isMediaChat: Bool { isImageChat || isVoiceChat }

    /// A voice chat's reply: files to play or save, narration parts, transcript. Nil for anything else.
    public func voiceReply(_ messageId: String) -> VoiceReply? {
        guard isVoiceChat else { return nil }
        let savedId = shownIds.first { $0.value == messageId }?.key ?? messageId
        return session?.messages.first { $0.id == savedId && $0.role == "assistant" }?.voice
    }

    /// How a reply's picture was made; nil for anything that isn't a made picture.
    public func generated(_ messageId: String) -> GeneratedPicture? {
        let savedId = shownIds.first { $0.value == messageId }?.key ?? messageId
        return session?.messages.first { $0.id == savedId && $0.role == "assistant" }?.generated
    }

    /// Edit sits under a made picture in a live image chat, as on the desktop:
    /// a reply with pictures and `generated`, never a clip (`generated.video`),
    /// never in a saved copy.
    public func canEdit(_ messageId: String) -> Bool {
        guard isImageChat, savedAt == nil, let g = generated(messageId), !g.isClip else { return false }
        return !photos(messageId).isEmpty
    }

    /// A made picture to edit, as large as the computer sends it (`session:photo`),
    /// else the small copy already here. The caller scales it (`PhotoEdit.maxEdge`)
    /// and puts it in the message box (`attach`); it is never sent by itself.
    public func pictureToEdit(_ messageId: String, _ index: Int) async throws -> String {
        if let full = try? await fullPhoto(messageId, index), !full.isEmpty { return full }
        let small = photos(messageId)
        guard small.indices.contains(index), !small[index].isEmpty else {
            throw RelayError("Your computer didn’t send that picture. Try again when it’s online.")
        }
        return small[index]
    }

    /// `channel` with the prompt's `clientMessageId`. A computer from before
    /// exactly-once delivery refuses the unknown key: then the prompt goes
    /// as before, without it, and the outbox lets go of it (it could not tell
    /// whether a resend would run twice).
    private func callWithId(_ r: RemoteConnection, _ channel: String, _ id: String, timeout: TimeInterval? = nil,
                            _ args: (String?) -> [JSONValue]) async throws -> JSONValue {
        do {
            return try await r.call(channel, args(id), timeout: timeout)
        } catch let e as RelayError where e.fromComputer && Outbox.isOldComputer(e) {
            store.outbox.drop(id)
            return try await r.call(channel, args(nil), timeout: timeout)
        }
    }

    /// The computer's copy of this chat lists the prompt: it was delivered.
    public func delivered(_ clientMessageId: String) -> Bool {
        session?.clientMessageIds.contains(clientMessageId) == true
    }

    /// Carry on the reply that stopped early (Retry, Continue) from the work it saved: no new message.
    /// Only while the computer answers; it never waits in the outbox, where it would restart work later unasked.
    public func resume() throws {
        flushDeltas()
        guard !turn.running, !sending else { return }
        guard store.activeId == computerId else { throw RelayError("This chat belongs to another computer.") }
        guard store.conn == .online, savedAt == nil, let r = try? store.remote() else { throw RelayError("Reconnect to carry on this reply.") }
        let (providerId, modelId) = Self.resolveModel(session, store.defaults)
        guard let providerId, let modelId else { throw RelayError("Choose a default model on your computer first.") }
        if let session { store.begunTurns.resuming(sessionId, session, optionsOf(session)) }
        turn = LiveTurn(running: true, blocks: [], startedAt: now())
        sending = true
        sendTask = Task { @MainActor in
            defer { self.sending = false }
            do {
                _ = try await r.call(Channels.chatSend, [sendOptions(sessionId: self.sessionId, providerId: providerId, modelId: modelId, text: "", resume: true)],
                                     timeout: turnTimeout)
                await self.reload()
            } catch {
                self.flushDeltas()
                var t = self.turn
                t.running = false
                // No answer (the connection dropped): the re-read on reconnect says how it went.
                if let e = error as? RelayError, e.fromComputer { t.error = self.store.readable(e).localizedDescription }
                self.turn = t
            }
        }
    }

    private func optionsOf(_ session: Session) -> [JSONValue] {
        let (providerId, modelId) = Self.resolveModel(session, store.defaults)
        return BegunTurns.options(session, providerId: providerId, modelId: modelId)
    }

    /// The chat's settings were changed since the stopped turn began: Continue runs with them.
    public var optionsChanged: Bool {
        guard let session else { return false }
        return store.begunTurns.changed(sessionId, session, optionsOf(session))
    }

    /// Edit message: the chat is cut back to before `prompt` on the computer, then `text` is sent in its
    /// place with the prompt's own photos and skill. Everything that can be refused is checked before the cut.
    public func editPrompt(_ prompt: ChatMessage, text: String) async throws {
        flushDeltas()
        guard !turn.running, !sending else { throw RelayError("Wait for this reply to finish first.") }
        guard canCarryOn, let r = try? store.remote() else { throw RelayError("Reconnect to edit this message.") }
        let (providerId, modelId) = Self.resolveModel(session, store.defaults)
        guard providerId != nil, modelId != nil else { throw RelayError("Choose a default model on your computer first.") }
        guard store.outbox.items(for: sessionId).isEmpty else { throw RelayError("Send or delete the prompts waiting on this phone first.") }
        var images: [String] = []
        for (i, small) in prompt.images.enumerated() {
            let full = (try? await r.call(Channels.sessionPhoto, [.string(sessionId), .string(prompt.id), .int(Int64(i))]))?.string
            if let photo = full ?? (small.isEmpty ? nil : small) { images.append(photo) }
        }
        do {
            _ = try await r.call(Channels.sessionTruncate, [.string(sessionId), .string(prompt.id)])
        } catch { throw store.readable(error) }
        // Cut: from here the words must not be lost. A refused send hands them back to the message box itself.
        let skill = prompt.skill.map { SkillSummary(name: $0.name) }
        let task = Task { @MainActor in
            await self.reload()
            do { _ = try await self.send(text, skill: skill, images: images) } catch {
                self.handBack(UnsentPrompt(text: text, skill: skill, images: images))
                throw error
            }
        }
        try await task.value
    }

    /// This chat only shows here: the phone's saved copy, a sub-agent's own transcript, or an archived chat.
    public var readOnly: Bool {
        savedAt != nil || session?.parentSessionId != nil || store.summaries.first { $0.id == sessionId }?.archived == true
    }

    /// Retry or Continue would reach the computer.
    public var canCarryOn: Bool { !readOnly && !isMediaChat && store.conn == .online && store.activeId == computerId }

    /// `error` is the failure the stopped-reply notice already shows.
    public func stoppedReplySays(_ error: String) -> Bool {
        guard loadError == nil, let stopped = stoppedReply(now: now()) else { return false }
        return error == stopped.message || (stopped.kind == .paused && error == "Stopped")
    }

    /// Why this chat's last reply ended early, once nothing runs or waits on the person.
    public func stoppedReply(limits: ProviderLimits? = nil, now: Int64) -> StoppedReply? {
        guard !turn.running, !sending, turn.approval == nil, turn.question == nil else { return nil }
        return session?.stoppedReply(limits: limits, now: now)
    }

    public func abort() {
        flushDeltas()
        // A stopped reply never counts toward the star ask, whatever event ends it.
        promptedTurn = false
        imageSendTask?.cancel()
        guard let r = try? store.remote() else { return }
        let id = sessionId
        Task { _ = try? await r.call(Channels.chatAbort, [.string(id)]) }
    }

    /// Guarded policy changes still require a live connection and fresh authentication.
    public static let reconnectToAnswer = "Reconnect to answer here. Open the chat to keep a pending response."

    public var responseMessages: [ResponseMessage] {
        store.activeId == computerId ? store.responses.messages(for: sessionId) : []
    }
    public var responseApproval: Approval? {
        guard let a = turn.approval, !store.responses.contains(sessionId, approval: a) else { return nil }
        return a
    }
    public var responseQuestion: AskRequest? {
        guard let q = turn.question, !store.responses.contains(sessionId, question: q) else { return nil }
        return q
    }
    public func retryResponse(_ id: String) {
        guard store.activeId == computerId else { return }
        store.responses.retry(id)
        if store.conn != .online { store.reconnect() }
    }
    public func cancelResponse(_ id: String) {
        guard store.activeId == computerId else { return }
        store.responses.cancel(id)
    }

    public func approve(_ ok: Bool) async throws {
        flushDeltas()
        guard store.activeId == computerId else { throw RelayError("This chat belongs to another computer.") }
        guard let a = responseApproval else { return }
        store.responses.approve(sessionId, approval: a, ok: ok)
        await store.responses.flush()
        if responseMessages.contains(where: { $0.callId == a.call.id && $0.status == "sent" }) {
            if turn.approval?.call.id == a.call.id { turn.approval = nil }
            cardChanges += 1
        }
    }

    /// Only MCP tools offer "Always allow this tool" (decision 0054): their server
    /// alone says what they do, so the egress gate asks for each one in a chat
    /// that read untrusted content. `offersToolScope` on the desktop.
    public static func offersAlwaysAllow(_ call: ToolCall) -> Bool { call.name.hasPrefix("mcp__") }

    /// Tools this phone saved for this chat since its copy of the session was
    /// read: a second "Always allow" in the same turn keeps the first.
    private var allowedHere: [String] = []

    /// The chat's always-allowed MCP tools as far as this phone knows.
    public var allowedMcpTools: [String] {
        var seen = Set<String>()
        return ((session?.allowedMcpTools ?? []) + allowedHere).filter { seen.insert($0).inserted }
    }

    /// "Always allow this tool": save the waiting MCP tool in this chat's
    /// `allowedMcpTools`, then release the call, as the desktop does. The
    /// option is guarded on the computer (`PHONE_GUARDED_OPTION_KEYS`), so it
    /// goes signed, with Face ID or the passcode and a step-up when the
    /// computer asks (`call(guarded:)`). Nothing is approved unless the save
    /// went through, and the chat never switches to YOLO.
    public func alwaysAllowTool() async throws {
        guard let a = turn.approval else { return }
        guard Self.offersAlwaysAllow(a.call) else { throw RelayError("Only an MCP tool can be always allowed.") }
        guard store.conn == .online else { throw RelayError(Self.reconnectToAnswer) }
        let allowed = allowedMcpTools.contains(a.call.name) ? allowedMcpTools : allowedMcpTools + [a.call.name]
        turn.approval = nil
        cardChanges += 1
        do {
            _ = try await store.call(guarded: Channels.sessionSetOptions,
                                     [.string(sessionId), .object(["allowedMcpTools": .array(allowed.map(JSONValue.string))])])
            allowedHere = allowed
            _ = try await store.remote().call(Channels.toolApprove, [.string(sessionId), .string(a.call.id), .bool(true)])
        } catch {
            // The computer is still waiting: keep the card so the user can try again.
            if turn.approval == nil { turn.approval = a }
            throw store.readable(error)
        }
    }

    /// An MCP tool's name for people: `mcp__slack__post_message` reads "Post
    /// message (Slack)", as `toolPickerLabel` on the desktop.
    public static func mcpToolLabel(_ name: String) -> String {
        func humanize(_ s: String) -> String {
            let words = s.replacingOccurrences(of: "([a-z0-9])([A-Z])", with: "$1 $2", options: .regularExpression)
                .replacingOccurrences(of: "[_./:-]+", with: " ", options: .regularExpression)
                .split(separator: " ").joined(separator: " ")
            return words.isEmpty ? "Unnamed tool" : words.prefix(1).uppercased() + words.dropFirst()
        }
        let parts = name.components(separatedBy: "__")
        guard name.hasPrefix("mcp__"), parts.count >= 3 else { return humanize(name) }
        let server = parts[1].isEmpty ? "MCP" : parts[1]
        return "\(humanize(parts.dropFirst(2).joined(separator: " "))) (\(humanize(server)))"
    }

    /// The recipients this chat writes to without asking (decision 0063), as the computer last said.
    public var knownRecipients: [String] { session?.knownRecipients ?? [] }

    /// What this chat no longer asks about, for its "Allowed without asking" list.
    public var hasGrants: Bool { !allowedMcpTools.isEmpty || !knownRecipients.isEmpty }

    /// Changing what a chat allows needs the computer: the gate signs it there.
    public static let reconnectToChangeGrants = "Reconnect to change what this chat allows."

    /// Take back "Always allow this tool": the tool's next call in this chat asks
    /// again, the next call of a running turn included. Signed with Face ID or
    /// the passcode, as saving it was (`PHONE_GUARDED_OPTION_KEYS`).
    public func revokeAlwaysAllowed(_ tool: String) async throws {
        guard store.conn == .online else { throw RelayError(Self.reconnectToChangeGrants) }
        let left = allowedMcpTools.filter { $0 != tool }
        _ = try await store.call(guarded: Channels.sessionSetOptions,
                                 [.string(sessionId), .object(["allowedMcpTools": .array(left.map(JSONValue.string))])])
        allowedHere.removeAll { $0 == tool }
        await reload()
    }

    /// Forget a recipient: the next call that writes to it asks again. Signed,
    /// since the computer's gate cannot tell taking one back from adding one.
    public func forgetRecipient(_ recipient: String) async throws {
        guard store.conn == .online else { throw RelayError(Self.reconnectToChangeGrants) }
        let left = knownRecipients.filter { $0 != recipient }
        _ = try await store.call(guarded: Channels.sessionSetOptions,
                                 [.string(sessionId), .object(["knownRecipients": .array(left.map(JSONValue.string))])])
        await reload()
    }

    // MARK: Environment: folders and repositories (#2415)

    /// Adds a saved folder to this chat's supporting folders (the primary stays; a phone cannot
    /// change it). Does nothing when the chat already has it.
    private func include(folderId id: String) async throws {
        guard let s = session else { throw RelayError("This chat isn’t loaded yet.") }
        guard let ids = ChatEnvironment.supporting(adding: id, primary: s.workspaceId, supporting: s.supportingWorkspaceIds) else { return }
        _ = try await store.call(change: Channels.sessionSetSupportingWorkspaces, [.string(sessionId), .array(ids.map(JSONValue.string))])
        await reload()
    }

    private func requireOwnComputer() throws {
        guard store.activeId == computerId else { throw RelayError("This chat belongs to another computer.") }
        guard store.conn == .online else { throw RelayError("Connect to the computer to change this chat’s folders.") }
    }

    /// An `addFolder` option: saves the folder at `path` and adds it to this chat. Returns the note
    /// for the answer, or "" when there is nothing to add (the chat has it, or it is a managed checkout).
    public func addFolder(path: String) async throws -> String {
        try requireOwnComputer()
        if ChatEnvironment.isManagedCheckout(path) { return "" }
        if let s = session, ChatEnvironment.isInChat(path: path, primary: s.workspaceId, supporting: s.supportingWorkspaceIds, folders: store.workspaces) { return "" }
        guard let folder = try await store.addWorkspaceFolder(path: path) else {
            throw RelayError("Couldn’t add \(path): the computer doesn’t list it as a folder.")
        }
        try await include(folderId: folder.id)
        return ChatEnvironment.note(folder: folder.name, at: folder.path ?? path)
    }

    /// "Choose the folder…" (`pickFolder`): the computer's saved folders this chat does not have yet,
    /// read fresh. A phone cannot browse the computer's disk (`dir:list` is never allowed), so a
    /// folder not saved there is typed as a path (`addTypedFolder`).
    public func foldersToPick() async throws -> [WorkspaceFolder] {
        try requireOwnComputer()
        let saved = try await store.refreshWorkspaces()
        guard let s = session else { throw RelayError("This chat isn’t loaded yet.") }
        return ChatEnvironment.pickable(saved, primary: s.workspaceId, supporting: s.supportingWorkspaceIds)
    }

    /// A saved folder picked on the phone, added by its id (its path is not sent back). Returns the note.
    public func addSavedFolder(_ folder: WorkspaceFolder) async throws -> String {
        try requireOwnComputer()
        try await include(folderId: folder.id)
        return ChatEnvironment.note(folder: folder.name, at: folder.path ?? folder.name)
    }

    /// A path typed on the phone: saved on the computer and added, as `addFolder`. One the chat
    /// already has is still named for the agent, since the person picked it.
    public func addTypedFolder(_ path: String) async throws -> String {
        let p = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !p.isEmpty else { throw RelayError("Type the folder’s path on the computer.") }
        let note = try await addFolder(path: p)
        if !note.isEmpty { return note }
        let known = store.workspaces.first { f in f.path.map { ChatEnvironment.samePath($0, p) } == true }
        let name = known?.name ?? p.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? p
        return ChatEnvironment.note(folder: name, at: known?.path ?? p)
    }

    /// Clones (or reuses) a repository on the computer and adds it to this chat. Returns the note for
    /// the answer. Throws `RepoFolderNeeded` when no repositories folder is chosen on the computer.
    public func addRepository(_ repo: RemoteRepo) async throws -> String {
        try requireOwnComputer()
        switch try await store.cloneRepo(repo, sessionId: sessionId) {
        case .needsFolder(let suggested):
            throw RepoFolderNeeded(suggested: suggested)
        case .sandbox:
            await reload()
            return ChatEnvironment.note(repository: repo.fullName, at: RepoText.sandboxPlace)
        case .cloned(_, let folderId, let path, _):
            if let folderId { try await include(folderId: folderId) }
            return ChatEnvironment.note(repository: repo.fullName, at: path)
        }
    }

    public func answer(_ answers: [AskAnswer]) async throws {
        flushDeltas()
        guard store.activeId == computerId else { throw RelayError("This chat belongs to another computer.") }
        guard let q = responseQuestion else { return }
        store.responses.answer(sessionId, question: q, answers: answers)
        await store.responses.flush()
        if responseMessages.contains(where: { $0.callId == q.callId && $0.status == "sent" }) {
            if turn.question?.callId == q.callId { turn.question = nil }
            cardChanges += 1
        }
    }

    /// Put a prompt back in the composer (it couldn't be sent from elsewhere).
    public func handBack(_ prompt: UnsentPrompt) { unsent = prompt }

    /// Text to add to the message box (a quoted line from Changes), taken once by the composer.
    public private(set) var insert: String?
    public func quote(_ text: String) { insert = text }
    public func takeInsert() -> String? {
        defer { insert = nil }
        return insert
    }

    /// Photos dropped on the chat (from the other pane, or another app), as
    /// JPEG data URLs: taken once by the composer, never sent by the drop.
    public private(set) var insertImages: [String] = []
    public func attach(images: [String]) { insertImages += images }
    public func takeImages() -> [String] {
        defer { insertImages = [] }
        return insertImages
    }

    /// The prompt to put back in the composer after a failed send, once.
    public func takeUnsent() -> UnsentPrompt? {
        defer { unsent = nil }
        return unsent
    }

    /// Change this chat's model, effort or tool policy on the computer.
    public func setOptions(providerId: String? = nil, modelId: String? = nil, mode: PcSettings.ChatMode? = nil, effort: Effort? = nil) async throws {
        guard !isImageChat, !isVoiceChat else { throw RelayError("Use the chat’s settings to choose its model or voice.") }
        var o: [String: JSONValue] = [:]
        if let providerId { o["providerId"] = .string(providerId) }
        if let modelId { o["modelId"] = .string(modelId) }
        if let mode { o["mode"] = .string(mode.rawValue) }
        if let choice = effort ?? (modelId == nil ? nil : self.effort) {
            o["effort"] = .string(Effort.effective(choice, for: modelId ?? self.modelId ?? "").rawValue)
        }
        guard !o.isEmpty else { return }
        // Raising the mode (fewer approvals) needs Face ID; the computer says when.
        _ = try await store.call(raising: Channels.sessionSetOptions, [.string(sessionId), .object(o)])
        await reload()
    }

    /// The two languages this chat translates between; nil for an ordinary chat.
    public var interpret: Interpret? { session?.interpret }

    /// Turns translation on, or off with nil. It stays as set until changed, here or on the computer.
    public func setInterpret(_ pair: Interpret?) async throws {
        _ = try await store.remote().call(Channels.sessionSetOptions, [.string(sessionId), .object(["interpret": pair?.json ?? .null])])
        await reload()
    }

    public var runOptions: [String: JSONValue] { session?.runOptions ?? [:] }

    /// What this chat's settings say about the saved mode it is in (decision 0187).
    public var modeState: ModeState? {
        guard let session else { return nil }
        let pc = store.pcSettings
        return SavedModes.state(session, modes: pc.savedModes, defaultMode: pc.effectiveMode, defaultEffort: pc.effort)
    }

    /// Put this chat in a saved mode. Returns what the computer could not do from a phone
    /// (`sandbox`: the mode runs in a Sandbox, set up on the computer), or nil.
    @discardableResult
    public func applySavedMode(_ modeId: String) async throws -> String? {
        let result = try await store.applySavedMode(sessionId: sessionId, modeId: modeId)
        await reload()
        return result.needsComputer
    }

    /// Change the saved-mode list (save from this chat, update, rename, duplicate, delete, star),
    /// then re-read the chat: saving or updating names it by the mode.
    public func editSavedModes(_ op: JSONValue) async throws {
        try await store.editSavedModes(op)
        await reload()
    }

    /// Set one run setting on the computer running this chat. One that changes
    /// what an agent may touch asks for Face ID: the computer says when.
    public func setRunOption(_ key: String, _ value: JSONValue) async throws {
        _ = try await store.call(raising: Channels.sessionSetOptions, [.string(sessionId), .object([key: value])])
        await reload()
    }

    /// The tools the computer's agents can call, for the chat's Tools list.
    public func tools() async throws -> [ToolInfo] {
        ToolInfo.list(try await store.remote().call(Channels.toolsList))
    }

    public var disabledTools: [String] { session?.disabledTools ?? [] }

    /// Switch one tool on or off for this chat. The computer asks for Face ID either way.
    public func setTool(_ name: String, on: Bool) async throws {
        var off = disabledTools.filter { $0 != name }
        if !on { off.append(name) }
        try await setRunOption("disabledTools", .array(off.map { .string($0) }))
    }

    // MARK: Advanced Configurations (#5707): the desktop panel's other rows

    /// Add or remove one saved skill this chat always runs; the order picked is the order they run in.
    public func setApproachSkill(_ name: String, on: Bool) async throws {
        let list = ChatConfigurationRules.picked(session?.approachSkills ?? [], name, on: on)
        try await setRunOption("approachSkills", .array(list.map(JSONValue.string)))
    }

    /// Add or remove one saved prompt this chat's system prompt carries.
    public func setSavedPrompt(_ id: String, on: Bool) async throws {
        let list = ChatConfigurationRules.picked(session?.savedPromptIds ?? [], id, on: on)
        try await setRunOption("savedPromptIds", .array(list.map(JSONValue.string)))
    }

    /// Offer or withhold one MCP server's tools in this chat; it keeps running for other chats.
    public func setMcpServer(_ id: String, on: Bool) async throws {
        let off = ChatConfigurationRules.offList(session?.disabledMcpServers ?? [], id, on: on)
        try await setRunOption("disabledMcpServers", .array(off.map(JSONValue.string)))
    }

    /// Read or skip one connector's context in this chat.
    public func setConnector(_ kind: String, on: Bool) async throws {
        let off = ChatConfigurationRules.offList(session?.disabledConnectors ?? [], kind, on: on)
        try await setRunOption("disabledConnectors", .array(off.map(JSONValue.string)))
    }

    /// Takes one of the chat's other folders out (the main folder stays: a phone cannot change it).
    public func removeFolder(_ id: String) async throws {
        try requireOwnComputer()
        guard let s = session, s.supportingWorkspaceIds.contains(id) else { return }
        let ids = s.supportingWorkspaceIds.filter { $0 != id }
        _ = try await store.call(change: Channels.sessionSetSupportingWorkspaces, [.string(sessionId), .array(ids.map(JSONValue.string))])
        await reload()
    }

    // MARK: The queue, forks and pull requests

    /// Editing the computer's queue needs the computer: an edit made offline could land after the prompt ran.
    public static let reconnectToEditQueue = "Reconnect to change the queue. The computer may start the prompt meanwhile."

    /// The queue as the computer holds it, oldest first.
    public var queuedPrompts: [QueuedPrompt] { session?.queued ?? [] }

    /// Change the queued prompt at `index` before it runs, or remove it (`text` nil). The computer
    /// refuses when that prompt no longer reads `expect` (it started, or the queue moved).
    public func editQueued(_ index: Int, expect: String, text: String?) async throws {
        guard !isImageChat, !isVoiceChat else { throw RelayError("This chat does not support queued text prompts.") }
        guard store.conn == .online else { throw RelayError(Self.reconnectToEditQueue) }
        let edit = QueuedPrompt.edit(expect: expect, text: text)
        do {
            _ = try await store.remote().call(Channels.chatEditQueued, [.string(sessionId), .int(Int64(index)), edit])
        } catch {
            // Show the queue as it is now, whatever happened to this edit.
            await reload()
            throw store.readable(error)
        }
        await reload()
    }

    /// Stop the reply and start the queued prompt at `index` on this chat's model.
    public func interruptQueued(_ index: Int) async throws {
        guard !isImageChat, !isVoiceChat else { throw RelayError("This chat does not support queued text prompts.") }
        guard store.conn == .online else { throw RelayError(Self.reconnectToEditQueue) }
        var args: [JSONValue] = [.string(sessionId), .int(Int64(index))]
        let (providerId, modelId) = Self.resolveModel(session, store.defaults)
        if let providerId, let modelId { args.append(["providerId": .string(providerId), "modelId": .string(modelId)]) }
        do {
            _ = try await store.remote().call(Channels.chatInterruptQueued, args)
        } catch let e as RelayError where !e.fromComputer {
            // The call stays open for the whole new reply, so running out of time is not a failure.
        } catch {
            await reload()
            throw store.readable(error)
        }
        await reload()
    }

    /// Where a fork from `block` cuts the chat, and what goes back in the new chat's message box.
    /// A prompt: the new chat ends before it, with that prompt to edit and send (the desktop's split).
    /// A reply or step: the new chat keeps everything up to the next prompt. Nil while it streams.
    public func forkPoint(_ block: Block) -> (before: String?, seed: String?)? {
        // A block shown under its live id (sent from here) is the saved message it was carried to.
        let id = shownIds.first { $0.value == block.id }?.key ?? block.id
        guard let messages = session?.messages,
              let at = messages.firstIndex(where: { $0.id == id || $0.toolCalls.contains { $0.id == id } }) else { return nil }
        let m = messages[at]
        if case .user = block, m.role == "user" {
            return (m.id, m.skill.map { "/\($0.name) \($0.input)".trimmingCharacters(in: .whitespaces) } ?? m.content)
        }
        let next = messages[(at + 1)...].first { $0.role == "user" }
        return (next?.id, nil)
    }

    /// Fork this chat on the computer from `block` (see `forkPoint`). Returns the new chat's id,
    /// with the forked prompt already in its message box.
    public func fork(from block: Block) async throws -> String {
        guard let point = forkPoint(block) else { throw RelayError("Wait for this reply to finish, then fork.") }
        var args: [JSONValue] = [.string(sessionId)]
        if let before = point.before { args.append(.string(before)) }
        let made = try await store.remote().call(Channels.sessionFork, args)
        guard let id = made.str("id") else { throw RelayError("Your computer didn’t fork the chat.") }
        if let seed = point.seed {
            // The prompt's photos come along, full size where the computer sends them, else the copy shown here.
            var images: [String] = []
            if let messageId = point.before {
                for (i, small) in photos(messageId).enumerated() {
                    let photo = (try? await fullPhoto(messageId, i)) ?? nil
                    if let photo = photo ?? (small.isEmpty ? nil : small) { images.append(photo) }
                }
            }
            if !seed.isEmpty || !images.isEmpty { store.drafts.set(id, Draft(text: seed, images: images)) }
        }
        store.reloadList()
        return id
    }

    /// The pull requests this chat opened, with their state and checks (read only).
    public func pullRequests(refresh: Bool = false) async throws -> [PullRequest] {
        PullRequest.list(try await store.remote().call(Channels.prSessionList, [.string(sessionId), .bool(refresh)]))
    }

    /// A message's photos as the computer sent them (small JPEG data URLs; `""` for one it kept back).
    public func photos(_ messageId: String) -> [String] {
        let savedId = shownIds.first { $0.value == messageId }?.key ?? messageId
        if let message = session?.messages.first(where: { $0.id == savedId }) { return message.images }
        if let outgoingPhotos, outgoingPhotos.id == messageId, turn.blocks.contains(where: { $0.id == messageId }) {
            return outgoingPhotos.images
        }
        return []
    }

    /// One of a message's photos at full size (`session:photo`), sharp on a phone screen: a data
    /// URL, or nil when the computer has none to send (a photo it can't read, or an older computer).
    public func fullPhoto(_ messageId: String, _ index: Int) async throws -> String? {
        // A saved message can stay on screen under the id it first had (`shownIds`); the computer knows the saved one.
        let savedId = shownIds.first { $0.value == messageId }?.key ?? messageId
        if session?.messages.contains(where: { $0.id == savedId }) != true, let outgoingPhotos, outgoingPhotos.id == messageId,
           outgoingPhotos.images.indices.contains(index) {
            // Not saved on the computer yet: the phone still holds the photo it just sent.
            return outgoingPhotos.images[index]
        }
        return try await store.remote().call(Channels.sessionPhoto, [.string(sessionId), .string(savedId), .int(Int64(index))]).string
    }

    /// The pictures an agent made in one tool call (`generate_image`, `edit_image`): the result
    /// message that holds them and how many. Nil for any other call, or when the computer sent none.
    public func toolPictures(callId: String, tool: String) -> ToolPictures.Found? {
        ToolPictures.find(session?.messages ?? [], callId: callId, tool: tool)
    }

    /// One of those pictures (`session:photo` on the result message), sized for the screen; nil when
    /// the computer has none to send (a vector picture, or an older computer).
    public func toolPhoto(_ found: ToolPictures.Found, _ index: Int) async throws -> String? {
        try await store.remote().call(Channels.sessionPhoto, [.string(sessionId), .string(found.messageId), .int(Int64(index))]).string
    }

    // MARK: Projection

    /// The session's own model, else the computer's default (never the `__auto__` sentinel).
    public nonisolated static func resolveModel(_ session: Session?, _ defaults: RemoteDefaults) -> (String?, String?) {
        let providerId = session?.providerId ?? defaults.defaultProviderId
        let modelId = session?.modelId.flatMap { $0 == autoModelId ? nil : $0 } ?? defaults.defaultModelId
        return (providerId, modelId)
    }

    public var title: String {
        let t = session?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return t.isEmpty ? "Chat" : t
    }

    public var modelId: String? { isVoiceChat ? nil : isImageChat ? session?.imageParams?.modelId : Self.resolveModel(session, store.defaults).1 }
    public var providerId: String? { Self.resolveModel(session, store.defaults).0 }

    /// The chat's model as its provider names it, else its id.
    public var modelName: String? {
        guard let id = modelId else { return nil }
        if isImageChat { return store.imageModels.first { $0.id == id }?.name ?? id }
        return providerId.flatMap { store.models[$0]?.first { $0.id == id }?.name } ?? id
    }

    public var queued: [String] { session?.queue ?? [] }
    public var error: String? { loadError ?? turn.error }
    public var ready: Bool { session != nil || loadError != nil }

    /// Why the composer can't send right now, or nil. Being offline is not a
    /// reason: the prompt waits in the outbox (`sendsLater`).
    public var blocked: String? {
        if isVoiceChat {
            if store.conn == .denied || store.denied != nil { return "This phone is no longer paired." }
            if store.conn != .online { return "Reconnect to run this on your computer. Your draft stays here; nothing is queued as text." }
            return nil
        }
        if isImageChat {
            if store.conn != .online { return "Reconnect to generate an image. Your draft stays here; nothing is queued as text." }
            if !store.imageGeneration { return "This host does not support image chats from phones. Update Nekko Agent on the computer." }
            if session?.imageParams?.modelId == nil { return "Choose a local image model in Image settings." }
            return nil
        }
        let (p, m) = Self.resolveModel(session, store.defaults)
        if store.conn == .denied || store.denied != nil { return "This phone is no longer paired." }
        if store.conn == .online && session != nil && (p == nil || m == nil) {
            return "No model chosen for this chat. Set a default model on your computer."
        }
        return nil
    }

    /// The computer is out of reach: Send puts the prompt in the outbox ("Send when online").
    public var sendsLater: Bool { !isImageChat && !isVoiceChat && store.conn != .online }

    /// `typed` is more work for this chat to place: here, or in a sub-agent. Never a slash command,
    /// and only while the computer can say delegation will run.
    public func offersSubagent(_ typed: String) -> Bool {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        return !text.isEmpty && !text.hasPrefix("/") && blocked == nil && !sendsLater
            && session?.canOfferSubagent(strategy: store.pcSettings.orchestrationStrategy) == true
    }

    /// What the composer says about the connection while it is down, or nil.
    public var offlineNote: String? {
        guard store.conn != .online, store.conn != .denied, store.denied == nil else { return nil }
        let name = store.active?.name ?? "your computer"
        let state = store.conn == .offline ? "offline" : "reconnecting"
        if isVoiceChat { return "\(name) is \(state). Reconnect to run this; your draft is kept here and is never sent as text." }
        if isImageChat { return "\(name) is \(state). Reconnect to generate; your draft is kept here and is never sent as text." }
        return "\(name) is \(state).\nPrompts you send wait on this iPhone."
    }

    /// This chat's prompts waiting in the outbox, oldest first.
    public var waiting: [OutboxItem] { store.outbox.items(for: sessionId) }
}
