import SwiftUI

/// A chat's foot with no clip line: the transcript runs on behind the message box, and what scrolls toward the
/// box fades out softly instead of stopping at a straight edge. The box itself is the glass; the fade keeps text
/// from colliding with the quiet lines (usage, plan, status) above it. The mirror of `HeaderBlurFade`.
///
/// Apply it to the transcript, inside the bottom `safeAreaInset`: the view's own foot is the bar's top edge, and
/// the fade ends there.
struct BottomBarFade: ViewModifier {
    /// How far above the bar the fade begins.
    static let reach: CGFloat = 56

    func body(content: Content) -> some View {
        content
            .modifier(SoftBottomEdge())
            .mask {
                VStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                        .frame(height: Self.reach)
                }
            }
    }
}

/// The system draws a hard edge under a bar like the chat's; this asks for the soft one.
private struct SoftBottomEdge: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) { content.scrollEdgeEffectStyle(.soft, for: .bottom) } else { content }
    }
}
