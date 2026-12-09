import Foundation
import NekkoProtocol

/// When the message box's `/` menu (the computer's skills and saved prompts)
/// opens, and what picking from it leaves in the box. Mirrors the desktop's
/// `composerSkills.ts`.
public enum SlashMenu {
    /// What the menu searches for, and the text typed before its `/`.
    public struct Trigger: Equatable, Sendable {
        /// The word after the `/`, possibly empty. Matching is the caller's.
        public let query: String
        /// Everything before the `/`: empty for a message that starts with it.
        public let before: String
        /// The whole message is the `/` query (it starts with `/`).
        public var atStart: Bool { before.isEmpty }
    }

    /// The menu's query, or nil when it stays shut. A message that starts with
    /// `/` searches the whole message while it has no space (as before); any
    /// other message opens it for a `/word` at its end, after a space or line
    /// break. `a/b`, `https://x.com/` and a `/` followed by a space do not.
    public static func trigger(_ draft: String) -> Trigger? {
        if draft.hasPrefix("/") {
            return draft.contains(where: \.isWhitespace) ? nil : Trigger(query: String(draft.dropFirst()), before: "")
        }
        guard let slash = draft.lastIndex(of: "/") else { return nil }
        let query = draft[draft.index(after: slash)...]
        guard !query.contains(where: \.isWhitespace), slash > draft.startIndex,
              draft[draft.index(before: slash)].isWhitespace else { return nil }
        return Trigger(query: String(query), before: String(draft[..<slash]))
    }

    /// The box's text once a skill is picked: the `/query` goes, what was typed before it stays.
    public static func textAfterSkill(_ draft: String) -> String {
        trigger(draft)?.before ?? draft
    }

    /// Insert a saved prompt as editable text. The + menu prefixes it to the current draft;
    /// a slash choice replaces just the trailing query, leaving preceding text intact.
    public static func inserting(_ prompt: SavedPrompt, into draft: String, replacingSlash: Bool) -> String {
        let body = prompt.text(input: "")
        if replacingSlash { return trigger(draft).map { $0.before + body } ?? draft }
        guard !body.isEmpty else { return draft }
        return draft.isEmpty ? body : body + "\n\n" + draft
    }
}
