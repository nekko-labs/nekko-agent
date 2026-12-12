import NekkoProtocol
import SwiftUI

/// The reply being written (#4676), as the desktop draws it (streamText.tsx):
/// its words fade in as they arrive. The text stays its usual ink; the accent
/// wave that used to drift through it was dropped (#4747), so the reply costs
/// nothing per frame while it streams. The fade stops when the turn ends and
/// under reduced motion (the iPhone's, or Settings → Accessibility → Reduce
/// motion).
struct StreamingReply: ViewModifier {
    let active: Bool
    /// The text shown, so a new word animates in.
    let text: String
    @Environment(\.reduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        if active && !reduceMotion {
            content
                .contentTransition(.interpolate)
                .animation(.easeOut(duration: 0.24), value: text)
        } else {
            content
        }
    }
}
