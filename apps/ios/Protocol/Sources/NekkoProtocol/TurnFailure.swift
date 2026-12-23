import Foundation

/// Why the turn that ended a chat stopped, as the computer saved it (`turnFailure`): shown after the
/// transcript until the chat moves on, so a chat opened later still says what happened to it.
/// The desktop's `savedTurnFailure` (agent-console/interruption.ts).
public struct TurnFailure: Equatable, Sendable {
    public let message: String
    /// The message the transcript ended on; a newer one retires the failure.
    public let afterMessageId: String?
    /// The computer continues the chat by itself then (epoch ms), as someone asked on a computer.
    public let continueAt: Int64?

    public init(message: String, afterMessageId: String? = nil, continueAt: Int64? = nil) {
        self.message = message
        self.afterMessageId = afterMessageId
        self.continueAt = continueAt
    }

    public static func from(_ v: JSONValue?) -> TurnFailure? {
        guard let message = v?.str("message"), !message.isEmpty else { return nil }
        return TurnFailure(message: message, afterMessageId: v?.str("afterMessageId"), continueAt: v?.long("continueAt").flatMap { $0 > 0 ? $0 : nil })
    }

    /// As `from` reads it back, for the phone's saved copy.
    public var json: JSONValue {
        var o: [String: JSONValue] = ["message": .string(message)]
        if let afterMessageId { o["afterMessageId"] = .string(afterMessageId) }
        if let continueAt { o["continueAt"] = .int(continueAt) }
        return .object(o)
    }
}

/// A reply that ended early, in the words the chat shows.
public struct StoppedReply: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        /// The plan's or provider's allowance is spent.
        case limit
        /// The person stopped it.
        case paused
        /// The app or computer went away while it ran.
        case interrupted
        case failed
    }

    public let kind: Kind
    /// The provider's own words, for `limit` and `failed`.
    public let message: String
    /// When the limit resets, if the message or the provider's windows say so and it is still ahead (epoch ms).
    public let resetAt: Int64?
    /// The time the message gave for the reset has come: Retry should work now.
    public let hasReset: Bool
    /// The computer will continue by itself then (epoch ms).
    public let continueAt: Int64?
    /// The transcript ends on the prompt: the reply stopped before it wrote anything.
    public let nothingWritten: Bool

    public init(kind: Kind, message: String, resetAt: Int64? = nil, hasReset: Bool = false, continueAt: Int64? = nil, nothingWritten: Bool = false) {
        self.kind = kind
        self.message = message
        self.resetAt = resetAt
        self.hasReset = hasReset
        self.continueAt = continueAt
        self.nothingWritten = nothingWritten
    }

    /// Nothing went wrong: the way on is Continue (or Edit message) rather than Retry.
    public var continues: Bool { kind == .paused || kind == .interrupted }
}

extension Session {
    /// The reply that ended this transcript, when it ended early; nil while one runs or once anything newer was said.
    public func stoppedReply(limits: ProviderLimits? = nil, now: Int64) -> StoppedReply? {
        guard !running, chatType != "image", chatType != "voice", let last = messages.last else { return nil }
        if let failure = turnFailure, failure.afterMessageId == last.id {
            if failure.message == "Stopped" { return StoppedReply(kind: .paused, message: "", continueAt: failure.continueAt, nothingWritten: last.role == "user") }
            guard UsageLimit.isLimit(failure.message) else { return StoppedReply(kind: .failed, message: failure.message, continueAt: failure.continueAt) }
            // "resets 7:50pm" means the first 7:50pm after it was said, not after the chat is opened again.
            let named = UsageLimit.resetTime(in: failure.message, now: last.createdAt ?? now)
            if let named, named <= now { return StoppedReply(kind: .limit, message: failure.message, hasReset: true, continueAt: failure.continueAt) }
            return StoppedReply(kind: .limit, message: failure.message, resetAt: named ?? UsageLimit.resetAt(failure.message, limits: limits, now: now),
                                continueAt: failure.continueAt)
        }
        // Dismissed on the computer (a saved null) stays dismissed here.
        guard !turnFailureDismissed, last.role == "assistant", last.interrupted else { return nil }
        return StoppedReply(kind: .interrupted, message: "")
    }

    /// The prompt a stopped reply answered, for Edit message; nil when a watch, not a person, sent it.
    public var promptToEdit: ChatMessage? {
        guard let prompt = messages.last(where: { $0.role == "user" }),
              // The first line of a watch's wake-up, which the computer sends as a user turn (`isWatchWake` on the desktop).
              prompt.content.range(of: #"^\[Agent watch [^\]\n]+\]\n"#, options: .regularExpression) == nil else { return nil }
        return prompt
    }

    fileprivate var lastPromptId: String? { messages.last { $0.role == "user" }?.id }
}

/// What each chat's last turn began with, so a stopped reply's Continue can say the chat's settings
/// were changed since (`useChangedOptions` on the desktop, `BegunTurns` on Android). A turn that began on
/// the computer, or before the app started, counts from when this phone first saw it.
public struct BegunTurns: Sendable {
    private struct Began: Sendable {
        let promptId: String?
        let options: [JSONValue]
    }

    /// Sent from here and not in the chat yet; its `promptId` is the prompt before it.
    private var sent: [String: Began] = [:]
    private var begun: [String: Began] = [:]

    public init() {}

    public mutating func sending(_ chat: String, _ session: Session, _ options: [JSONValue]) {
        sent[chat] = Began(promptId: session.lastPromptId, options: options)
    }

    public mutating func notSent(_ chat: String) { sent[chat] = nil }

    public mutating func resuming(_ chat: String, _ session: Session, _ options: [JSONValue]) {
        begun[chat] = Began(promptId: session.lastPromptId, options: options)
    }

    /// The chat as just read; `live` while a turn runs in it or its last one stopped early.
    public mutating func read(_ chat: String, _ session: Session, _ options: [JSONValue], live: Bool) {
        let prompt = session.lastPromptId
        if !live { return }
        if let known = begun[chat], known.promptId == prompt { return }
        let mine = sent[chat]
        if let mine, mine.promptId == prompt { return }
        sent[chat] = nil
        begun[chat] = Began(promptId: prompt, options: mine?.options ?? options)
    }

    public func changed(_ chat: String, _ session: Session, _ options: [JSONValue]) -> Bool {
        guard let turn = begun[chat], turn.promptId == session.lastPromptId else { return false }
        return turn.options != options
    }

    /// The choices a turn runs with. Those the app makes for itself while one runs (tools allowed for
    /// this chat, known recipients, attached files) are left out. Unset, off and empty are the same choice.
    public static func options(_ s: Session, providerId: String?, modelId: String?) -> [JSONValue] {
        func text(_ v: String?) -> JSONValue { .string(v ?? "") }
        func list(_ v: [String]?) -> JSONValue { .array(Set(v ?? []).sorted().map { .string($0) }) }
        return [
            text(providerId), text(modelId), .bool(s.autoProviderSwitch == true),
            text(s.effort), text(s.mode), text(s.savedModeId), text(s.orchestrationMode), text(s.executionMode),
            .object(s.runOptions.filter { !$0.value.isNull && $0.value != .bool(false) && $0.value != .string("") }),
            list(s.disabledTools), list(s.disabledMcpServers), list(s.disabledConnectors),
            list(s.approachSkills), text(s.workspaceId), list(s.supportingWorkspaceIds),
        ]
    }
}

/// When the usage limit that stopped a reply resets. The twin of packages/shared/src/limit-reset.ts:
/// change both together.
public enum UsageLimit {
    private static func rx(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: [.caseInsensitive]) }

    private static let notLimit = rx(#"context (window|length)|output (token )?limit|max_tokens|too long"#)
    private static let limit = rx(#"\b(usage|session|weekly|5-hour|five-hour|rate) limit\b|\blimit (was )?reached\b|\bhit your [\w-]+(?: [\w-]+)? limit\b|\bout of (extra )?usage\b"#)
    private static let epoch = rx(#"\|\s*(\d{10}|\d{13})\b"#)
    private static let relative = rx(#"\bresets?\s+in\s+(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:(?:ou)?rs?)?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?)?"#)
    private static let months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
    private static let absolute = rx(#"\bresets?\s+(?:at\s+|on\s+)?(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?(?:\s*\(([^)]+)\))?"#)

    private static let minute: Int64 = 60_000
    private static let day: Int64 = 24 * 60 * 60_000

    private static func groups(_ re: NSRegularExpression, _ s: String) -> [String?]? {
        guard let m = re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) else { return nil }
        return (0..<m.numberOfRanges).map { Range(m.range(at: $0), in: s).map { String(s[$0]) } }
    }

    /// A plan's or provider's allowance is spent, not the context window or a reply's output cap.
    public static func isLimit(_ message: String) -> Bool { groups(notLimit, message) == nil && groups(limit, message) != nil }

    /// The reset time the message names (epoch ms), or nil when it names none.
    public static func resetTime(in message: String, now: Int64, local: TimeZone = .current) -> Int64? {
        if let g = groups(epoch, message), let n = g[1].flatMap(Int64.init) { return n < 1_000_000_000_000 ? n * 1000 : n }
        if let g = groups(relative, message), g[1] != nil || g[2] != nil || g[3] != nil {
            let n = g.dropFirst().map { $0.flatMap(Int64.init) ?? 0 }
            return now + ((n[0] * 24 + n[1]) * 60 + n[2]) * minute
        }
        // A bare number ("resets 3") is too vague: it needs am/pm or minutes.
        guard let g = groups(absolute, message), g[4] != nil || g[5] != nil, var hour = g[3].flatMap(Int.init) else { return nil }
        let minutes = g[4].flatMap(Int.init) ?? 0
        if let half = g[5]?.lowercased() {
            guard (1...12).contains(hour) else { return nil }
            hour = hour % 12 + (half.hasPrefix("p") ? 12 : 0)
        }
        guard hour <= 23, minutes <= 59 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = g[6].flatMap { TimeZone(identifier: $0.trimmingCharacters(in: .whitespaces)) } ?? local
        let today = calendar.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: Double(now) / 1000))
        func at(year: Int, month: Int, day: Int) -> Int64? {
            calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minutes))
                .map { Int64($0.timeIntervalSince1970 * 1000) }
        }
        guard let year = today.year, let month = today.month, let date = today.day else { return nil }
        if let name = g[1]?.lowercased(), let named = months.firstIndex(of: name), let d = g[2].flatMap(Int.init) {
            // "resets Jan 2" read in late December is next year's.
            guard let t = at(year: year, month: named + 1, day: d) else { return nil }
            return t < now - 180 * day ? at(year: year + 1, month: named + 1, day: d) : t
        }
        // A time already past today is tomorrow's (a few minutes' grace for a clock running ahead).
        guard let t = at(year: year, month: month, day: date) else { return nil }
        return t < now - 5 * minute ? at(year: year, month: month, day: date + 1) : t
    }

    /// When the limit behind `message` resets, if known and still ahead: the message's own time, else the
    /// latest reset among the windows the provider marked as spent.
    public static func resetAt(_ message: String, limits: ProviderLimits?, now: Int64) -> Int64? {
        guard isLimit(message) else { return nil }
        let spent = (limits?.windows ?? []).filter { $0.limited || $0.usedPercent >= 100 }.compactMap(\.resetAt).filter { $0 > now }
        return (resetTime(in: message, now: now) ?? spent.max()).flatMap { $0 > now ? $0 : nil }
    }
}
