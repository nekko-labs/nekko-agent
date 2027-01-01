import SwiftUI

/// Reduced motion, one answer for the whole app: the iPhone's Reduce Motion, or
/// Settings → Accessibility → Reduce motion set to Always. `Themed` sets it at
/// the root; views read `@Environment(\.reduceMotion)` instead of
/// `accessibilityReduceMotion`, so the in-app choice reaches every animation.
enum ReduceMotion {
    static func resolve(_ choice: ReduceMotionChoice, system: Bool) -> Bool {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestReduceMotion") { return true }
        #endif
        return choice == .always || system
    }
}

private struct ReduceMotionKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// True when motion should be reduced (the iPhone asks, or the app's setting is Always).
    var reduceMotion: Bool {
        get { self[ReduceMotionKey.self] }
        set { self[ReduceMotionKey.self] = newValue }
    }
}
