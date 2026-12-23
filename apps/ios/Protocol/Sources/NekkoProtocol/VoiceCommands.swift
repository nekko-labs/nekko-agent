import Foundation

/// A change to what is already in the message box: the last words or sentence, one phrase for another
/// (`to` empty removes it), or the last such change taken back. `text` is what was said: a phrase the
/// box does not hold is typed, never dropped.
public enum VoiceEdit: Equatable, Sendable {
    case deleteWords(Int), deleteSentences(Int), restore
    case replace(from: String, to: String, text: String)
}

/// What a spoken segment means. A twin of apps/desktop/src/renderer/voiceCommands.ts:
/// both run packages/shared/fixtures/voice-commands.json, so change them together.
/// `navigate` carries the desktop view id ("settings"), `go` a desktop or screen
/// target ("desktop:2", "desktop:-1", "screen:3"); the app decides what they do on a phone.
public enum VoiceIntent: Equatable, Sendable {
    case edit(VoiceEdit)
    case dictation(String), newSession, archiveSession, navigate(String), go(String), erase, clear, send, status, ship
    case openChat(query: String, text: String)
    case pick(Int), yes, no, unknown(String)
    /// Save a command: its phrase and what it sends, when they were said along with it.
    case addCommand(say: String?, text: String?)
    /// A command the user saved, by id.
    case custom(String)
    /// Translate this chat from now on; without `from`, from the language the user speaks.
    case translate(from: String?, to: String), stopTranslating
}

private func rx(_ pattern: String) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) }

/// Capture groups of the first match (group 0 first, an unmatched group is ""), nil when there is none.
private func groups(_ re: NSRegularExpression, _ s: String) -> [String]? {
    guard let m = re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) else { return nil }
    return (0..<m.numberOfRanges).map { Range(m.range(at: $0), in: s).map { String(s[$0]) } ?? "" }
}

private func matches(_ re: NSRegularExpression, _ s: String) -> Bool { groups(re, s) != nil }

// Recognizers spell the wake word as they hear it: Nekko, Neko, Neco, Necko, Necco.
private let wake = rx(#"^ne[ck][ck]?o\b[\s,:.!?-]*"#)
/// The app-wide microphone is explicitly opened, so the address is optional.
public func droppingNekkoAddress(_ text: String) -> String {
    strip(wake, text.trimmingCharacters(in: .whitespacesAndNewlines))
}

/// Interpret spoken punctuation in message text, not in routing or chat names.
public func formatSpokenPunctuation(_ text: String) -> String {
    marked(text).trimmingCharacters(in: .whitespacesAndNewlines)
}

private func marked(_ text: String) -> String {
    var result = text
    for (pattern, replacement) in spokenMarks {
        result = pattern.stringByReplacingMatches(in: result, range: NSRange(result.startIndex..., in: result), withTemplate: replacement)
    }
    return result
}

/// The draft with dictated words added, and the piece "erase that" takes back. A mark said on its own after a pause
/// joins the word before it ("Hello" then "comma" is "Hello,"), replacing a full stop the recognizer closed that
/// piece with, and "new line" on its own still starts one. The twin of Android's `addSpoken`.
public func addSpoken(_ words: String, to draft: String) -> (draft: String, piece: String) {
    let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
    // Recognizers close a lone "comma" like any sentence: "Comma."
    let bare = strip(trailingPunct, words)
    let lone = [",", ".", "?", "!", "\n", "\n\n"].contains(marked(bare)) && marked(bare) != bare
    let text = (lone ? marked(bare) : marked(words)).trimmingCharacters(in: .whitespaces)
    guard let first = text.first else { return (draft, "") }
    var draft = draft
    if lone, !first.isNewline {
        while draft.last == " " { draft.removeLast() }
        if draft.last == "." || draft.last == "," { draft.removeLast() }
    }
    let joins = draft.isEmpty || draft.last?.isWhitespace == true || first.isNewline || ",.?!".contains(first)
    let piece = (joins ? "" : " ") + text
    return (draft + piece, piece)
}

private let spokenMarks: [(NSRegularExpression, String)] = [
    (rx(#"[ \t]*\b(?:new paragraph)\b[ \t]*"#), "\n\n"),
    (rx(#"[ \t]*\b(?:new line|newline)\b[ \t]*"#), "\n"),
    (rx(#"[ \t]*\b(?:period|full stop)\b(?=\s|$)"#), "."),
    (rx(#"[ \t]*\bcomma\b(?=\s|$)"#), ","),
    (rx(#"[ \t]*\bquestion mark\b(?=\s|$)"#), "?"),
    (rx(#"[ \t]*\bexclamation (?:mark|point)\b(?=\s|$)"#), "!"),
]
private let wakeOnly = rx(#"^ne[ck][ck]?o\b[\s,:.!?-]*$"#)
private let newSession = rx(#"^(?:(?:create|start|open)(?: a)? new (?:session|chat|agent)|new (?:agent )?(?:session|chat|agent)|let's (?:make|start|create) a new (?:change|session|chat|task))$"#)
private let archiveSession = rx(#"^(?:complete|finish|archive) (?:this|the current) (?:session|chat|agent)$"#)
private let erase = rx(#"^(?:erase|scratch|cancel|undo) that$"#)
private let backspace = rx(#"^backspace$"#)
private let restore = rx(#"^(?:put (?:it|that) back|undo the (?:change|delete))$"#)
private let deleteTail = rx(#"^(?:delete|remove|erase) (?:the )?(?:last|previous) (?:(\w+) )?(word|sentence)s?$"#)
private let change = rx(#"^(?:change (.+?) to|replace (.+?) with) (.+)$"#)
private let deleteWord = rx(#"^(?:delete|remove|erase) the words? (.+)$"#)
private let clear = rx(#"^clear(?: everything| all| it)?$"#)
private let send = rx(#"^send(?: it| that)?$"#)
private let ship = rx(#"^ship(?: it| that)?$"#)
private let status = rx(#"^(?:status|how(?:'s| is) it going|what's the status)$"#)
private let yes = rx(#"^(?:yes|yeah|yep|confirm|do it)$"#)
private let no = rx(#"^(?:no|nope|cancel|never ?mind)$"#)
private let pickRe = rx(#"^(?:the )?(first|second|third|one|two|three|1|2|3)(?: one)?$"#)
private let stepRe = rx(#"^(?:go to |switch to |move to )?(?:the )?(next|previous|last) (?:desktop|space)$"#)
private let toRe = rx(#"^(?:go to|switch(?: to)?|move to|show) (?:the )?(desktop|space|screen|monitor|display) (\w+)$"#)
private let openPrefix = rx(#"^(?:go to|open|show|switch to) (?:the )?"#)
private let tabSuffix = rx(#" (?:tab|page)$"#)
private let otherOne = rx(#"^open the (?:other )?one (?:about|related to|on) (.+)$"#)
private let switchOpen = rx(#"^(?:switch to|open) (.+)$"#)
private let articlePrefix = rx(#"^(?:the|a) "#)
private let screenWords = rx(#"^(?:desktop|space|screen|monitor|display)"#)
private let trailingPunct = rx(#"[.!?]+$"#)
private let sentenceEnd = rx(#"(?<=[.!?])\s+"#)

private let views: [String: String] = ["agent board": "command", "command center": "command", "agents": "command", "models": "models", "model providers": "models", "model server": "modelserver", "settings": "settings", "connectors": "connectors", "memory": "memory", "skills": "skills", "training": "training", "workflows": "workflows", "design": "design", "artifacts": "artifacts"]
private let picks: [String: Int] = ["first": 1, "one": 1, "1": 1, "second": 2, "two": 2, "2": 2, "third": 3, "three": 3, "3": 3]
private let numberWords: [String: Int] = ["one": 1, "two": 2, "to": 2, "too": 2, "three": 3, "four": 4, "for": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9]

private func strip(_ re: NSRegularExpression, _ s: String) -> String {
    re.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "")
}

/// Only an explicit leading address can turn dictation into an app action. `commands` are the ones the user saved.
public func parseVoiceIntent(_ text: String, commands: [VoiceCommand] = []) -> VoiceIntent {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let address = groups(wake, trimmed)?[0] else { return .dictation(trimmed) }
    let spoken = String(trimmed.dropFirst(address.count)).lowercased().replacingOccurrences(of: "\u{2019}", with: "'")
    let command = strip(trailingPunct, spoken).trimmingCharacters(in: .whitespacesAndNewlines)

    if matches(newSession, command) { return .newSession }
    if matches(archiveSession, command) { return .archiveSession }
    if matches(erase, command) { return .erase }
    let asSaid = strip(trailingPunct, String(trimmed.dropFirst(address.count))).trimmingCharacters(in: .whitespacesAndNewlines)
    if let edit = parseEdit(asSaid, said: trimmed) { return .edit(edit) }
    if let add = parseAdd(asSaid) { return add }
    if let translate = parseTranslate(command) { return translate }
    if matches(clear, command) { return .clear }
    if matches(send, command) { return .send }
    if matches(ship, command) { return .ship }
    if matches(status, command) { return .status }
    if matches(yes, command) { return .yes }
    if matches(no, command) { return .no }
    if let g = groups(pickRe, command), let n = picks[g[1]] { return .pick(n) }
    if let target = parseGo(command) { return .go(target) }
    let target = strip(tabSuffix, strip(openPrefix, command))
    if target != command, let view = views[target] { return .navigate(view) }
    // Everything built in wins over a saved command, except the loosest one below: any words after "open".
    if let custom = commands.first(where: { phraseKey($0.say) == phraseKey(command) }) { return .custom(custom.id) }
    // Views and desktop/screen words keep winning; whatever else follows "open" or "switch to" names a chat.
    let chat = groups(otherOne, command) ?? groups(switchOpen, command)
    if let chat {
        let query = strip(articlePrefix, chat[1])
        if views[strip(tabSuffix, query)] == nil, !matches(screenWords, query) { return .openChat(query: query, text: trimmed) }
    }
    return .unknown(trimmed)
}

/// A phrase as commands are compared: lowercase words, however the recognizer punctuated them.
private func phraseKey(_ s: String) -> String {
    s.lowercased().replacingOccurrences(of: "\u{2019}", with: "").replacingOccurrences(of: "'", with: "")
        .components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }.joined(separator: " ")
}

private let addCommand = rx(#"^(?:add|create|make|save)(?: me)?(?: an?| the)?(?: new)?(?: voice)? command(?:(?: for)? (?:this|that|it))?(?: (?:called|named) (.+?)(?: (?:that|which) (?:says?|sends?) (.+))?)?$"#)
private let saveAsCommand = rx(#"^save (?:this|that|it) as (?:an? )?(?:new )?(?:voice )?command(?: (?:called|named) (.+))?$"#)

/// "add a new command for this", "add a command called standup that says post the standup", "save this as a command".
private func parseAdd(_ spoken: String) -> VoiceIntent? {
    let s = spoken.replacingOccurrences(of: ",", with: "")
    guard let g = groups(addCommand, s) ?? groups(saveAsCommand, s) else { return nil }
    func part(_ i: Int) -> String? {
        guard i < g.count else { return nil }
        let t = g[i].trimmingCharacters(in: .whitespaces)
        return t.isEmpty ? nil : t
    }
    return .addCommand(say: part(1), text: part(2))
}

private let phraseEdges = rx(#"^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$"#)
private let wakeWord = rx(#"^ne[ck][ck]?o\b"#)

/// What the user said for a new command, as it is saved; nil when it cannot be one: empty, too long, or words
/// "Nekko, ..." already does something with (a chat to open is not: a saved phrase wins over that).
public func commandPhrase(_ said: String) -> String? {
    let words = strip(phraseEdges, strip(wakeWord, said.trimmingCharacters(in: .whitespacesAndNewlines)).replacingOccurrences(of: "\u{2019}", with: "'"))
    let say = words.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    guard !say.isEmpty, say.unicodeScalars.count <= VoiceLists.Limits.say else { return nil }
    switch parseVoiceIntent("Nekko \(say)") {
    case .unknown, .openChat: return say
    default: return nil
    }
}

private let stopTranslating = rx(#"^stop (?:the )?(?:translating|interpreting|translation)$"#)
private let translate = rx(#"^(?:start )?(?:translat(?:e|ing)|interpret(?:ing)?)(?: (?:this|everything|for us))?(?:(?: between| from)? (\w+) (?:and|to|into))? (?:(?:in)?to )?(\w+)$"#)

/// "translate Japanese to English", "start translating between English and Spanish", "translate to French", "stop translating".
private func parseTranslate(_ command: String) -> VoiceIntent? {
    if matches(stopTranslating, command) { return .stopTranslating }
    guard let g = groups(translate, command) else { return nil }
    func code(_ name: String) -> String? { name == "mandarin" ? "zh" : Interpret.languages.first { $0.name.lowercased() == name }?.code }
    guard let to = code(g[2]) else { return nil }
    if g[1].isEmpty { return .translate(from: nil, to: to) }
    guard let from = code(g[1]), from != to else { return nil }
    return .translate(from: from, to: to)
}

/// "delete the last two words", "backspace", "change Tuesday to Friday", "delete the word really", "put it back".
private func parseEdit(_ spoken: String, said: String) -> VoiceEdit? {
    if matches(backspace, spoken) { return .deleteWords(1) }
    if matches(restore, spoken) { return .restore }
    if let g = groups(deleteTail, spoken) {
        let n = g[1].isEmpty ? 1 : Int(g[1]) ?? numberWords[g[1].lowercased()] ?? 0
        guard (1...50).contains(n) else { return nil }
        return g[2].lowercased() == "word" ? .deleteWords(n) : .deleteSentences(n)
    }
    if let g = groups(change, spoken) { return .replace(from: g[1].isEmpty ? g[2] : g[1], to: g[3], text: said) }
    return groups(deleteWord, spoken).map { .replace(from: $0[1], to: "", text: said) }
}

private let sentenceBreak = rx(#"(?<=[.!?])\s+|\n+"#)

private func trimmingEnd(_ s: Substring) -> Substring {
    var s = s
    while s.last?.isWhitespace == true { s.removeLast() }
    return s
}

/// The draft after `edit`, nil when there is nothing to change. `restore` belongs to whoever holds the draft.
public func applyVoiceEdit(_ draft: String, _ edit: VoiceEdit) -> String? {
    switch edit {
    case .restore: return nil
    case .deleteWords(let n):
        var kept = trimmingEnd(draft[...])
        guard !kept.isEmpty else { return nil }
        for _ in 0..<n {
            while let c = kept.last, !c.isWhitespace { kept.removeLast() }
            kept = trimmingEnd(kept)
        }
        return String(kept)
    case .deleteSentences(let n):
        var kept = String(trimmingEnd(draft[...]))
        guard !kept.isEmpty else { return nil }
        for _ in 0..<n {
            let last = sentenceBreak.matches(in: kept, range: NSRange(kept.startIndex..., in: kept)).last.flatMap { Range($0.range, in: kept) }
            kept = String(trimmingEnd(kept[..<(last?.lowerBound ?? kept.startIndex)]))
        }
        return kept
    case .replace(let from, let to, _):
        // The last place it was said: what someone corrects is usually what they just dictated.
        let phrase = rx(#"(?<![\p{L}\p{N}])"# + NSRegularExpression.escapedPattern(for: from) + #"(?![\p{L}\p{N}])"#)
        guard let at = phrase.matches(in: draft, range: NSRange(draft.startIndex..., in: draft)).last.flatMap({ Range($0.range, in: draft) }) else { return nil }
        let before = String(draft[..<at.lowerBound]), after = String(draft[at.upperBound...])
        if to.isEmpty { return before + (before.last?.isWhitespace != false ? String(after.drop(while: \.isWhitespace)) : after) }
        let capital = draft[at].first?.isUppercase == true
        return before + (capital ? to.prefix(1).uppercased() + to.dropFirst() : to) + after
    }
}

/// "switch to desktop 2", "go to screen two", "next desktop", "previous space".
/// Recognizers hear "two" as "to".
private func parseGo(_ command: String) -> String? {
    if let g = groups(stepRe, command) { return "desktop:\(g[1] == "next" ? 1 : -1)" }
    guard let g = groups(toRe, command) else { return nil }
    let n = Int(g[2]) ?? numberWords[g[2]] ?? 0
    if n < 1 || n > 16 { return nil }
    return "\(g[1] == "desktop" || g[1] == "space" ? "desktop" : "screen"):\(n)"
}

private let misheardName = rx(#"\bne[ck][ck]?o\b"#)

/// The name is in no recognizer's vocabulary. The twin of the desktop's spellNekko.
public func spellNekko(_ text: String) -> String {
    misheardName.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "Nekko")
}

/// Splits a transcript at sentence ends and parses each piece; adjacent dictation pieces rejoin.
public func splitVoiceSegments(_ text: String, commands: [VoiceCommand] = []) -> [VoiceIntent] {
    var pieces: [String] = []
    var from = text.startIndex
    for m in sentenceEnd.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
        guard let r = Range(m.range, in: text) else { continue }
        pieces.append(String(text[from..<r.lowerBound])); from = r.upperBound
    }
    pieces.append(String(text[from...]))
    pieces = pieces.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var out: [VoiceIntent] = []
    var i = 0
    while i < pieces.count {
        // Recognizers punctuate a pause after the wake word ("Nekko. Send it."): it still addresses the next sentence.
        var piece = pieces[i]
        if matches(wakeOnly, piece.trimmingCharacters(in: .whitespacesAndNewlines)), i + 1 < pieces.count { piece += " " + pieces[i + 1]; i += 1 }
        i += 1
        let intent = parseVoiceIntent(piece, commands: commands)
        if case .dictation(let more) = intent, case .dictation(let had)? = out.last { out[out.count - 1] = .dictation(had + " " + more) }
        else { out.append(intent) }
    }
    return out
}

/// A transcript with a wake word said alone at its end split off (`wake`), so the next segment can carry it.
public struct WakeTail: Equatable, Sendable {
    public let rest: String
    public let wake: String
}

private let wakeTail = rx(#"(?:^|(?<=[.!?])\s+)(ne[ck][ck]?o\b[\s,:.!?-]*)$"#)

/// "Fix the bug. Nekko." → rest "Fix the bug.", wake "Nekko.". The twin of the desktop's splitWakeTail.
public func splitWakeTail(_ text: String) -> WakeTail {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let m = wakeTail.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
          let all = Range(m.range, in: trimmed), let wake = Range(m.range(at: 1), in: trimmed) else { return WakeTail(rest: trimmed, wake: "") }
    return WakeTail(rest: String(trimmed[..<all.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines),
                    wake: String(trimmed[wake]).trimmingCharacters(in: .whitespacesAndNewlines))
}
