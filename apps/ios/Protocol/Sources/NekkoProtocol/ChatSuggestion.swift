import Foundation

/// The next message a chat suggests once a turn has ended (`chat:suggest`), shown as the box's
/// ghost placeholder (the desktop's `ghostSuggestion`). It is pinned to the assistant message it
/// followed and goes as soon as the chat runs again or that message is no longer the last.
public struct ChatSuggestion: Equatable, Sendable {
    public let next: String
    public let options: [String]
    /// The id of the assistant message this was asked after.
    public let messageId: String

    public init(next: String, options: [String] = [], messageId: String) {
        self.next = next
        self.options = options
        self.messageId = messageId
    }

    /// The reply `{ "next": string | null, "options": [string] }`, or nil when there is nothing to offer
    /// (null, an empty or blank `next`, or a reply of another shape).
    public static func from(_ raw: JSONValue?, messageId: String) -> ChatSuggestion? {
        guard let raw, raw.object != nil, let next = raw.str("next")?.trimmingCharacters(in: .whitespacesAndNewlines), !next.isEmpty else { return nil }
        let options = (raw["options"]?.array ?? []).compactMap(\.string).filter { !$0.isEmpty }
        return ChatSuggestion(next: next, options: options, messageId: messageId)
    }

    /// The id of the last message when it is the assistant's: what a suggestion follows. Nil otherwise.
    public static func anchor(_ messages: [ChatMessage]) -> String? {
        guard let last = messages.last, last.role == "assistant" else { return nil }
        return last.id
    }

    /// Still worth showing: the chat is not running and the assistant's message it follows is still the last.
    public func isCurrent(running: Bool, anchor: String?) -> Bool {
        !running && anchor == messageId
    }
}
