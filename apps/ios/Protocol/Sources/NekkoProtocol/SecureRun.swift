import Foundation

/// A reply's ```` ```secure-run ```` block (spec/chat/secure-run-card.md), read only to show it. The values are
/// entered on the computer the chat runs on, whose engine (`crates/nekko-tools/src/secure_run.rs`) is what checks
/// a block and refuses one, so this reader is looser than it.
public struct SecureRun: Equatable, Sendable {
    public enum Kind: String, Equatable, Sendable { case file, secret, text, hypergate }

    /// Something the command needs. For `hypergate`, the label is the key's id there.
    public struct Ask: Equatable, Sendable {
        public let kind: Kind
        public let label: String

        public init(_ kind: Kind, _ label: String) {
            self.kind = kind
            self.label = label
        }
    }

    /// A stretch of the command; `blank` stands for a value, by its name.
    public struct Part: Equatable, Sendable {
        public let text: String
        public let blank: Bool

        public init(_ text: String, blank: Bool = false) {
            self.text = text
            self.blank = blank
        }
    }

    /// How the person ended it, read from the message their computer sent.
    public enum Outcome: Equatable, Sendable { case worked, failed(code: Int?), skipped, stopped }

    public let title: String
    public let asks: [Ask]
    /// The program and its arguments as written, without the text it gets as input.
    public let command: String

    private static let mostBytes = 8192
    private static let blank = try! NSRegularExpression(pattern: #"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)(?:\.path)?\s*\}\}"#)
    private static let link = try! NSRegularExpression(pattern: #"(?:^|\s+)\(?https://\S+$"#)
    private static let source = try! NSRegularExpression(pattern: #"(?:^|\s+)from\s+[A-Za-z_][A-Za-z0-9_]*\s+\S*\*\S*$"#)

    public static func isFence(_ language: String) -> Bool {
        language.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "secure-run"
    }

    /// The block's body, or nil when it does not read as one, so it shows as code instead.
    public static func parse(_ body: String) -> SecureRun? {
        guard body.utf8.count <= mostBytes else { return nil }
        let body = body.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.unicodeScalars.contains(where: hides) else { return nil }
        let lines = body.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        let title = lines[0]
        guard !title.isEmpty, keyword(title) == nil else { return nil }
        var asks: [Ask] = []
        var command: String?
        for line in lines.dropFirst() where !line.isEmpty {
            guard let (word, rest) = keyword(line) else { return nil }
            if word == "input" { break }
            switch word {
            case "run":
                guard command == nil, !rest.isEmpty else { return nil }
                command = rest
            case "use":
                guard let id = rest.split(whereSeparator: \.isWhitespace).first else { return nil }
                asks.append(Ask(.hypergate, String(id)))
            default:
                guard let kind = Kind(rawValue: word), let colon = rest.firstIndex(of: ":") else { return nil }
                let name = rest[..<colon].trimmingCharacters(in: .whitespaces)
                guard !name.isEmpty else { return nil }
                let label = label(String(rest[rest.index(after: colon)...]), kind)
                asks.append(Ask(kind, label.isEmpty ? name : label))
            }
        }
        guard let command, !asks.isEmpty else { return nil }
        return SecureRun(title: title, asks: asks, command: command)
    }

    /// The command cut at its blanks, `{{NAME}}` and `{{NAME.path}}`, each shown as its name.
    public var parts: [Part] {
        var out: [Part] = []
        var at = command.startIndex
        for m in Self.blank.matches(in: command, range: NSRange(command.startIndex..., in: command)) {
            guard let all = Range(m.range, in: command), let name = Range(m.range(at: 1), in: command) else { continue }
            if at < all.lowerBound { out.append(Part(String(command[at..<all.lowerBound]))) }
            out.append(Part(String(command[name]), blank: true))
            at = all.upperBound
        }
        if at < command.endIndex { out.append(Part(String(command[at...]))) }
        return out
    }

    /// How this card ended, from what the person said after the reply. A failure can be tried again on the
    /// computer, so it stands only until something later ends the card.
    public func outcome(in said: [String]) -> Outcome? {
        var last: Outcome?
        for message in said {
            guard let found = outcome(message) else { continue }
            guard case .failed = found else { return found }
            last = found
        }
        return last
    }

    private func outcome(_ message: String) -> Outcome? {
        let first = message.replacingOccurrences(of: "\r\n", with: "\n").prefix { $0 != "\n" }
        switch first {
        case "Ran: \(title). It worked.": return .worked
        case "Skipped: \(title).": return .skipped
        case "Stopped: \(title).": return .stopped
        case "Ran: \(title). It failed.": return .failed(code: nil)
        default:
            let start = "Ran: \(title). It failed with exit code "
            guard first.hasPrefix(start), first.hasSuffix("."), let code = Int(first.dropFirst(start.count).dropLast()) else { return nil }
            return .failed(code: code)
        }
    }

    /// A line's first word when the block knows it. A title such as "Run the release" or "text me" is neither.
    private static func keyword(_ line: String) -> (String, String)? {
        let end = line.firstIndex(where: \.isWhitespace) ?? line.endIndex
        let word = String(line[..<end])
        let rest = line[end...].trimmingCharacters(in: .whitespaces)
        switch word {
        case "input": return rest.isEmpty ? (word, rest) : nil
        case "file", "secret", "text": return rest.contains(":") ? (word, rest) : nil
        case "use", "run": return (word, rest)
        default: return nil
        }
    }

    /// The words of a label, without where to get the value or which file's name it comes from.
    private static func label(_ text: String, _ kind: Kind) -> String {
        func cut(_ s: String, _ r: NSRegularExpression) -> String {
            r.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "").trimmingCharacters(in: .whitespaces)
        }
        let text = text.trimmingCharacters(in: .whitespaces)
        var words = cut(text, link)
        // `OpenAI key (from https://...)`: the link was the end of an aside.
        if words != text, let open = words.lastIndex(of: "("), !words[open...].contains(")") {
            words = words[..<open].trimmingCharacters(in: .whitespaces)
        }
        return kind == .text ? cut(words, source) : words
    }

    /// A character that can hide or reorder what the card shows.
    private static func hides(_ c: Unicode.Scalar) -> Bool {
        if c == "\n" || c == "\t" { return false }
        switch c.value {
        case 0..<0x20, 0x7F...0x9F, 0xAD, 0x61C, 0x180E, 0x200B...0x200F, 0x2028...0x202E, 0x2060...0x206F, 0xFE00...0xFE0F, 0xFEFF,
             0xFFF9...0xFFFB, 0xE0000...0xE01EF: return true
        default: return false
        }
    }
}

extension Session {
    /// What the person said after reply `id`, oldest first; nil where a `secure-run` block stays code: the reply is
    /// not saved, or the computer runs nothing from this chat (a sandbox or a sub-agent's own transcript).
    public func saidAfter(_ id: String) -> [String]? {
        guard parentSessionId == nil, executionMode != "sandbox", let at = messages.firstIndex(where: { $0.id == id }) else { return nil }
        return messages[(at + 1)...].filter { $0.role == "user" }.map(\.content)
    }
}
