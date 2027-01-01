import Foundation

/// How much of a reply's working steps a chat shows. Smart uses the opening
/// request rather than Git, folder attachments or agent activity.
public enum WorkingSteps: String, CaseIterable, Sendable {
    case smart, show, fold

    /// An unset or unknown value is Smart.
    public static func parse(_ raw: String?) -> WorkingSteps { raw.flatMap(WorkingSteps.init(rawValue:)) ?? .smart }

    // The same local display hint as packages/shared/src/working-steps.ts.
    private static let context = [
        #"https?://\S+|(?:^|\s)@[\w:.-]+"#,
        #"\b(?:access|area|country|discount|error|exit|postal|promo|qr|status|verification|zip) codes?\b|\bcode[’']? (?:folder|icon|is attached|of conduct)\b|\b(?:folder|directory) (?:called|named) [`'"“]?code\b|\battached (?:git |code )?(?:folder|repository|repo)\b"#,
    ]
    private static let code = [
        #"```[\w+-]*[ \t]*\n[\s\S]*?\S"#,
        #"\b[\w-]+\.(?:tsx?|jsx?|py|rs|swift|kt|java|go|rb|php|cpp|cs|sh|sql)\b"#,
        #"\b(?:refactor(?:ing)?|debug(?:ging)?|programming|source code|code|codebase|repos?|repositor(?:y|ies)|pull requests?|git|github actions|commit hash|merge conflict|type errors?|stack trace|compiler|api endpoints?|unit tests?|ci/cd|build cache|login bug|regression tests?|typescript|javascript|python|swiftui|kotlin|sql)\b"#,
        #"\b(?:fix|implement|add|remove|change|update|build|patch)\b[^.!?\n]{0,100}\b(?:app|chat icon|composer buttons?|ui|endpoint|parser|software|test suite)\b"#,
    ]

    public static func isCodingRequest(_ request: String?) -> Bool {
        var text = String((request ?? "").prefix(2_000)).precomposedStringWithCompatibilityMapping.lowercased()
        for pattern in context { text = text.replacingOccurrences(of: pattern, with: " ", options: .regularExpression) }
        return code.contains { text.range(of: $0, options: .regularExpression) != nil }
    }

    public func folded(coding: Bool) -> Bool { self == .fold || (self == .smart && !coding) }
}
