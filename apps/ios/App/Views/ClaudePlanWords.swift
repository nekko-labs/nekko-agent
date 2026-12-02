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
