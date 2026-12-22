import Foundation

/// How hard a model works per turn (`EffortLevel`, packages/shared/src/settings.ts),
/// and which levels a model takes (`modelEffortLevels`, model-capabilities.ts).
public enum Effort: String, CaseIterable, Sendable {
    case low, medium, normal, high, xhigh, max

    /// Provider order, restricted to the phone's wire values. Never guess a ladder.
    public static func levels(for modelId: String, effort: ModelEffort? = nil) -> [Effort] {
        effort?.levels ?? []
    }

    /// Compatibility fallback for old saved settings, not a published recommendation.
    public static func recommended(for modelId: String) -> Effort {
        guard usesNativeEffort(modelId), let c = claude(modelId) else { return .normal }
        // Anthropic's effort guide (checked 2026-12-22); mirrors `model_default_effort` in claude.rs.
        let mediumFrom: Int
        switch c.family {
        case "opus", "haiku": mediumFrom = 5
        case "sonnet": mediumFrom = 6
        default: return .high
        }
        return c.major > 5 || (c.major == 5 && c.minor >= mediumFrom) ? .medium : .high
    }

    /// Match shared `effectiveEffort`: map a saved rung to one this model supports.
    public static func effective(_ setting: Effort?, for modelId: String, effort: ModelEffort? = nil) -> Effort {
        let level = setting ?? .normal
        if let effort { return effort.levels.contains(level) ? level : effort.default ?? .normal }
        if usesNativeEffort(modelId) { return level == .normal ? recommended(for: modelId) : level }
        if isOpenAIReasoning(modelId) { return level }
        if level == .xhigh || level == .max { return .high }
        if level == .medium { return .normal }
        return level
    }

    /// Anthropic's `output_config.effort`: Claude from the 4.7 generation on, Fable and Mythos always.
    static func usesNativeEffort(_ modelId: String) -> Bool {
        guard let c = claude(modelId) else { return false }
        if c.family == "fable" || c.family == "mythos" { return true }
        return c.major > 4 || (c.major == 4 && c.minor >= 7)
    }

    static func isOpenAIReasoning(_ modelId: String) -> Bool {
        modelId.range(of: #"(?:^|[-_/ .])(?:o[134](?:-|$)|gpt-?(?:[5-9]|\d{2,})(?:[.\-]|$)|gpt-oss|codex)"#,
                      options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// `parseClaudeModel`: a gateway's `vendor/` and Bedrock's `anthropic.` prefixes stripped.
    static func claude(_ modelId: String) -> (family: String, major: Int, minor: Int)? {
        var id = modelId.lowercased().trimmingCharacters(in: .whitespaces)
        if let slash = id.lastIndex(of: "/") { id = String(id[id.index(after: slash)...]) }
        if let at = id.range(of: "anthropic."), id[at.upperBound...].hasPrefix("claude-") { id = String(id[at.upperBound...]) }
        let re = try! NSRegularExpression(pattern: #"^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2})(?!\d))?"#)
        guard let m = re.firstMatch(in: id, range: NSRange(id.startIndex..., in: id)) else { return nil }
        func group(_ i: Int) -> String? { Range(m.range(at: i), in: id).map { String(id[$0]) } }
        guard let family = group(1), let major = group(2).flatMap(Int.init) else { return nil }
        return (family, major, group(3).flatMap(Int.init) ?? 0)
    }
}

/// Catalog metadata; nil is distinct from a published empty ladder.
public struct ModelEffort: Equatable, Sendable {
    public let levels: [Effort]
    public let `default`: Effort?

    public init(levels: [Effort], default defaultLevel: Effort? = nil) {
        var seen = Set<Effort>()
        let offered = levels.filter { $0 != .normal && seen.insert($0).inserted }
        self.levels = offered
        self.default = defaultLevel.flatMap { offered.contains($0) ? $0 : nil }
    }

    public static func from(_ value: JSONValue?) -> ModelEffort? {
        guard let levels = value?["levels"]?.array else { return nil }
        return ModelEffort(levels: levels.compactMap { $0.str("effort").flatMap(Effort.init(rawValue:)) },
                           default: value?.str("default").flatMap(Effort.init(rawValue:)))
    }
}
