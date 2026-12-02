import Foundation

/// What a Claude plan includes for a model, and the notice a Claude Agent chat on it shows (#2465):
/// the desktop's `packages/shared/src/claude-plan-models.ts`, with the same catalog and answers.
/// `packages/shared/fixtures/claude-plan-models.json` holds the three apps to it.
///
/// Anthropic sells most Claude models inside a plan's usage, but not Fable: on Pro it runs on usage
/// credits, on Max up to half the week. Nekko only says so; Claude Code decides what runs
/// (decision 0077). The words live in the app, which localizes them.
public enum ClaudePlanAccess: String, Equatable, Sendable {
    case included, capped, credits, seat
    case notInPlan = "not-in-plan"
}

/// One dated catalog rule. The first that matches wins, so a narrower or time-boxed rule goes first.
public struct ClaudePlanRule: Equatable, Sendable {
    public let family: String
    /// Model id prefixes it narrows to; nil, every model of the family.
    public let models: [String]?
    /// `subscriptionType` values from `claude auth status`, lowercase.
    public let plans: [String]
    public let access: ClaudePlanAccess
    public let capPercent: Int?
    /// ISO instants the rule applies from (inclusive) and until (exclusive).
    public let from: String?
    public let until: String?
    public let source: String
    /// The day (YYYY-MM-DD) the source was last checked against the rule.
    public let reviewedAt: String

    public init(family: String, models: [String]? = nil, plans: [String], access: ClaudePlanAccess, capPercent: Int? = nil,
                from: String? = nil, until: String? = nil, source: String, reviewedAt: String) {
        self.family = family
        self.models = models
        self.plans = plans
        self.access = access
        self.capPercent = capPercent
        self.from = from
        self.until = until
        self.source = source
        self.reviewedAt = reviewedAt
    }
}

/// What the picker says beside a model on a Claude plan.
public enum ClaudePlanNote: Equatable, Sendable {
    /// The rule went unchecked too long: "Check your plan".
    case unchecked(reviewedAt: String)
    /// "Included until <day>" during a launch offer (`until` in epoch ms), else "Included in your plan".
    case included(until: Int64?)
    /// "Up to N% of weekly usage".
    case capped(percent: Int)
    /// "Uses usage credits".
    case credits
    /// "Not in your plan".
    case notInPlan
    /// "Depends on your seat".
    case seat(percent: Int)

    /// The desktop's `access` (`unchecked`, `included`, `capped`, `credits`, `not-in-plan`, `seat`).
    public var access: String {
        switch self {
        case .unchecked: "unchecked"
        case .included: "included"
        case .capped: "capped"
        case .credits: "credits"
        case .notInPlan: "not-in-plan"
        case .seat: "seat"
        }
    }
}

/// The line above a Claude Agent chat's composer on a ruled model.
public enum ClaudePlanNotice: Equatable, Sendable {
    /// "You're close to your Fable limit for this week (N% used)."
    case nearLimit(family: String, percent: Int)
    /// "Your plan's Fable allowance for this week is used up. From here Fable uses your usage credits."
    case allowanceSpent(family: String)
    /// "On the Pro plan, Fable uses your usage credits for every message."
    case planOnCredits(family: String, plan: String)

    /// The desktop's `kind`: `near-limit` or `on-credits`.
    public var kind: String {
        if case .nearLimit = self { return "near-limit" }
        return "on-credits"
    }
}

/// How a model's picker row reads from a provider's live limits (the desktop's `modelRowState`).
public enum ModelRowState: Equatable, Sendable {
    case ready
    /// A spent window covers the model: "Limit reached", not pickable.
    case limitReached(ProviderLimits.Window)
    /// Claude Code refused the family for want of usage credits: "Needs usage credits", not pickable.
    case needsCredits
    /// Its own window is spent but the plan runs it on credits: "Uses usage credits", still pickable.
    case onCredits(ClaudePlanNotice)

    /// The desktop's name for the state.
    public var name: String {
        switch self {
        case .ready: "ready"
        case .limitReached: "limit-reached"
        case .needsCredits: "needs-credits"
        case .onCredits: "on-credits"
        }
    }

    public var blocked: Bool {
        switch self {
        case .limitReached, .needsCredits: true
        case .ready, .onCredits: false
        }
    }
}

public enum ClaudePlan {
    private static let planPage = "https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan"
    private static let launchOffer52 = "https://support.claude.com/en/articles/17506494-claude-fable-5-2-launch-offers"

    /// The shipped catalog, the same as the desktop's `CLAUDE_PLAN_RULES`. Instants are UTC: the
    /// Fable 5.2 Pro offer ends 16 November 2026, 23:59 Pacific.
    public static let rules: [ClaudePlanRule] = [
        ClaudePlanRule(family: "fable", plans: ["free"], access: .notInPlan, source: planPage, reviewedAt: "2026-11-10"),
        ClaudePlanRule(family: "fable", models: ["claude-fable-5-2"], plans: ["pro"], access: .included,
                       until: "2026-11-17T07:59:59Z", source: launchOffer52, reviewedAt: "2026-11-10"),
        ClaudePlanRule(family: "fable", plans: ["pro"], access: .credits, source: planPage, reviewedAt: "2026-11-10"),
        ClaudePlanRule(family: "fable", plans: ["max", "ultra"], access: .capped, capPercent: 50, source: planPage, reviewedAt: "2026-11-10"),
        ClaudePlanRule(family: "fable", plans: ["team", "enterprise"], access: .seat, capPercent: 50, source: planPage, reviewedAt: "2026-11-10"),
    ]

    /// After this many days unchecked, a rule stops making a claim.
    public static let staleDays = 60

    private static let dayMs: Int64 = 86_400_000

    /// Epoch ms of an ISO instant (`2026-11-17T07:59:59Z`) or a day (`2026-11-10`, midnight UTC).
    public static func epochMs(_ iso: String) -> Int64? {
        let f = ISO8601DateFormatter()
        if iso.count == 10 { f.formatOptions = [.withFullDate] }
        return f.date(from: iso).map { Int64(($0.timeIntervalSince1970 * 1000).rounded()) }
    }

    /// The family of a Claude model id that has plan rules (`fable`, `mythos`), or nil.
    public static func ruledFamily(_ modelId: String) -> String? {
        let id = modelId.lowercased()
        for family in ["fable", "mythos"] {
            let needle = "claude-\(family)"
            var start = id.startIndex
            while let r = id.range(of: needle, range: start..<id.endIndex) {
                let before = r.lowerBound == id.startIndex ? nil : id[id.index(before: r.lowerBound)]
                let after = r.upperBound == id.endIndex ? nil : id[r.upperBound]
                if (before == nil || before == "." || before == "/") && (after == nil || after == "-") { return family }
                start = r.upperBound
            }
        }
        return nil
    }

    /// "Fable", "Pro".
    public static func displayName(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }

    /// The rule that applies to this model on this plan at `now` (epoch ms), or nil.
    public static func rule(modelId: String, plan: String?, now: Int64, rules: [ClaudePlanRule] = rules) -> ClaudePlanRule? {
        guard let family = ruledFamily(modelId) else { return nil }
        guard let plan = plan?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !plan.isEmpty else { return nil }
        let id = modelId.lowercased()
        return rules.first { r in
            r.family == family && r.plans.contains(plan)
                && (r.models.map { ms in ms.contains { p in id == p || id.hasPrefix("\(p)-") || id.hasSuffix(".\(p)") || id.contains("/\(p)") } } ?? true)
                && (r.from.flatMap(epochMs).map { now >= $0 } ?? true)
                && (r.until.flatMap(epochMs).map { now < $0 } ?? true)
        }
    }

    /// What the picker says beside a model on a Claude plan, or nil when the plan has nothing special for it.
    public static func note(modelId: String, plan: String?, now: Int64, rules: [ClaudePlanRule] = rules) -> ClaudePlanNote? {
        guard let rule = rule(modelId: modelId, plan: plan, now: now, rules: rules) else { return nil }
        if let reviewed = epochMs(rule.reviewedAt), now - reviewed > Int64(staleDays) * dayMs {
            return .unchecked(reviewedAt: rule.reviewedAt)
        }
        let cap = rule.capPercent ?? 50
        switch rule.access {
        case .included: return .included(until: rule.until.flatMap(epochMs))
        case .capped: return .capped(percent: cap)
        case .credits: return .credits
        case .notInPlan: return .notInPlan
        case .seat: return .seat(percent: cap)
        }
    }

    /// The notice a Claude Agent chat on a ruled model shows, or nil. Claude Code's own window for the
    /// model's family wins over the catalog: near its cap, or spent with credits to spend. With neither,
    /// a plan that never includes the model (Pro) says every message uses credits.
    public static func notice(modelId: String, plan: String?, limits: ProviderLimits?, now: Int64,
                              rules: [ClaudePlanRule] = rules) -> ClaudePlanNotice? {
        guard let family = ruledFamily(modelId) else { return nil }
        let name = displayName(family)
        let window = limits?.windows.first { $0.scope == "model" && $0.modelFamily == family }
        if let w = window, w.limited || w.usedPercent >= 100 {
            return limits?.creditsAvailable == true ? .allowanceSpent(family: name) : nil
        }
        if let w = window, w.status == "warning" {
            return .nearLimit(family: name, percent: Int(w.usedPercent.rounded()))
        }
        if let rule = rule(modelId: modelId, plan: plan, now: now, rules: rules), rule.access == .credits, let plan {
            return .planOnCredits(family: name, plan: displayName(plan.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()))
        }
        return nil
    }

    /// The live-limits half of a picker row (#2465), the desktop's `modelRowState`. `plan` is a Claude
    /// plan login's plan, else nil: only a plan login's spent window can run on credits.
    public static func rowState(modelId: String, plan: String?, limits: ProviderLimits?, now: Int64) -> ModelRowState {
        guard let limits else { return .ready }
        if let spent = limits.spentWindow(modelId) {
            if let plan, !plan.isEmpty, limits.creditsAvailable,
               let n = notice(modelId: modelId, plan: plan, limits: limits, now: now), n.kind == "on-credits" {
                return .onCredits(n)
            }
            return .limitReached(spent)
        }
        return limits.needsCredits(modelId) ? .needsCredits : .ready
    }
}
