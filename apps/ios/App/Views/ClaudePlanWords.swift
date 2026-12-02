import Foundation
import NekkoProtocol

/// The desktop's words for what a Claude plan includes (claude-plan-models.ts, #2465), localized.
extension ClaudePlanNote {
    /// A few words for the picker row.
    var label: String {
        switch self {
        case .unchecked: String(localized: "Check your plan")
        case .included(let until?):
            String(localized: "Included until \(Date(timeIntervalSince1970: Double(until) / 1000).formatted(.dateTime.day().month(.abbreviated)))")
        case .included(nil): String(localized: "Included in your plan")
        case .capped(let percent): String(localized: "Up to \(percent)% of weekly usage")
        case .credits: String(localized: "Uses usage credits")
        case .notInPlan: String(localized: "Not in your plan")
        case .seat: String(localized: "Depends on your seat")
        }
    }
}

extension ClaudePlanNotice {
    /// The line above the composer.
    var text: String {
        switch self {
        case .nearLimit(let family, let percent): String(localized: "You're close to your \(family) limit for this week (\(percent)% used).")
        case .allowanceSpent(let family):
            String(localized: "Your plan's \(family) allowance for this week is used up. From here \(family) uses your usage credits.")
        case .planOnCredits(let family, let plan): String(localized: "On the \(plan) plan, \(family) uses your usage credits for every message.")
        }
    }
}

extension ClaudePlanNote {
    /// One sentence under the row: the desktop's tooltip. `plan` is the login's plan type (`pro`).
    func detail(plan: String) -> String {
        let name = ClaudePlan.displayName(plan.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
        switch self {
        case .unchecked(let day):
            let utc = Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: TimeZone(identifier: "UTC") ?? .current)
            let checked = ClaudePlan.epochMs(day).map { Date(timeIntervalSince1970: Double($0) / 1000).formatted(utc) } ?? day
            return String(localized: "What the \(name) plan includes for this model was last checked on \(checked).")
        case .included(let until?):
            let when = Date(timeIntervalSince1970: Double(until) / 1000).formatted(date: .abbreviated, time: .shortened)
            return String(localized: "A launch offer includes this model in the \(name) plan until \(when). After that it uses usage credits.")
        case .included(nil): return String(localized: "Part of the \(name) plan's usage.")
        case .capped(let percent):
            return String(localized: "Included in the \(name) plan for up to \(percent)% of your weekly usage, then it uses usage credits.")
        case .credits: return String(localized: "On the \(name) plan this model runs on usage credits, not on the plan's included usage.")
        case .notInPlan: return String(localized: "The \(name) plan does not include this model.")
        case .seat(let percent):
            return String(localized: "Premium seats include this model up to \(percent)% of weekly usage; standard seats run it on usage credits.")
        }
    }
}

extension ModelRowState {
    /// What a row that is not simply ready says: a few words on its right and one sentence under its
    /// name, as the desktop's "Limit reached · Your This week limit is used up, it resets in 2 days".
    func words(now: Date = .now) -> (label: String, detail: String)? {
        switch self {
        case .ready: return nil
        case .limitReached(let w):
            guard let reset = w.resetAt, reset > 0, Date(timeIntervalSince1970: Double(reset) / 1000) > now else {
                return (String(localized: "Limit reached"), String(localized: "Your \(w.label) limit is used up."))
            }
            let when = Date(timeIntervalSince1970: Double(reset) / 1000).formatted(.relative(presentation: .named))
            return (String(localized: "Limit reached"), String(localized: "Your \(w.label) limit is used up, it resets \(when)."))
        case .needsCredits: return (String(localized: "Needs usage credits"), String(localized: "Your account has no usage credits left for it."))
        case .onCredits(let notice): return (String(localized: "Uses usage credits"), notice.text)
        }
    }
}
