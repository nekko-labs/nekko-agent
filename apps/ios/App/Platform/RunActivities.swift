// Activity is meant to be updated and ended from any task, but ActivityKit does not
// mark it Sendable yet.
@preconcurrency import ActivityKit
import Foundation
import os
import NekkoKit
import NekkoProtocol

/// The card as `RunActivities` drives it: ActivityKit in the app, a fake in the tests.
@MainActor
protocol CardActivity: AnyObject {
    var attributes: NekkoCardAttributes { get }
    /// What the card shows now.
    var state: LiveCardState { get }
    /// False once the user swiped it away or iOS ended it (8 hours).
    var isLive: Bool { get }
    /// ActivityKit's id for it.
    var id: String { get }
    /// Its ActivityKit push token, hex, each time iOS issues one.
    var onPushToken: ((String) -> Void)? { get set }
    func update(_ state: LiveCardState)
    func end()
}

/// The cards iOS has up, whoever started them, for `RunActivities` to keep one:
/// ActivityKit in the app, a fake in the tests.
@MainActor
struct CardsUp {
    /// Their ActivityKit ids, in the order iOS lists them.
    var ids: @MainActor () -> [String]
    /// End one by its id.
    var end: @MainActor (String) -> Void
    /// Carry on with one, when the app has no card of its own.
    var take: @MainActor (String) -> CardActivity?

    static var system: CardsUp { CardsUp(ids: SystemCard.upIds, end: SystemCard.end(id:), take: SystemCard.take(id:)) }
}

/// The one Live Activity card for all of the computer's chats (`buildCard`),
/// rebuilt from the chat list, who is running, and what each run is doing
/// (the computer's events). Updates are throttled (ActivityKit budgets them)
/// except for what the user must see at once: a chat changing state, joining
/// or leaving, and a tap on the card.
///
/// While iOS has the app suspended the computer builds the same card
/// (crates/nekko-remote card.rs) and the relay pushes it to the card's push
/// token (`onCardToken`), or starts one with the push-to-start token for a run
/// this phone asked for (`adopt`). Without the relay's APNs key the card keeps
/// its last state until the app runs again or iOS ends it (8 hours).
@MainActor
final class RunActivities {
    /// Every chat the chat list shows (each paired computer's and this iPhone's) and
    /// who is running, so the counts match the list. The card itself belongs to the
    /// active computer (`computerId`): its pushes and its voice scope.
    struct Source {
        var summaries: [SessionSummary]
        var activity: [String: NekkoProtocol.Activity]
        var computerId: String
        var computerName: String
        /// What the counts cover when that is more than the active computer (`cardScope`).
        var scope: String? = nil
    }

    /// What the events say about a chat's latest run (the chat list doesn't).
    private struct Run {
        var startedAt: Date
        var lastEventAt: Date
        var step = ""
        var callId: String?
        var severity: String?
        /// The waiting call is an MCP tool ("Always allow" on the card).
        var alwaysAllow = false
        var finished: LiveChatState?
        var finishedAt: Date?
    }

    private(set) var card: CardActivity?
    /// What a card the user swiped away last showed (kept current while there is
    /// no card): a new one starts only for a chat that newly needs you or is new.
    private var swiped: LiveCardState?
    private var runs: [String: Run] = [:]
    /// Closed with the card's button; off the card until the chat runs again.
    private var dismissed: Set<String> = []
    /// The chat brought into focus (`focus`), until another chat newly needs you.
    var pinnedFocus: String?
    /// The chat the card's mic last sent to, and its reply line then: "Sent: ..." stays until that changes.
    private var sentTo: (id: String, reply: String)?
    /// When the mic said something with no reply to wait for ("Not sent: ..."): it leaves after `noteSeconds`.
    private var noteAt: Date?
    /// The call Review put on the card leaves it after this, whether or not it was answered.
    static let reviewSeconds: TimeInterval = 60
    private var reviewUntil: Date?
    private var reviewExpiry: Task<Void, Never>?
    /// When the user last had the app open: errors before it no longer lead the card.
    private var seenAt: Date?
    static let noteSeconds: TimeInterval = 60
    private var lastUpdate: Date?
    private var expiry: Task<Void, Never>?
    /// The update a throttled refresh put off, sent once the 2 s are up.
    private var trailing: Task<Void, Never>?
    /// How long a run the events saw counts as working with no word from
    /// `activity` (a reconnect empties it until the next event).
    static let quietRun: TimeInterval = 30 * 60
    private let request: @MainActor (NekkoCardAttributes, LiveCardState) -> CardActivity?
    private let cardsUp: CardsUp

    var level: () -> LiveLevel = { .none }
    /// The card's push token for the relay, nil once the card is gone.
    var onCardToken: (String?) -> Void = { _ in }
    /// Nil until the computer's chat list has loaded: the card keeps its own chats meanwhile.
    var source: () -> Source? = { nil }

    /// `adoptLeftover`: carry on with a card an earlier launch left up.
    init(request: @escaping @MainActor (NekkoCardAttributes, LiveCardState) -> CardActivity? = SystemCard.request, adoptLeftover: Bool = true,
         cardsUp: CardsUp = .system) {
        self.request = request
        self.cardsUp = cardsUp
        if adoptLeftover, let leftover = SystemCard.leftover() {
            card = leftover
            clearOrphanedVoice(leftover)
            attach(leftover)
        }
    }

    func onEvent(_ e: AgentEvent) {
        let sid = e.sessionId
        let now = Date()
        func running(_ step: String, callId: String? = nil, severity: String? = nil, alwaysAllow: Bool = false) {
            var run = runs[sid].flatMap { $0.finished == nil ? $0 : nil } ?? Run(startedAt: now, lastEventAt: now)
            run.lastEventAt = now
            run.step = step
            run.callId = callId
            run.severity = severity
            run.alwaysAllow = alwaysAllow
            runs[sid] = run
            dismissed.remove(sid)
        }
        func finish(_ state: LiveChatState, _ step: String) {
            var run = runs[sid] ?? Run(startedAt: now, lastEventAt: now)
            run.lastEventAt = now
            run.finished = state
            run.finishedAt = now
            run.step = step
            run.callId = nil
            run.alwaysAllow = false
            runs[sid] = run
        }
        switch e {
        case .text, .reasoning: running(String(localized: "Writing…"))
        case .toolCall(_, let call): running(Transcript.toolLabel(call))
        case .approvalRequired(_, let a): running(Transcript.toolVerb(a.call), callId: a.call.id, severity: a.severity.rawValue,
                                                   alwaysAllow: ChatModel.offersAlwaysAllow(a.call))
        case .question(_, let q): running(q.questions.first?.question ?? String(localized: "A question for you"))
        case .toolResult, .questionResolved: running(String(localized: "Working…"))
        case .claudeCodeCompacting(_, .running, _): running(String(localized: "Compacting context"))
        case .claudeCodeCompacting: running(String(localized: "Working…"))
        case .done: finish(.done, String(localized: "Finished"))
        case .error(_, let message):
            let stopped = ["stopped", "aborted"].contains(message.lowercased())
            finish(stopped ? .done : .failed, stopped ? String(localized: "Stopped") : String(localized: "Stopped with an error"))
        default: return
        }
        // Listeners hear an event before the store applies it to `activity`.
        Task { @MainActor [weak self] in self?.refresh() }
    }

    /// That chat takes the focus (`FocusChatIntent`): the detail line and the mic follow it.
    func focus(_ sessionId: String) {
        pinnedFocus = sessionId
        refresh(urgent: true)
    }

    /// The close button under a finished chat.
    func dismiss(_ sessionId: String) {
        dismissed.insert(sessionId)
        if pinnedFocus == sessionId { pinnedFocus = nil }
        refresh(urgent: true)
    }

    /// The card's mic (`TalkRunner`): listening, then what was sent ("Sent: ...") until
    /// `sentTo`'s reply line changes or another chat takes the card, or why nothing was
    /// (no `sentTo`) for a minute, cleared by the first refresh after that. Shown at once.
    func talk(listening: Bool, heard: String, sentTo: String? = nil, now: Date = Date()) {
        guard let card else { return }
        var state = card.state
        // The timer starts when the mic opens and runs through each listening phase.
        if listening, !state.listening || state.listeningSince == nil { state.listeningSince = now }
        if !listening { state.listeningSince = nil }
        state.listening = listening
        state.heard = heard
        self.sentTo = sentTo.map { id in (id, state.chats.first { $0.id == id }?.reply ?? "") }
        noteAt = sentTo == nil && !heard.isEmpty && !listening ? now : nil
        card.update(state)
        lastUpdate = now
        if !listening, state.chats.isEmpty { refresh(now: now, urgent: true) }
    }

    /// What Review found (`AppModel.reviewCall`), on the card at once and for a minute at most; nil takes it off.
    func review(_ review: CardReview?, in sessionId: String, now: Date = Date()) {
        reviewExpiry?.cancel()
        reviewExpiry = nil
        reviewUntil = review.map { _ in now.addingTimeInterval(Self.reviewSeconds) }
        guard let card else { return }
        var state = card.state
        state.review = review
        if let review, let i = state.chats.firstIndex(where: { $0.id == sessionId }) { state.chats[i].callId = review.callId }
        card.update(state)
        lastUpdate = now
        guard review != nil else { return }
        reviewExpiry = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64((Self.reviewSeconds + 1) * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.refresh(urgent: true)
        }
    }

    /// The call a chat waits on, read from the computer rather than heard as an
    /// event: a card can wake the app long after the event went by.
    func waiting(_ sessionId: String, on approval: Approval, now: Date = Date()) {
        var run = runs[sessionId].flatMap { $0.finished == nil ? $0 : nil } ?? Run(startedAt: now, lastEventAt: now)
        run.lastEventAt = now
        run.step = Transcript.toolVerb(approval.call)
        run.callId = approval.call.id
        run.severity = approval.severity.rawValue
        run.alwaysAllow = ChatModel.offersAlwaysAllow(approval.call)
        runs[sessionId] = run
    }

    /// The call was answered, here or elsewhere: nothing on the card may answer it again.
    func answered(_ sessionId: String, _ callId: String) {
        if runs[sessionId]?.callId == callId { runs[sessionId]?.callId = nil }
        if var state = card?.state, let i = state.chats.firstIndex(where: { $0.id == sessionId && $0.callId == callId }) {
            state.chats[i].callId = nil
            state.chats[i].step = ""
            card?.update(state)
        }
        review(nil, in: sessionId)
        refresh(urgent: true)
    }

    /// The user has been in the app: errors up to now are seen. True when one was new to them.
    @discardableResult
    func markSeen(now: Date = Date()) -> Bool {
        let new = (card?.state.chats ?? []).contains { $0.state == .failed && !$0.seen }
        seenAt = now
        if new { refresh(now: now, urgent: true) }
        return new
    }

    /// Starts, updates or ends the card to match the chats now.
    func refresh(now: Date = Date(), urgent: Bool = false) {
        runs = runs.filter { _, run in run.finishedAt.map { now.timeIntervalSince($0) <= LiveCardRules.finishedTail } ?? true }
        if let gone = card, !gone.isLive {
            card = nil
            onCardToken(nil)
            swiped = gone.state
            lastUpdate = nil
            trailing?.cancel()
            trailing = nil
        }
        reconcile()
        let level = level()
        var chats: [LiveChat]
        let computerId: String, computerName: String
        var cached: LiveCardState?
        let scope: String?
        if let src = source() {
            chats = liveChats(src, now: now)
            (computerId, computerName) = (src.computerId, src.computerName)
            scope = src.scope
        } else if let card {
            scope = card.state.scope
            // A tap on the card can launch the app before it has the list.
            cached = card.state
            chats = card.state.chats.filter {
                guard !dismissed.contains($0.id) else { return false }
                guard $0.state == .done || $0.state == .failed, let at = $0.finishedAt else { return true }
                return now.timeIntervalSince(at) <= LiveCardRules.finishedTail
            }
            (computerId, computerName) = (card.attributes.computerId, card.attributes.computerName)
        } else {
            return
        }
        let attributes = NekkoCardAttributes(computerId: computerId, computerName: computerName, level: level)
        // A card's level (and computer) is fixed for its life: a change starts a new one.
        if let card, card.attributes != attributes { end() }
        let previous = card?.state ?? swiped
        // A waiting call this run of the app never heard of: what the computer's push said of it stays.
        for i in chats.indices where chats[i].state == .needsYou && chats[i].callId == nil && runs[chats[i].id] == nil {
            guard let known = previous?.chats.first(where: { $0.id == chats[i].id && $0.state == .needsYou }) else { continue }
            chats[i].callId = known.callId
            chats[i].step = known.step
            chats[i].severity = known.severity
            chats[i].alwaysAllow = known.alwaysAllow
        }
        guard level != .none else { end(); return }
        var rebuilt = buildCard(chats: chats, previous: previous, pinnedFocus: pinnedFocus, level: level, now: now)
        // The cache carries only a clipped subset. Hidden chats still count, and
        // local capture/dispatch owns the card even after its last chat expires.
        let hiddenWork = cached.map { c in
            c.counts.map { n in [LiveChatState.needsYou, .working, .watching].contains { (n[$0.rawValue] ?? 0) > 0 } } ?? (c.more > 0)
        } ?? false
        if rebuilt == nil, hiddenWork || previous?.listening == true {
            rebuilt = LiveCardState(chats: [], focusId: nil, more: 0,
                                    listening: previous?.listening ?? false, heard: previous?.heard ?? "", counts: [:])
        }
        guard var state = rebuilt else { end(); return }
        state.scope = scope
        state.listeningSince = state.listening ? previous?.listeningSince : nil
        // Review's text stays only for the call it was read from, and only for its minute.
        if let review = previous?.review, let until = reviewUntil, now < until,
           state.chats.contains(where: { $0.state == .needsYou && $0.callId == review.callId }) { state.review = review }
        if let cached {
            state.more += cached.more
            state.counts = cached.counts
            // Only known removals can change cached totals. Never infer totals
            // from the surviving detail rows, including for legacy nil counts.
            let kept = Set(chats.map(\.id))
            for chat in cached.chats where !kept.contains(chat.id) {
                if let count = state.counts?[chat.state.rawValue] {
                    state.counts?[chat.state.rawValue] = max(0, count - 1)
                }
            }
            if state.chats.isEmpty, state.more == 0, !state.listening,
               state.counts?.values.contains(where: { $0 > 0 }) != true { end(); return }
        }
        if let sent = sentTo, state.focusId != sent.id || state.chats.first(where: { $0.id == sent.id })?.reply != sent.reply {
            state.heard = ""
            sentTo = nil
        }
        if let at = noteAt, now.timeIntervalSince(at) >= Self.noteSeconds {
            state.heard = ""
            noteAt = nil
        }
        if state.focusId != pinnedFocus { pinnedFocus = nil }
        scheduleExpiry(state, now: now)
        guard let card else {
            if let gone = swiped {
                swiped = state
                let before = Dictionary(gone.chats.map { ($0.id, $0.state) }, uniquingKeysWith: { first, _ in first })
                let news = state.chats.contains { before[$0.id] == nil || ($0.state == .needsYou && before[$0.id] != .needsYou) }
                guard news else { return }
            }
            swiped = nil
            card = request(attributes, state)
            if let card { attach(card) }
            lastUpdate = now
            reconcile()
            return
        }
        guard state != previous else { return }
        func shape(_ s: LiveCardState?) -> [String] { s?.chats.map { "\($0.id) \($0.state) \($0.callId ?? "")" } ?? [] }
        let seenAtOnce = urgent || state.focusId != previous?.focusId || shape(state) != shape(previous)
            || state.counts != previous?.counts || state.more != previous?.more
        if !seenAtOnce, let lastUpdate, now.timeIntervalSince(lastUpdate) < 2 {
            if trailing == nil {
                let at = lastUpdate.addingTimeInterval(2)
                trailing = Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: UInt64(max(0, at.timeIntervalSinceNow) * 1_000_000_000))
                    guard !Task.isCancelled else { return }
                    self?.trailing = nil
                    self?.refresh()
                }
            }
            return
        }
        trailing?.cancel()
        trailing = nil
        card.update(state)
        lastUpdate = now
    }

    /// Draws the card again as it is, after something the view reads outside its
    /// state changed (the microphone permission, `VoiceReadiness`).
    func redraw() {
        guard let card else { return }
        card.update(card.state)
    }

    #if DEBUG
    /// `-uiTestLiveCard`: a card with sample chats and no computer, to see on the simulator.
    func showSample(_ state: LiveCardState) {
        end()
        card = request(NekkoCardAttributes(computerId: "sample", computerName: "Mac", level: level()), state)
    }
    #endif

    /// A card that appeared without this app asking: the relay started it
    /// (push-to-start). It is the card unless one is already up.
    func adopt(_ new: CardActivity) {
        if let card {
            if card.id != new.id { new.end() }
            return
        }
        swiped = nil
        card = new
        clearOrphanedVoice(new)
        attach(new)
        lastUpdate = Date()
    }

    /// One card, never two (`consolidateCards`): every card iOS has up but this
    /// app's own ends. A second can be one the relay push-started while the app
    /// was suspended, one a computer that was active before started, or one an
    /// earlier launch left up. With no card of its own the app carries on with
    /// the last one listed; a card for another computer or level then ends in `refresh`
    /// and a new one starts.
    private func reconcile() {
        let (keep, extra) = consolidateCards(live: cardsUp.ids(), current: card?.id)
        for id in extra { cardsUp.end(id) }
        guard card == nil, let keep, let taken = cardsUp.take(keep) else { return }
        swiped = nil
        card = taken
        clearOrphanedVoice(taken)
        attach(taken)
    }

    private func clearOrphanedVoice(_ c: CardActivity) {
        // Audio cannot survive the process that opened it, or belong to an adopted card.
        guard c.state.listening else { return }
        var state = c.state
        state.listening = false
        state.listeningSince = nil
        state.heard = ""
        c.update(state)
    }

    private func attach(_ c: CardActivity) {
        c.onPushToken = { [weak self, weak c] token in
            guard let self, let c, self.card === c else { return }
            self.onCardToken(token)
        }
    }

    /// The phone disconnected from the computer or it was forgotten: nothing here is live any more.
    func endAll() {
        end()
        runs = [:]
        dismissed = []
        pinnedFocus = nil
    }

    private func end() {
        if let card {
            card.end()
            onCardToken(nil)
        }
        card = nil
        swiped = nil
        lastUpdate = nil
        expiry?.cancel()
        trailing?.cancel()
        trailing = nil
        reviewExpiry?.cancel()
        reviewUntil = nil
    }

    /// Every chat the card would list now, before its level trims it: CarPlay's Work tab.
    func currentChats(now: Date = Date()) -> [LiveChat] {
        guard let src = source() else { return [] }
        return liveChats(src, now: now).filter { c in
            guard c.state == .done || c.state == .failed, let at = c.finishedAt else { return true }
            return now.timeIntervalSince(at) <= LiveCardRules.finishedTail
        }
    }

    private func liveChats(_ src: Source, now: Date) -> [LiveChat] {
        src.summaries.compactMap { s in
            guard !s.archived, !dismissed.contains(s.id) else { return nil }
            let run = runs[s.id]
            let live = run?.finished == nil ? run : nil
            let state: LiveChatState, step: String
            switch src.activity[s.id] {
            case .needsYou?: (state, step) = (.needsYou, live?.step ?? "")
            case .running?: (state, step) = (.working, live?.step ?? "")
            case .failed?: (state, step) = (.failed, run?.step ?? "")
            case nil:
                if let live, now.timeIntervalSince(live.lastEventAt) < Self.quietRun { (state, step) = (.working, live.step) }
                else if s.watching > 0 { (state, step) = (.watching, s.activeWatchCount > 0 ? String(localized: "Watching PR…") : String(localized: "Watching…")) }
                else if let run, let finished = run.finished { (state, step) = (finished, run.step) }
                else { return nil }
            }
            let finished = state == .done || state == .failed
            let seen = state == .failed && (run?.finishedAt).flatMap { at in seenAt.map { at <= $0 } } == true
            let title = s.title.isEmpty ? "Chat" : s.title
            return LiveChat(id: s.id, short: shortTitle(title), state: state, step: step,
                            reply: replyLine(s.lastReplyText), closeWord: closeWord(for: s.id, failed: state == .failed),
                            finishedAt: finished ? run?.finishedAt : nil,
                            callId: state == .needsYou ? live?.callId : nil, severity: state == .needsYou ? live?.severity : nil,
                            startedAt: live?.startedAt, title: title,
                            alwaysAllow: state == .needsYou && live?.alwaysAllow == true, seen: seen)
        }
    }

    /// Rebuilds the card on time (while the app runs) when a finished chat's two hours are up,
    /// and 15 minutes after a finish, when an error stops leading or the card leaves.
    private func scheduleExpiry(_ state: LiveCardState, now: Date) {
        expiry?.cancel()
        expiry = nil
        // An expired chat retained by voice must not schedule a zero-delay
        // refresh forever. Only future deadlines can wake the card again.
        let deadlines = (runs.values.compactMap(\.finishedAt) + state.chats.compactMap(\.finishedAt))
            .flatMap { [$0.addingTimeInterval(LiveCardRules.doneTail + 1), $0.addingTimeInterval(LiveCardRules.finishedTail + 1)] }
            .filter { $0 > now }
        guard let at = deadlines.min() else { return }
        expiry = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0, at.timeIntervalSinceNow) * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.refresh()
        }
    }
}

/// Mirrors ActivityKit content even when no local update is needed. Ordinary pushes
/// must not be echoed back: only restoring an active microphone needs a write.
@MainActor
struct CardContent {
    var state: LiveCardState

    mutating func receive(_ pushed: LiveCardState) -> LiveCardState? {
        // A card the phone built from every computer's chats (`scope`) is ahead of
        // one computer's push while the app runs to see it; suspended, the push stands.
        if state.scope != nil, pushed.scope == nil { return state }
        let kept = SystemCard.keepingLocal(pushed: pushed, local: state)
        state = kept ?? pushed
        return kept
    }
}

/// The card in ActivityKit. Its two observers (push tokens, pushed content)
/// end with it: in `end()`, and in `deinit` for a card replaced without one.
@MainActor
final class SystemCard: CardActivity {
    private let activity: ActivityKit.Activity<NekkoCardAttributes>
    private var content: CardContent
    var state: LiveCardState { content.state }
    var attributes: NekkoCardAttributes { activity.attributes }
    var isLive: Bool { activity.activityState == .active || activity.activityState == .stale }
    var id: String { activity.id }
    var onPushToken: ((String) -> Void)? {
        didSet {
            let a = activity
            observers.set("tokens", Task { [weak self] in
                for await token in a.pushTokenUpdates { self?.onPushToken?(hex(token)) }
            })
        }
    }
    /// The token and content observers, cancellable from `deinit` too.
    private let observers = TaskBag()
    /// The last call to ActivityKit; each one waits for it so they arrive in order.
    private var last: Task<Void, Never>?

    private init(_ activity: ActivityKit.Activity<NekkoCardAttributes>, state: LiveCardState) {
        self.activity = activity
        self.content = CardContent(state: state)
        let a = activity
        observers.set("pushes", Task { [weak self] in
            for await content in a.contentUpdates {
                guard let self else { return }
                if let kept = self.content.receive(content.state) { self.update(kept) }
            }
        })
    }

    deinit { observers.cancelAll() }

    /// A pushed card says listening false and heard "", and carries no reviewed call (the
    /// computer can't know): while the mic listens, or the same call still waits, the push's
    /// chats with what is this phone's own. Nil when nothing to put back. This runs only while
    /// the app does: on a phone iOS has suspended, the push stands and hides the command.
    static func keepingLocal(pushed: LiveCardState, local: LiveCardState) -> LiveCardState? {
        var kept = pushed
        if local.listening {
            kept.listening = local.listening
            kept.heard = local.heard
            kept.listeningSince = local.listeningSince
        }
        if let review = local.review, pushed.chats.contains(where: { $0.state == .needsYou && $0.callId == review.callId }) {
            kept.review = review
        }
        return kept == pushed ? nil : kept
    }

    func update(_ state: LiveCardState) {
        self.content.state = state
        let content = ActivityContent(state: state, staleDate: Self.staleDate(for: state))
        send { await $0.update(content) }
    }

    func end() {
        observers.cancelAll()
        send { await $0.end(nil, dismissalPolicy: .immediate) }
    }

    private func send(_ call: @escaping (ActivityKit.Activity<NekkoCardAttributes>) async -> Void) {
        let previous = last, a = activity
        last = Task {
            await previous?.value
            await call(a)
        }
    }

    /// A card nothing has updated for a while (the app suspended, no push) reads as stale.
    private static func staleDate(for state: LiveCardState) -> Date {
        if LiveCardVoice.capturing(state) {
            // Do not renew a microphone claim on an unrelated chat update.
            return state.listeningSince?.addingTimeInterval(Dictation.maxSeconds + 2) ?? .now
        }
        // iOS redraws a stale card without the command, even if the app is gone by then.
        if state.review != nil { return .now.addingTimeInterval(RunActivities.reviewSeconds) }
        return Date().addingTimeInterval(15 * 60)
    }

    static func request(_ attributes: NekkoCardAttributes, _ state: LiveCardState) -> CardActivity? {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
        let content = ActivityContent(state: state, staleDate: staleDate(for: state))
        // With a push token, so the relay can update it; without one if iOS refuses that.
        guard let a = (try? ActivityKit.Activity.request(attributes: attributes, content: content, pushType: .token))
            ?? (try? ActivityKit.Activity.request(attributes: attributes, content: content))
        else { return nil }
        return SystemCard(a, state: state)
    }

    /// Cards the relay starts (`adopt`), and the push-to-start token for the relay (iOS 17.2 and later).
    static func watch(adopt: @escaping @MainActor (CardActivity) -> Void, startToken: @escaping @MainActor (String) -> Void) {
        Task { @MainActor in
            for await a in ActivityKit.Activity<NekkoCardAttributes>.activityUpdates where a.activityState == .active {
                adopt(SystemCard(a, state: a.content.state))
            }
        }
        if #available(iOS 17.2, *) {
            Task { @MainActor in
                for await token in ActivityKit.Activity<NekkoCardAttributes>.pushToStartTokenUpdates { startToken(hex(token)) }
            }
        }
    }

    /// The card an earlier launch left up, if any (the last listed). Extra cards, and
    /// the one-per-chat activities of earlier versions, end.
    static func leftover() -> CardActivity? {
        for a in ActivityKit.Activity<AgentRunAttributes>.activities { Task { await a.end(nil, dismissalPolicy: .immediate) } }
        let (keep, extra) = consolidateCards(live: upIds(), current: nil)
        for id in extra { end(id: id) }
        return keep.flatMap(take(id:))
    }

    /// The cards that are up, as iOS lists them. A stale card (past its staleDate
    /// while the app was suspended) is still up.
    private static var up: [ActivityKit.Activity<NekkoCardAttributes>] {
        ActivityKit.Activity<NekkoCardAttributes>.activities.filter { $0.activityState != .ended && $0.activityState != .dismissed }
    }

    static func upIds() -> [String] { up.map(\.id) }

    static func end(id: String) {
        for a in up where a.id == id { Task { await a.end(nil, dismissalPolicy: .immediate) } }
    }

    static func take(id: String) -> CardActivity? {
        up.first { $0.id == id }.map { SystemCard($0, state: $0.content.state) }
    }
}

private func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

/// The one-per-chat activity of earlier versions, only so launch can end any
/// still up. shortcut: matched by its type name; delete once no install has one (8 hours after updating).
struct AgentRunAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {}
}

/// The card's mic (Part 5), from the tap to the message: listening on the card, one
/// segment (`Dictation.captureOnce`), sent to that chat, then "Sent: ..." on the card.
/// The same intent again while listening ("Send to") ends listening now; Cancel sends nothing.
@MainActor
final class TalkRunner {
    var capture: () async throws -> String = { "" }
    /// Ends listening now, keeping what was said.
    var finish: () -> Void = {}
    /// Ends listening, keeping nothing.
    var discard: () -> Void = {}
    var send: (_ sessionId: String, _ text: String) async throws -> Void = { _, _ in }
    /// `RunActivities.talk`.
    var show: (_ listening: Bool, _ heard: String, _ sentTo: String?) -> Void = { _, _, _ in }
    private var listening = false
    private var cancelled = false

    func talk(_ sessionId: String) async {
        if listening { return finish() }
        listening = true
        cancelled = false
        show(true, "", nil)
        var heard = ""
        var sent = false
        do {
            let text = try await capture().trimmingCharacters(in: .whitespacesAndNewlines)
            listening = false
            if !text.isEmpty, !cancelled {
                try await send(sessionId, text)
                heard = String(localized: "Sent: \(text)")
                sent = true
            }
        } catch {
            listening = false
            heard = String(localized: "Not sent: \(error.localizedDescription)")
        }
        show(false, heard, sent ? sessionId : nil)
    }

    func cancel() {
        guard listening else { return }
        cancelled = true
        discard()
    }
}

/// Tasks cancelled together, from any context (a `deinit` included): a lock
/// around the handles, so it is checked `Sendable`.
final class TaskBag: Sendable {
    private let tasks = OSAllocatedUnfairLock<[String: Task<Void, Never>]>(initialState: [:])

    /// Keeps `task` under `key`, cancelling the one it replaces.
    func set(_ key: String, _ task: Task<Void, Never>) {
        tasks.withLock { all in
            all[key]?.cancel()
            all[key] = task
        }
    }

    func cancelAll() {
        tasks.withLock { all in
            for task in all.values { task.cancel() }
            all = [:]
        }
    }
}
