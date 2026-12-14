import Foundation

/// The pages a reply drew on (#4677): every page a turn fetched, and every
/// result its web searches returned, in the order they came in. A port of
/// `packages/shared/src/reply-sources.ts`; keep the two in step.
public struct ReplySource: Equatable, Sendable, Hashable {
    public let url: String
    /// The page title, when the search result gave one.
    public var title: String?
    /// The host without `www.`, as the pill shows it.
    public let host: String

    public init(url: String, title: String? = nil, host: String) {
        self.url = url
        self.title = title
        self.host = host
    }
}

public enum ReplySources {
    /// `fetch_url` is Nekko's (and Claude Code's WebFetch); `web_search` is Claude Code's WebSearch.
    public static let fetchTools: Set<String> = ["fetch_url", "web_fetch"]
    public static let searchTools: Set<String> = ["web_search"]
    public static func isSourceTool(_ name: String) -> Bool { fetchTools.contains(name) || searchTools.contains(name) }

    static func source(_ raw: String, title: String? = nil) -> ReplySource? {
        guard var parts = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = parts.host?.lowercased(), !host.isEmpty else { return nil }
        parts.fragment = nil
        if parts.path.isEmpty { parts.path = "/" }
        guard let url = parts.string else { return nil }
        let clean = title?.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return ReplySource(url: url, title: clean?.isEmpty == false ? clean : nil,
                           host: host.hasPrefix("www.") ? String(host.dropFirst(4)) : host)
    }

    /// The pages one tool call names: a fetch's URL, or a search's results.
    public static func of(name: String, input: [String: JSONValue], output: String? = nil) -> [ReplySource] {
        if fetchTools.contains(name) { return input["url"]?.string.flatMap { source($0) }.map { [$0] } ?? [] }
        guard searchTools.contains(name), let output, !output.isEmpty else { return [] }
        // Claude Code's WebSearch: `Links: [{"title":"…","url":"…"}, …]` on one line.
        // Plain scans, no backtracking regexes: the output is untrusted and may be huge.
        if let at = output.range(of: "Links:") {
            let rest = output[at.upperBound...]
            let line = rest[..<(rest.firstIndex(of: "\n") ?? rest.endIndex)].trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("["), line.hasSuffix("]"), let data = line.data(using: .utf8),
               let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
                let found = list.compactMap { l in (l["url"] as? String).flatMap { source($0, title: l["title"] as? String) } }
                if !found.isEmpty { return found }
            }
        }
        var out: [ReplySource] = []
        guard let re = try? NSRegularExpression(pattern: #"https?://[^\s<>"'`)\]]+"#) else { return [] }
        let ns = output as NSString
        for m in re.matches(in: output, range: NSRange(location: 0, length: ns.length)) {
            var url = ns.substring(with: m.range)
            while let last = url.last, ".,;:!?".contains(last) { url.removeLast() }
            // A markdown link `[title](url)`: the title sits just before `](`.
            var title: String?
            let start = m.range.location
            if start >= 3, ns.substring(with: NSRange(location: start - 2, length: 2)) == "](" {
                let lo = max(0, start - 3 - 200)
                let open = ns.range(of: "[", options: .backwards, range: NSRange(location: lo, length: start - 2 - lo))
                if open.location != NSNotFound {
                    let text = ns.substring(with: NSRange(location: open.location + 1, length: start - 2 - open.location - 1))
                    if !text.contains("\n"), !text.contains("]") { title = text }
                }
            }
            if let s = source(url, title: title) { out.append(s) }
        }
        return out
    }

    /// Add `more` to `list`, skipping pages already in it (a later title fills a missing one).
    public static func merge(_ list: [ReplySource], _ more: [ReplySource]) -> [ReplySource] {
        var out = list
        for s in more {
            if let at = out.firstIndex(where: { $0.url == s.url }) {
                if out[at].title == nil, let t = s.title { out[at].title = t }
            } else { out.append(s) }
        }
        return out
    }

    /// Each turn's sources, keyed by the id of the turn's reply: its last
    /// assistant block with text. A turn runs from one prompt to the next.
    public static func byReply(_ blocks: [Block]) -> [String: [ReplySource]] {
        var byReply: [String: [ReplySource]] = [:]
        var sources: [ReplySource] = []
        var reply: String?
        func close() {
            if let reply, !sources.isEmpty { byReply[reply] = sources }
            sources = []
            reply = nil
        }
        for b in blocks {
            switch b {
            case .user, .compaction: close()
            case .assistant(let id, let text, _, _, _):
                if text.contains(where: { !$0.isWhitespace }) { reply = id }
            case .tool(_, let name, _, let status, let output, let input):
                guard isSourceTool(name) else { continue }
                sources = merge(sources, of(name: name, input: input, output: status == .error ? nil : output))
            }
        }
        close()
        return byReply
    }
}
