import Foundation

/// A reply's ```` ```choices ```` block (spec/chat/reply-choices.md): independent suggestions the person ticks,
/// with a note, sent as their next message. The twin of apps/desktop/src/renderer/replyChoices.ts: the message
/// must read the same from every app, because reading it back is what locks the block.
public struct ReplyChoices: Equatable, Sendable {
    public struct Item: Equatable, Sendable {
        /// The item as written, Markdown included; the sent message quotes it verbatim.
        public var text: String
        /// Written `- [x]`: the reply recommends it, so it starts ticked.
        public let suggested: Bool

        public init(text: String, suggested: Bool) {
            self.text = text
            self.suggested = suggested
        }
    }

    /// What a sent message picked: indexes in the block's order, and the note.
    public struct Answer: Equatable, Sendable {
        public let picked: [Int]
        public let note: String?

        public init(picked: [Int], note: String? = nil) {
            self.picked = picked
            self.note = note
        }
    }

    /// Words above the first item (the question), if any.
    public let title: String?
    public let items: [Item]

    /// A longer list stays a code block.
    public static let most = 30

    private static let item = try! NSRegularExpression(pattern: #"^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(?:\[([ xX])\]\s+)?(.*\S)\s*$"#)
    private static let head = try! NSRegularExpression(pattern: #"^(?:Do (?:this|these):\n((?:\d+\. .*(?:\n|$))+)|None of these\.)"#)
    private static let number = try! NSRegularExpression(pattern: #"^\d+\. "#)
    private static let none = "None of these."
    private static let notePrefix = "Note: "

    public static func isFence(_ language: String) -> Bool {
        language.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "choices"
    }

    /// The block's body, or nil when it is not a usable list (no items, too many, one twice, or words
    /// after the list), so it shows as code instead.
    public static func parse(_ body: String) -> ReplyChoices? {
        var items: [Item] = []
        var title: [String] = []
        for line in body.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
            let words = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if words.isEmpty { continue }
            let all = NSRange(line.startIndex..., in: line)
            if let m = item.firstMatch(in: line, range: all), let text = Range(m.range(at: 2), in: line) {
                let mark = Range(m.range(at: 1), in: line).map { line[$0] } ?? " "
                items.append(Item(text: line[text].trimmingCharacters(in: .whitespacesAndNewlines), suggested: mark != " "))
            } else if !items.isEmpty, line.first?.isWhitespace == true {
                items[items.count - 1].text += " " + words
            } else if items.isEmpty {
                title.append(words)
            } else {
                return nil
            }
        }
        guard !items.isEmpty, items.count <= most, Set(items.map(\.text)).count == items.count else { return nil }
        return ReplyChoices(title: title.isEmpty ? nil : title.joined(separator: " "), items: items)
    }

    /// The person's next message for these picks; empty when there is nothing to send.
    public func message(picked: Set<Int>, note: String = "") -> String {
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let texts = items.indices.filter(picked.contains).map { items[$0].text }
        var parts: [String] = []
        if !texts.isEmpty {
            parts.append((texts.count == 1 ? "Do this" : "Do these") + ":\n" + texts.enumerated().map { "\($0 + 1). \($1)" }.joined(separator: "\n"))
        } else if !note.isEmpty {
            parts.append(Self.none)
        }
        if !note.isEmpty { parts.append(Self.notePrefix + note) }
        return parts.joined(separator: "\n\n")
    }

    /// What a sent message picked from this block; nil when it is the person's own words, or names an item the block does not have.
    public func answer(in message: String) -> Answer? {
        let text = message.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let m = Self.head.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)), let all = Range(m.range, in: text) else { return nil }
        let rest = text[all.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        var note: String?
        if rest.hasPrefix(Self.notePrefix) {
            note = String(rest.dropFirst(Self.notePrefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if !rest.isEmpty {
            return nil
        }
        var picked: [Int] = []
        for line in (Range(m.range(at: 1), in: text).map { String(text[$0]) } ?? "").components(separatedBy: "\n") where !line.isEmpty {
            let quoted = Self.number.stringByReplacingMatches(in: line, range: NSRange(line.startIndex..., in: line), withTemplate: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard let at = items.firstIndex(where: { $0.text == quoted }), !picked.contains(at) else { return nil }
            picked.append(at)
        }
        if picked.isEmpty, note?.isEmpty != false { return nil }
        return Answer(picked: picked.sorted(), note: note)
    }
}

extension Session {
    /// The first message the person sent after reply `id`; nil while there is none (its choices are still open).
    /// A watch's wake-up is the agent continuing, not the person.
    public func nextUserMessage(after id: String) -> String? {
        guard let at = messages.firstIndex(where: { $0.id == id }) else { return nil }
        return messages[(at + 1)...].first { $0.role == "user" && !AgentRows.isWake($0.content) }?.content
    }
}
