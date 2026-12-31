import Foundation

// The one Live Activity card for all of the computer's chats. Pure state and
// rules; the views and ActivityKit lifecycle live in the app.

public enum LiveLevel: String, Codable, CaseIterable, Sendable {
    case none, minimal, standard, detailed
}

public enum LiveChatState: String, Codable, Sendable {
    case needsYou, working, watching, done, failed

    /// A state from a newer computer reads as working, rather than failing the whole card.
    public init(from decoder: Decoder) throws {
        self = LiveChatState(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .working
    }
}

public struct LiveChat: Codable, Hashable, Sendable {
    public var id: String
    /// About 8 characters, for "Send to" while listening (see `shortTitle`).
    public var short: String
    /// The chat's title for its chip on the card, at most 40 characters (see
    /// `LiveCardRules.titleLength`). Empty at Minimal and from a computer that
    /// predates titles: the chip falls back to `short`.
    public var title: String
    public var state: LiveChatState
    public var step: String
    /// The agent's latest reply line (Detailed only).
    public var reply: String
    /// The label of the close button once the chat is finished (see `closeWord`).
    public var closeWord: String
    public var finishedAt: Date?
    /// When the current run started, for the elapsed time (working or needs you).
    public var startedAt: Date?
    /// The tool call waiting for approval, so the buttons can answer it.
    public var callId: String?
    /// low / medium / high (the computer's guardrail rating).
    public var severity: String?
    /// The waiting call is an MCP tool, so the card offers "Always allow this
    /// tool" (decision 0054). Left out of the state when false.
    public var alwaysAllow: Bool
    /// The app was opened after this error, so it no longer leads the card.
    /// Left out of the state when false.
    public var seen: Bool

    public init(id: String, short: String, state: LiveChatState, step: String, reply: String, closeWord: String,
                finishedAt: Date?, callId: String?, severity: String?, startedAt: Date? = nil, title: String = "",
                alwaysAllow: Bool = false, seen: Bool = false) {
        self.id = id
        self.short = short
        self.title = title
        self.state = state
        self.step = step
        self.reply = reply
        self.closeWord = closeWord
        self.finishedAt = finishedAt
        self.callId = callId
        self.severity = severity
        self.startedAt = startedAt
        self.alwaysAllow = alwaysAllow
        self.seen = seen
    }

    /// An error nobody has seen yet, in its first 15 minutes: it leads the card.
    func newError(at now: Date) -> Bool {
        guard state == .failed, !seen, let at = finishedAt else { return false }
        return now.timeIntervalSince(at) <= LiveCardRules.doneTail
    }

    /// Sort order on the card, which is the order its headline is picked in.
    func rank(at now: Date) -> Int {
        switch state {
        case .needsYou: return 0
        case .failed: return newError(at: now) ? 1 : 5
        case .working: return 2
        case .watching: return 3
        case .done: return 4
        }
    }

    private enum CodingKeys: String, CodingKey {
        case id, short, title, state, step, reply, closeWord, finishedAt, startedAt, callId, severity, alwaysAllow, seen
    }

    /// Pushes may omit anything but the id and state.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        short = try c.decodeIfPresent(String.self, forKey: .short) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        state = try c.decode(LiveChatState.self, forKey: .state)
        step = try c.decodeIfPresent(String.self, forKey: .step) ?? ""
        reply = try c.decodeIfPresent(String.self, forKey: .reply) ?? ""
        closeWord = try c.decodeIfPresent(String.self, forKey: .closeWord) ?? ""
        finishedAt = try c.decodeIfPresent(Date.self, forKey: .finishedAt)
        callId = try c.decodeIfPresent(String.self, forKey: .callId)
        severity = try c.decodeIfPresent(String.self, forKey: .severity)
        startedAt = try c.decodeIfPresent(Date.self, forKey: .startedAt)
        alwaysAllow = try c.decodeIfPresent(Bool.self, forKey: .alwaysAllow) ?? false
        seen = try c.decodeIfPresent(Bool.self, forKey: .seen) ?? false
    }

    /// Written as the synthesized encoder would, except an empty title is left
    /// out, so a card without titles stays the size it was (and matches the
    /// fixture's byte counts, which the computer's builder shares).
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(short, forKey: .short)
        if !title.isEmpty { try c.encode(title, forKey: .title) }
        try c.encode(state, forKey: .state)
        try c.encode(step, forKey: .step)
        try c.encode(reply, forKey: .reply)
        try c.encode(closeWord, forKey: .closeWord)
        try c.encodeIfPresent(finishedAt, forKey: .finishedAt)
        try c.encodeIfPresent(startedAt, forKey: .startedAt)
        try c.encodeIfPresent(callId, forKey: .callId)
        try c.encodeIfPresent(severity, forKey: .severity)
        if alwaysAllow { try c.encode(true, forKey: .alwaysAllow) }
        if seen { try c.encode(true, forKey: .seen) }
    }
}

/// The ActivityKit `ContentState` of the card.
public struct LiveCardState: Codable, Hashable, Sendable {
    public var chats: [LiveChat]
    public var focusId: String?
    /// Chats past the eight the state carries.
    public var more: Int
    /// Full eligible-set totals by raw state, before detail clipping; nil on legacy pushes.
    public var counts: [String: Int]?
    public var listening: Bool
    /// What the mic heard so far.
    public var heard: String
    /// What the counts cover when the phone built the card itself from every chat
    /// it lists ("All computers"); nil on a computer's push, which covers that
    /// computer only and is headed with its name. Never sent by the relay.
    public var scope: String?
    /// When the card's mic opened, for the running timer while listening. Local only.
    public var listeningSince: Date?
    /// The waiting call as **Review** read it from the computer. Local only: it
    /// reaches the card without passing the relay or Apple (decision 0065).
    public var review: CardReview?

    public init(chats: [LiveChat], focusId: String?, more: Int, listening: Bool, heard: String, counts: [String: Int]? = nil,
                scope: String? = nil, listeningSince: Date? = nil, review: CardReview? = nil) {
        self.chats = chats
        self.focusId = focusId
        self.counts = counts
        self.more = more
        self.listening = listening
        self.heard = heard
        self.scope = scope
        self.listeningSince = listeningSince
        self.review = review
    }

    /// Pushes from the relay may leave fields out; they fall back to empty.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        chats = try c.decodeIfPresent([LiveChat].self, forKey: .chats) ?? []
        focusId = try c.decodeIfPresent(String.self, forKey: .focusId)
        counts = try c.decodeIfPresent([String: Int].self, forKey: .counts)
        more = try c.decodeIfPresent(Int.self, forKey: .more) ?? 0
        listening = try c.decodeIfPresent(Bool.self, forKey: .listening) ?? false
        heard = try c.decodeIfPresent(String.self, forKey: .heard) ?? ""
        scope = try c.decodeIfPresent(String.self, forKey: .scope)
        listeningSince = try c.decodeIfPresent(Date.self, forKey: .listeningSince)
        review = try c.decodeIfPresent(CardReview.self, forKey: .review)
    }
}

/// What the card shows of one waiting call after **Review**.
public struct CardReview: Codable, Hashable, Sendable {
    public enum Phase: String, Codable, Sendable {
        /// Being read from the computer.
        case reading
        /// All of it is on the card: it can be allowed there.
        case ready
        /// More than the card can show: the app decides.
        case tooLong
        /// The computer is waiting on another call by now: review that one.
        case changed
    }
    /// The only call that Allow may answer.
    public var callId: String
    public var phase: Phase
    public var text: String

    public init(callId: String, phase: Phase, text: String = "") {
        self.callId = callId
        self.phase = phase
        self.text = text
    }

    /// At most three lines on the narrowest card, so it is never cut.
    public static let maxText = 80

    /// The review of `call`. Ready only when everything the call would do is
    /// one short line the card draws whole: a write's content, an argument the
    /// line leaves out, a line break or a hidden character sends it to the app.
    public static func of(_ call: ToolCall) -> CardReview {
        let shown = ["command", "path", "file_path", "pattern", "query", "url"]
        let notes: Set<String> = ["description", "timeout"]
        let acts = call.input.filter { !notes.contains($0.key) && $0.value != .null }
        guard acts.count == 1, let (key, value) = acts.first, shown.contains(key), let line = value.string else {
            return CardReview(callId: call.id, phase: .tooLong)
        }
        let text = line.trimmingCharacters(in: .whitespacesAndNewlines)
        let hidden = CharacterSet.controlCharacters.union(.newlines).union(.illegalCharacters)
        let whole = !text.isEmpty && text.count <= maxText && !text.unicodeScalars.contains {
            hidden.contains($0) || $0.properties.isDefaultIgnorableCodePoint || $0.properties.isBidiControl
        }
        return whole ? CardReview(callId: call.id, phase: .ready, text: text) : CardReview(callId: call.id, phase: .tooLong)
    }
}

/// The card mic's phases, as `LiveCardState.heard` carries them while `listening`,
/// and the one note that changes the card's main button. The card draws its own
/// prompts for each; none of them holds what was said.
public enum LiveCardVoice {
    /// The microphone is open and no speech has been heard yet.
    public static let listening = ""
    /// Speech started: the next pause ends listening on its own.
    public static let hearing = "Hearing you…"
    public static let processing = "Processing…"
    public static let sending = "Sending…"
    /// iOS can't ask for the microphone from the Lock Screen: the card's main
    /// button opened the app to ask instead (`nekko-agent://voice`).
    public static let micNeeded = "Microphone access needed. Tap Allow microphone."

    /// Still capturing speech: Cancel and Finish speaking apply.
    public static func capturing(_ state: LiveCardState) -> Bool {
        state.listening && (state.heard == listening || state.heard == hearing)
    }
}

/// What the card's counts cover, when the phone builds it from its whole chat
/// list, as the chat list shows it: nil for one computer and no chats on the
/// phone (the header shows the computer's name, as on that computer's push),
/// "All computers" for several, "<computer> + iPhone" for one plus phone chats.
public func cardScope(computerName: String, computers: Int, phoneChats: Bool) -> String? {
    if computers > 1 { return "All computers" }
    return phoneChats ? "\(computerName) + iPhone" : nil
}

public enum LiveCardRules {
    public static let maxChats = 8
    /// A finished chat is counted on the card this long.
    public static let finishedTail: TimeInterval = 2 * 3600
    /// With nothing left working, waiting or watching, the card leaves this long
    /// after the last finish; an error nobody has seen leads the card as long.
    public static let doneTail: TimeInterval = 15 * 60
    /// The encoded state's budget, under ActivityKit's 4 KB.
    public static let maxBytes = 3500
    /// A chip's title, in characters (the chip cuts it shorter to fit).
    public static let titleLength = 40
    /// Chats the card draws as chips at most (fewer when they take more than
    /// `chipLines`); the rest are one "+N" chip.
    public static let chips = 5
    /// Lines of chips, so the card stays under the Lock Screen's 160 pt.
    public static let chipLines = 2
}

/// Builds the card from every chat, or nil when there is nothing to show
/// (no chats left, or the level is None).
public func buildCard(chats: [LiveChat], previous: LiveCardState?, pinnedFocus: String?, level: LiveLevel, now: Date) -> LiveCardState? {
    guard level != .none else { return nil }
    let live = chats.enumerated().filter { _, c in
        guard c.state == .done || c.state == .failed, let at = c.finishedAt else { return true }
        return now.timeIntervalSince(at) <= LiveCardRules.finishedTail
    }
    // Most recent first within a state; ties keep the caller's order.
    let sorted = live.sorted { a, b in
        let ra = a.element.rank(at: now), rb = b.element.rank(at: now)
        if ra != rb { return ra < rb }
        let ta = a.element.finishedAt ?? .distantPast, tb = b.element.finishedAt ?? .distantPast
        return ta != tb ? ta > tb : a.offset < b.offset
    }.map(\.element)
    // All done: the card says so for a while, then leaves.
    guard sorted.contains(where: { c in
        guard c.state == .done || c.state == .failed else { return true }
        return c.finishedAt.map { now.timeIntervalSince($0) <= LiveCardRules.doneTail } ?? false
    }) else { return nil }

    let counts = Dictionary(sorted.map { ($0.state.rawValue, 1) }, uniquingKeysWith: +)
    var kept = Array(sorted.prefix(LiveCardRules.maxChats))
    let more = sorted.count - kept.count

    let before = Dictionary((previous?.chats ?? []).map { ($0.id, $0.state) }, uniquingKeysWith: { first, _ in first })
    let focus = previous != nil ? kept.first { $0.state == .needsYou && before[$0.id] != .needsYou }?.id : nil
    let pinned = pinnedFocus.flatMap { id in kept.contains { $0.id == id } ? id : nil }

    for i in kept.indices {
        kept[i].step = Transcript.oneLine(kept[i].step, 60)
        kept[i].title = Transcript.oneLine(kept[i].title, LiveCardRules.titleLength)
        if level == .minimal { kept[i].short = ""; kept[i].title = ""; kept[i].step = "" }
        if level != .detailed { kept[i].reply = "" }
    }
    var card = LiveCardState(chats: kept, focusId: focus ?? pinned ?? kept[0].id, more: more,
                             listening: previous?.listening ?? false, heard: previous?.heard ?? "", counts: counts)
    // ActivityKit refuses a state over 4 KB (a request returns no card, an update is
    // dropped): replies go first, then the last chats move into "+N", never the focused one.
    func tooBig() -> Bool { ((try? JSONEncoder().encode(card))?.count ?? 0) > LiveCardRules.maxBytes }
    if tooBig() { for i in card.chats.indices { card.chats[i].reply = "" } }
    while tooBig(), let last = card.chats.lastIndex(where: { $0.id != card.focusId }) {
        card.chats.remove(at: last)
        card.more += 1
    }
    return card
}

/// The one thing the card says, most important first.
public enum LiveHeadline: Equatable, Sendable {
    case needsYou(LiveChat?)
    /// A new error (`LiveChat.newError`).
    case failed(LiveChat)
    case working(LiveChat?)
    case watching(LiveChat?)
    case allDone
    case none

    /// The chat it is about; nil when the card only has a count.
    public var chat: LiveChat? {
        switch self {
        case .needsYou(let c), .working(let c), .watching(let c): return c
        case .failed(let c): return c
        case .allDone, .none: return nil
        }
    }
}

extension LiveCardState {
    /// How many chats are in `state`, the ones past the card's eight included.
    public func count(_ state: LiveChatState) -> Int {
        if let counts { return max(0, counts[state.rawValue] ?? 0) }
        return chats.filter { $0.state == state }.count
    }

    /// The card's headline. Read from the chats rather than their order, since
    /// a computer from before headlines lists its errors last.
    public func headline(at now: Date) -> LiveHeadline {
        func first(_ state: LiveChatState) -> LiveChat? { chats.first { $0.state == state } }
        if count(.needsYou) > 0 {
            // The call under review keeps the card while another chat starts waiting.
            let reviewed = review.flatMap { r in chats.first { $0.state == .needsYou && $0.callId == r.callId } }
            return .needsYou(reviewed ?? first(.needsYou))
        }
        if let failed = chats.first(where: { $0.newError(at: now) }) { return .failed(failed) }
        if count(.working) > 0 { return .working(first(.working)) }
        if count(.watching) > 0 { return .watching(first(.watching)) }
        return count(.done) + count(.failed) > 0 ? .allDone : .none
    }
}

/// The chats the card draws as chips, and how many more there are (one "+N"
/// chip). The first `limit` (five, fewer when they do not fit the card) in the
/// card's order (what needs you first), with the focused chat swapped into the
/// last chip when it sits further down, so the detail line and the mic always
/// belong to a chip you can see. `more` counts the chats left off plus the ones
/// past the eight the state carries.
public func cardChips(_ card: LiveCardState, limit: Int = LiveCardRules.chips) -> (chips: [LiveChat], more: Int) {
    var chips = Array(card.chats.prefix(max(1, min(limit, LiveCardRules.chips))))
    if let focus = card.focusId, !chips.isEmpty, !chips.contains(where: { $0.id == focus }),
       let chat = card.chats.first(where: { $0.id == focus }) {
        chips[chips.count - 1] = chat
    }
    return (chips, card.chats.count - chips.count + card.more)
}

/// One card, never two: which of the Live Activity cards iOS has up to keep and
/// which to end. Several can be up at once: a card the relay started
/// (push-to-start) while the app was suspended beside the app's own, one a
/// computer that is no longer the active one started, or one an earlier launch
/// left up. The app's own card (`current`, nil once it ended or was swiped away)
/// stays, even before iOS lists it; with none, the last of `live` as iOS lists
/// them, which the app then carries on with.
public func consolidateCards(live: [String], current: String?) -> (keep: String?, end: [String]) {
    var seen = Set<String>()
    let ids = live.filter { seen.insert($0).inserted }
    let keep = current ?? ids.last
    return (keep, ids.filter { $0 != keep })
}

/// The first word, plus the second when both fit in 8 characters; a longer
/// first word is cut to 8 and ends in "…".
public func shortTitle(_ title: String) -> String {
    let words = title.split(whereSeparator: \.isWhitespace).map(String.init)
    guard let first = words.first else { return "" }
    if first.count > 8 { return String(first.prefix(8)) + "…" }
    if words.count > 1, first.count + 1 + words[1].count <= 8 { return first + " " + words[1] }
    return first
}

private let closeWords = ["Looks good", "Cool", "Excellent", "Nice", "Perfect"]

/// "Got it" for a failure, else one of five friendly words picked by a hash of
/// the id (FNV-1a, not `hashValue`, which differs on every launch).
public func closeWord(for id: String, failed: Bool) -> String {
    if failed { return "Got it" }
    var h: UInt32 = 2166136261
    for b in id.utf8 { h = (h ^ UInt32(b)) &* 16777619 }
    return closeWords[Int(h % UInt32(closeWords.count))]
}

/// The card's reply line (Detailed): the first sentence of the agent's latest
/// reply, or its first line, at most 60 characters.
public func replyLine(_ text: String?) -> String {
    let t = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    var end = t.endIndex
    for i in t.indices {
        if t[i].isNewline { end = i; break }
        let next = t.index(after: i)
        if ".!?".contains(t[i]), next == t.endIndex || t[next].isWhitespace { end = next; break }
    }
    let line = t[..<end].trimmingCharacters(in: .whitespaces)
    return line.count > 60 ? line.prefix(59).trimmingCharacters(in: .whitespaces) + "…" : line
}
