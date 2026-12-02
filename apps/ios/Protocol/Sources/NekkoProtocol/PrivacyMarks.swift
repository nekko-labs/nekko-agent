import Foundation

/// Privacy Shield in the composer (decision 0137, #2600): the values in the draft
/// the shield will replace, each with the placeholder the model reads instead.
/// The computer's preview (`privacy:preview`, the draft's findings only) decides
/// what is private; the phone only finds those exact values in its draft, as
/// the desktop's `privacyMarks.ts` does.
public enum PrivacyChannels {
    public static let preview = "privacy:preview"
    /// The longest draft the computer takes, in UTF-16 units (`PHONE_PRIVACY_PREVIEW.draftChars`).
    public static let draftChars = 20_000
}

/// One value the shield will replace in the draft.
public struct PrivacyMark: Sendable, Equatable, Hashable {
    public let value: String
    /// What the model reads instead, e.g. `[PII_EMAIL_1]`.
    public let token: String
    public let kind: String

    public init(value: String, token: String, kind: String) {
        self.value = value
        self.token = token
        self.kind = kind
    }
}

/// What `privacy:preview` answers a phone.
public struct PrivacyPreview: Sendable, Equatable {
    public let enabled: Bool
    /// `cloud` gets the shield, `local` never needs it, `external` (Claude Agent) is out of its reach.
    public let reach: String
    public let findings: [PrivacyMark]

    /// The shield will replace values before this chat's model reads them.
    public var shields: Bool { enabled && reach == "cloud" }

    /// The marks to show in the draft: none unless the shield is on for a cloud model.
    public var marks: [PrivacyMark] { shields ? findings : [] }

    public static func from(_ v: JSONValue?) -> PrivacyPreview? {
        guard let v, v.object != nil else { return nil }
        let findings: [PrivacyMark] = (v["findings"]?.array ?? []).compactMap { f in
            guard let value = f.str("value"), !value.isEmpty, let token = f.str("token") else { return nil }
            return PrivacyMark(value: value, token: token, kind: f.str("kind") ?? "")
        }
        return PrivacyPreview(enabled: v["enabled"]?.bool == true, reach: v.str("reach") ?? "cloud", findings: findings)
    }

    /// Where each mark's value sits in `text`, in UTF-16 ranges (the text view's own), without
    /// overlaps: a longer value wins over one inside it (an email over the username in it),
    /// then the earlier one.
    public static func ranges(in text: String, marks: [PrivacyMark]) -> [(range: NSRange, mark: PrivacyMark)] {
        guard !text.isEmpty, !marks.isEmpty else { return [] }
        let ns = text as NSString
        var found: [(range: NSRange, mark: PrivacyMark)] = []
        for m in marks {
            var from = 0
            while from < ns.length {
                let r = ns.range(of: m.value, options: .literal, range: NSRange(location: from, length: ns.length - from))
                guard r.location != NSNotFound else { break }
                found.append((r, m))
                from = NSMaxRange(r)
            }
        }
        found.sort { $0.range.length != $1.range.length ? $0.range.length > $1.range.length : $0.range.location < $1.range.location }
        var kept: [(range: NSRange, mark: PrivacyMark)] = []
        for f in found where !kept.contains(where: { NSIntersectionRange($0.range, f.range).length > 0 }) {
            kept.append(f)
        }
        return kept.sorted { $0.range.location < $1.range.location }
    }
}
