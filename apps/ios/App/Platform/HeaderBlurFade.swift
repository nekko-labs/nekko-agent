import SwiftUI

/// A chat's header with no bar and no line (phone-chat-header-fade-design.html, B): what scrolls up under the
/// title blurs more the higher it goes, and the effect is gone `reach` below the header. It replaces the navigation bar's own background, which ends in a straight edge.
///
/// The blur is the system's soft scroll edge; before iOS 26, which has none, two of its materials. Nothing here
/// animates. (A UIKit blur held part way by a paused animation looks the same, but counts as an animation that
/// never ends, so every UI test on a chat waits a minute a step.)
struct HeaderBlurFade: ViewModifier {
    /// How far under the header the fade ends.
    static let reach: CGFloat = 34
    /// The room a transcript leaves above its first message (with its own 12 pt), so scrolled
    /// all the way up that message sits below the fade.
    static let topRoom: CGFloat = 24

    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        content
            .modifier(SoftTopEdge())
            .mask { textFade }
            .overlay {
                GeometryReader { g in
                    let header = g.safeAreaInsets.top
                    veil(header: header)
                        .frame(width: g.size.width, height: header + Self.reach)
                        .offset(y: -header)
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
            .toolbarBackground(.hidden, for: .navigationBar)
    }

    /// What scrolls under the title fades itself, so the chat's glow behind it keeps its colour: a tint of the
    /// ground over both reads as a dark box behind the title.
    private var textFade: some View {
        GeometryReader { g in
            let header = g.safeAreaInsets.top, total = header + Self.reach
            VStack(spacing: 0) {
                if Self.fadesText, !reduceTransparency {
                    LinearGradient(stops: [.init(color: .black.opacity(0.35), location: max(0, (header - 41) / total)),
                                           .init(color: .black.opacity(0.65), location: min(1, (header + 1) / total)),
                                           .init(color: .black, location: 1)], startPoint: .top, endPoint: .bottom)
                        .frame(height: total)
                }
                Color.black
            }
            // Out to the screen's top and foot, where the transcript also draws.
            .frame(width: g.size.width, height: header + g.size.height + g.safeAreaInsets.bottom)
            .offset(y: -header)
        }
    }

    /// Before iOS 26 the materials and their tint do this instead.
    private static var fadesText: Bool { if #available(iOS 26.0, *) { true } else { false } }

    private func veil(header: CGFloat) -> some View {
        let total = header + Self.reach
        // Stops measured from the header's lower edge, as the design draws them.
        func at(_ y: CGFloat) -> CGFloat { min(1, max(0, (header + y) / total)) }
        func tint(_ title: Double, _ edge: Double) -> LinearGradient {
            LinearGradient(stops: [.init(color: palette.paper.opacity(title), location: at(-41)),
                                   .init(color: palette.paper.opacity(edge), location: at(1)),
                                   .init(color: palette.paper.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom)
        }
        return ZStack {
            if reduceTransparency {
                tint(1, 1)
            } else if #available(iOS 26.0, *) {
                EmptyView() // `textFade` and the system's soft edge.
            } else {
                // The lower blur is thin and reaches the end; the second adds to it behind the title.
                blur(solid: at(-6), clear: 1)
                blur(solid: at(-36), clear: at(8))
                tint(0.7, 0.35)
            }
        }
    }

    private func blur(solid: CGFloat, clear: CGFloat) -> some View {
        Rectangle().fill(.ultraThinMaterial)
            .mask {
                LinearGradient(stops: [.init(color: .black, location: solid), .init(color: .clear, location: clear)],
                               startPoint: .top, endPoint: .bottom)
            }
    }
}

/// The system picks a hard edge with a line under a bar like the chat's; this asks for the soft one.
private struct SoftTopEdge: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) { content.scrollEdgeEffectStyle(.soft, for: .top) } else { content }
    }
}
