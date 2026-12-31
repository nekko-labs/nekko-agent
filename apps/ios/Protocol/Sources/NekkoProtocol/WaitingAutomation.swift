import Foundation

/// One run that waits for the owner's yes, as `automations:waiting` sends it (#5806):
/// all of the question, or `blocked` with why the phone was not sent all of it.
public struct WaitingAutomation: Equatable, Sendable, Identifiable {
    /// Why this phone can't show all of what it asks. A yes covers all of it, so none is offered then.
    public enum Block: Equatable, Sendable {
        /// Part of it looks like a password or key, so it stayed on the computer.
        case hidden
        /// A file is too large to send.
        case size
        /// This app can't open that kind of file.
        case kind(String)
        /// A reason from a newer computer.
        case other
    }

    public struct File: Equatable, Sendable, Identifiable {
        /// Its place in the question: what `automations:file` is asked for.
        public let id: Int
        public let name: String
        public let size: Int64
        public let block: Block?
    }

    public let runId: String
    public let workflowId: String
    public let name: String
    public let step: String
    /// Names this exact question. An answer carries it, so a yes never covers another one.
    public let hash: String
    public let text: String
    public let askedAt: Int64
    public let expiresAt: Int64?
    public let files: [File]
    public let editable: Bool
    /// It asks again because a file changed after it asked.
    public let changed: Bool
    /// Why there is no yes from this phone, or nil.
    public let block: Block?

    public var id: String { runId }

    private static func block(_ v: JSONValue?) -> Block? {
        guard let v, !v.isNull else { return nil }
        switch v.string {
        case "hidden"?: return .hidden
        case "size"?: return .size
        default: return .other
        }
    }

    public static func from(_ v: JSONValue) -> WaitingAutomation? {
        guard let runId = v.str("runId"), let hash = v.str("hash"), !hash.isEmpty else { return nil }
        let files = (v["files"]?.array ?? []).enumerated().map { i, f in
            let name = f.str("name") ?? ""
            return File(id: i, name: name, size: f.long("size") ?? 0,
                        block: block(f["blocked"]) ?? (ArtifactKind(path: name) == nil ? .kind(name) : nil))
        }
        let whole = v.str("text") != nil && v["files"]?.array != nil
        return WaitingAutomation(
            runId: runId, workflowId: v.str("workflowId") ?? "", name: v.str("name") ?? "", step: v.str("step") ?? "", hash: hash,
            text: v.str("text") ?? "", askedAt: v.long("askedAt") ?? 0, expiresAt: v.long("expiresAt"), files: files,
            editable: v.flag("editable"), changed: v.flag("changed"),
            block: block(v["blocked"]) ?? files.lazy.compactMap(\.block).first ?? (whole ? nil : .other))
    }

    public static func list(_ v: JSONValue?) -> [WaitingAutomation] { (v?.array ?? []).compactMap(from) }

    /// `workflow:answer`'s argument. `edited` goes along with a yes only when the owner may change the text and did.
    public func answer(yes: Bool, edited: String? = nil) -> JSONValue {
        var o: [String: JSONValue] = ["runId": .string(runId), "hash": .string(hash), "yes": .bool(yes)]
        if yes, editable, let edited, edited.trimmingCharacters(in: .whitespacesAndNewlines) != text { o["text"] = .string(edited) }
        return .object(o)
    }

    /// What became of an answer. The first one counts, from the computer or any phone.
    public enum Reply: Equatable, Sendable {
        case counted, answered, expired, changed

        public static func from(_ v: JSONValue) -> Reply {
            if v.flag("ok") { return .counted }
            switch v.str("why") {
            case "expired"?: return .expired
            case "changed"?: return .changed
            default: return .answered
            }
        }
    }
}
