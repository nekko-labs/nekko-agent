import SwiftUI

/// A chat's foot with no clip line: the transcript runs on behind the message box, and what scrolls toward the
/// box fades softly instead of stopping at a straight edge. The box itself is the glass; this only keeps text
/// from colliding with the quiet lines (usage, plan, status) around it. The mirror of `HeaderBlurFade`.
///
/// Apply it to the transcript, inside the bottom `safeAreaInset`: the view's own foot is the bar's top edge. The
/// fade starts `reach` above that edge and lands on `behind`, the share of the text still seen behind the bar.
struct BottomBarFade: ViewModifier {
    /// How far above the bar the fade begins.
    static let reach: CGFloat = 36
    /// How much of the text shows behind the bar.
    static let behind: Double = 0.18

    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        let behind = reduceTransparency ? 0 : Self.behind
        content
            .modifier(SoftBottomEdge())
            .mask {
                VStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .black.opacity(behind)], startPoint: .top, endPoint: .bottom)
                        .frame(height: Self.reach)
                }
                // Behind the bar and the screen's foot, where the transcript also draws.
                .overlay(alignment: .bottom) {
                    Color.black.opacity(behind).frame(height: 1200).offset(y: 600)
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
