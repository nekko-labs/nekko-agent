import Foundation

/// Which of a provider's models the picker shows before "Show more", and in what order: the
/// Swift copy of `curateProviderModels` in packages/shared/src/model-curation.ts. Keep in step.
public enum ModelCuration {
    /// An unrecognized catalog lists this many before "Show more".
    static let browseLimit = 4
    private static let claude = ["fable", "opus", "sonnet", "haiku"]
    private static let gemini = ["hydrogen", "neon", "carbon"]

    private struct Release { var family: Int; var version: [Int]; var variant: Int; var size = 0.0 }
    private struct Row { let index: Int; let model: ModelInfo; let chat: Bool; let rank: Int; let release: Release? }

    /// One account's catalog in two parts; `keep` ids (the pick, stars) never fold away.
    public static func curate(_ models: [ModelInfo], local: Bool = false, keep: Set<String> = []) -> (featured: [ModelInfo], more: [ModelInfo]) {
        let rows = models.enumerated().map { i, m in
            let chat = m.id != autoModelId && isChat(m)
            return Row(index: i, model: m, chat: chat, rank: rank(m), release: chat ? (local ? localRelease(m) : cloudRelease(m)) : nil)
        }
        let releases = rows.filter { $0.release != nil }.sorted { a, b in
            let x = a.release!, y = b.release!
            if x.family != y.family { return x.family < y.family }
            let v = compare(x.version, y.version)
            if v != 0 { return v > 0 }
            if x.size != y.size { return x.size > y.size }
            if x.variant != y.variant { return x.variant > y.variant }
            return a.index < b.index
        }
        // One cloud model per named family; for local Qwen, the sizes of its newest generation.
        var seen = Set<Double>()
        let current = releases.filter { r in
            let release = r.release!
            if local, compare(release.version, releases[0].release!.version) != 0 { return false }
            let key = local ? release.size : Double(release.family)
            if seen.contains(key) || (local && seen.count >= browseLimit) { return false }
            seen.insert(key)
            return true
        }
        let currentIds = Set(current.map(\.index))
        let older = releases.filter { !currentIds.contains($0.index) }
        let other = rows.filter { $0.release == nil }.sorted { a, b in
            if a.chat != b.chat { return a.chat }
            return a.rank != b.rank ? a.rank > b.rank : a.index < b.index
        }
        var visible = currentIds
        if current.isEmpty || models.count <= browseLimit {
            visible.formUnion(other.prefix(max(0, browseLimit - current.count)).map(\.index))
        }
        let all = current + older + other
        let shown = all.filter { visible.contains($0.index) || keep.contains($0.model.id) }
        let shownIds = Set(shown.map(\.index))
        return (shown.map(\.model), all.filter { !shownIds.contains($0.index) }.map(\.model))
    }

    /// The `provider::model` keys of past chats, newest first, each once (`recentModelKeys`).
    public static func recent(_ chats: [SessionSummary]) -> [String] {
        var newest: [String: Int64] = [:]
        for c in chats {
            guard let m = c.modelId, let p = c.providerId, m != autoModelId else { continue }
            newest["\(p)::\(m)"] = max(newest["\(p)::\(m)"] ?? .min, c.updatedAt)
        }
        return newest.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }.map(\.key)
    }

    // MARK: Reading a model id

    private static func regex(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: .caseInsensitive) }

    /// The match's groups (0 is the whole match), or nil.
    private static func match(_ re: NSRegularExpression, _ s: String) -> [String?]? {
        guard let m = re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) else { return nil }
        return (0..<m.numberOfRanges).map { Range(m.range(at: $0), in: s).map { String(s[$0]) } }
    }

    private static let dotted = regex(#"-(\d+)\.(\d+)"#)
    private static let snapshot = regex(#"[-@](\d{8})(?:$|[-:])"#)
    private static let geminiName = regex(#"^gemini[- ](?:(\d+(?:\.\d+)*)[- ])?(hydrogen|neon|carbon)\b"#)
    private static let previewName = regex(#"preview|experimental|\bexp\b"#)
    private static let qwenName = regex(#"(?:^|[^\w]|_)qwen[- ]?(\d+(?:\.\d+)*)(?![\d.]|b\b)(?:[-_ :](?:vl[-_ ])?(\d+(?:\.\d+)?)b\b)?"#)
    private static let nonChat = regex(#"(^|[\W_])(whisper|distil-whisper|parakeet|wav2vec|seamless|tts|piper|kokoro|bark|xtts|embed|embedding|bge|gte|e5|nomic-embed|minilm|jina-(embed|clip)|rerank|reranker|colbert|clip|siglip|sd|sdxl|sd3|stable-diffusion|flux|qwen[-_]?image|z[-_]image|hidream|pixart|ltxv|dall-e|dalle|ocr|trocr|paddle|florence|donut|layoutlm|translate|moderation|guard)([\W_]|$)"#)

    /// `model-tiers.json`, as its rank (small 2 to frontier 5); the first match wins.
    private static let tiers: [(NSRegularExpression, Int)] = [
        (regex(#"haiku|gemini[- .0-9]*-hydrogen|mini|nano|flash|lite|\bsmall\b"#), 2),
        (regex(#"\bgpt[- ]6(?:\.[0-9]+)?[- ]luna\b"#), 2),
        (regex(#"\bgpt[- ]6(?:\.[0-9]+)?[- ]terra\b"#), 3),
        (regex(#"\bgpt[- ]6(?:\.[0-9]+)?[- ]sol\b"#), 4),
        (regex(#"\bgpt[- ]6(?:\.[0-9]+)?[- ]astra\b"#), 5),
        (regex("fable"), 5),
        (regex(#"opus|gemini[- .0-9]*-carbon|gpt-5|o1-pro"#), 4),
        (regex(#"sonnet|gemini[- .0-9]*-neon|gpt-4[.o]|\bo[13]\b|mixtral"#), 3),
        (regex(#"(?:^|[^0-9.])(?:[1-9](?:\.[0-9]+)?|1[0-3](?:\.[0-9]+)?)b\b"#), 2),
        (regex(#"(?:^|[^0-9.])(?:1[4-9]|[2-5][0-9])(?:\.[0-9]+)?b\b"#), 3),
        (regex(#"(?:^|[^0-9.])(?:[6-9][0-9]|1[0-9]{2})(?:\.[0-9]+)?b\b"#), 4),
        (regex(#"(?:^|[^0-9.])(?:[2-9][0-9]{2}|[1-9][0-9]{3,})(?:\.[0-9]+)?b\b"#), 5),
    ]

    private static func rank(_ m: ModelInfo) -> Int { tiers.first { match($0.0, "\(m.id) \(m.name)") != nil }?.1 ?? 0 }

    private static func isChat(_ m: ModelInfo) -> Bool {
        !["image/", "video/", "audio/", "embedding/"].contains(where: m.id.hasPrefix) && match(nonChat, "\(m.id) \(m.name)") == nil
    }

    private static func parts(_ version: String?) -> [Int] { version?.split(separator: ".").compactMap { Int($0) } ?? [] }

    /// Above 0 when `a` is the newer version.
    private static func compare(_ a: [Int], _ b: [Int]) -> Int {
        for i in 0..<max(a.count, b.count) {
            let d = (i < a.count ? a[i] : 0) - (i < b.count ? b[i] : 0)
            if d != 0 { return d }
        }
        return 0
    }

    private static func cloudRelease(_ m: ModelInfo) -> Release? {
        let leaf = String(m.id.lowercased().split(separator: "/", omittingEmptySubsequences: false).last ?? "")
        // Dotted (OpenRouter) and dash versions (the API), and Claude Code's family aliases.
        let dashed = dotted.stringByReplacingMatches(in: leaf, range: NSRange(leaf.startIndex..., in: leaf), withTemplate: "-$1-$2")
        let id = Effort.claude(dashed)
        if let family = claude.firstIndex(of: id?.family ?? leaf) {
            let dated = match(snapshot, leaf)?[1].flatMap { Int($0) }
            return Release(family: family, version: id.map { [$0.major, $0.minor] } ?? [], variant: dated ?? 100_000_000)
        }
        guard let g = match(geminiName, leaf) ?? match(geminiName, m.name), let tier = g[2]?.lowercased(),
              let family = gemini.firstIndex(of: tier) else { return nil }
        return Release(family: claude.count + family, version: parts(g[1]), variant: match(previewName, leaf) == nil ? 1 : 0)
    }

    private static func localRelease(_ m: ModelInfo) -> Release? {
        // The file or name before its folders. Ollama puts the size in a tag, GGUF and MLX after the generation.
        let path = m.id.split(whereSeparator: { $0 == "/" || $0 == "\\" }).reversed().map(String.init)
        let matches = ([path.first ?? m.id, m.name] + path.dropFirst()).compactMap { match(qwenName, $0) }
        guard let first = matches.first else { return nil }
        let version = parts(first[1])
        let size = matches.first { $0[2] != nil && compare(version, parts($0[1])) == 0 }?[2].flatMap(Double.init) ?? 0
        return Release(family: 0, version: version, variant: 0, size: size)
    }
}
