import Foundation

/// How the phone makes a Library card's picture itself, when the file's computer sent none. A computer only
/// has pictures of files someone scrolled past in its own Library, so most files arrive without one. The file is
/// already on the phone, so the picture is made from it. `nil` where there is nothing to draw from.
public enum LibraryPictureSource: Equatable, Sendable {
    /// The file is a picture: decoded down to the card's size.
    case image
    /// The file's own words, set on a page.
    case text(markdown: Bool)
    /// An HTML page or an SVG, drawn in the isolated web view.
    case page(svg: Bool)
    /// Mermaid, drawn by the app's own renderer.
    case diagram
    /// Office files and PDFs: the system's thumbnail.
    case system

    public static func choose(_ e: LibraryEntry) -> LibraryPictureSource? {
        let ext = e.fileName.lastIndex(of: ".").map { e.fileName[e.fileName.index(after: $0)...].lowercased() } ?? ""
        if ext == "svg", !e.thumbOnly { return .page(svg: true) }
        switch LibraryViewer.choose(kind: e.kind, fileName: e.fileName, thumbOnly: e.thumbOnly, kept: true) {
        case .image: return .image
        case .markdown: return .text(markdown: ext != "txt")
        case .text: return .text(markdown: false)
        case .web: return .page(svg: false)
        case .diagram: return .diagram
        case .quickLook: return .system
        case .thumbnailOnly, .missing: return nil
        }
    }
}

/// The first page of a text file as a card's picture draws it: headings, lines and gaps, never links, images or
/// tables. The same reading as the desktop's `documentThumbnail`.
public enum LibraryPictureText {
    public struct Line: Equatable, Sendable {
        public enum Style: Equatable, Sendable { case title, heading, body, code, gap }
        public let text: String
        public let style: Style

        public init(_ text: String, _ style: Style) { self.text = text; self.style = style }
    }

    /// How much of the file is read, in bytes and in lines.
    public static let maxBytes = 24_000
    static let maxLines = 60

    public static func lines(_ text: String, markdown: Bool) -> [Line] {
        var out: [Line] = []
        var code = false
        let source = text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false)
        var front = markdown && source.first?.trimmingCharacters(in: .whitespaces) == "---"
        for (i, raw) in source.enumerated() {
            if out.count >= maxLines { break }
            let line = String(raw.prefix(400)), bare = line.trimmingCharacters(in: .whitespaces)
            if front {
                if i > 0, bare == "---" || bare == "..." { front = false }
                continue
            }
            if markdown, bare.hasPrefix("```") || bare.hasPrefix("~~~") { code.toggle(); continue }
            if bare.isEmpty {
                // One gap between blocks, none before the first.
                if let last = out.last, last.style != .gap { out.append(Line("", .gap)) }
                continue
            }
            guard markdown else { out.append(Line(line, .code)); continue }
            if code { out.append(Line(line, .code)); continue }
            // A table's rule, or a line across the page.
            if bare.count >= 3, bare.allSatisfy({ "|:-*_ =".contains($0) }) { continue }
            let hashes = bare.prefix { $0 == "#" }.count
            if (1...6).contains(hashes), bare.dropFirst(hashes).first == " " {
                let words = plain(String(bare.dropFirst(hashes)))
                if !words.isEmpty { out.append(Line(words, hashes == 1 ? .title : .heading)) }
                continue
            }
            var body = bare
            while body.hasPrefix(">") { body = String(body.dropFirst()).trimmingCharacters(in: .whitespaces) }
            for bullet in ["- ", "* ", "+ "] where body.hasPrefix(bullet) { body = "• " + body.dropFirst(2); break }
            let words = plain(body)
            if !words.isEmpty { out.append(Line(words, .body)) }
        }
        while out.last?.style == .gap { out.removeLast() }
        return out
    }

    /// The words of a Markdown line: a link's text, an image's description, no marks.
    static func plain(_ line: String) -> String {
        line.replacingOccurrences(of: #"!?\[([^\]]*)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"[`*~]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\s*\|\s*"#, with: "  ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }
}
