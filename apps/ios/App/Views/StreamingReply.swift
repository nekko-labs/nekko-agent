import NekkoProtocol
import SwiftUI

/// The reply being written (#4676), as the desktop draws it (streamText.tsx):
/// its words fade in as they arrive and a wide band in the accent colour drifts
/// left to right through the ink text, about one pass every 4.5 s. The band is
/// one overlay moved each frame; its blend mode (multiply on dark, screen on
/// light) tints the text it passes and leaves the background all but unchanged.
/// Both stop when the turn ends and under reduced motion (the iPhone's, or
/// Settings → Accessibility → Reduce motion).
struct StreamingReply: ViewModifier {
    let active: Bool
    /// The text shown, so a new word animates in.
    let text: String
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme

    func body(content: Content) -> some View {
        if active && !reduceMotion {
            content
                .contentTransition(.interpolate)
                .animation(.easeOut(duration: 0.24), value: text)
                .overlay {
                    StreamWaveBand(color: palette.accent)
                        .blendMode(scheme == .dark ? .multiply : .screen)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
        } else {
            content
        }
    }
}

/// The drifting band: a soft accent gradient 190 pt wide, eased across the text's width.
struct StreamWaveBand: View {
    let color: Color
    static let period = 4.5
    static let width: CGFloat = 190

    /// Where the band's leading edge sits at `time` across a box `width` wide: off the left edge to off the right, eased in and out.
    static func offset(at time: TimeInterval, width: CGFloat) -> CGFloat {
        let t = time.truncatingRemainder(dividingBy: period) / period
        let eased = t < 0.5 ? 2 * t * t : 1 - pow(-2 * t + 2, 2) / 2
        return -Self.width + CGFloat(eased) * (width + Self.width)
    }

    var body: some View {
        GeometryReader { geo in
            TimelineView(.animation) { timeline in
                LinearGradient(colors: [color.opacity(0), color, color.opacity(0)], startPoint: .leading, endPoint: .trailing)
                    .frame(width: Self.width, height: geo.size.height)
                    .offset(x: Self.offset(at: timeline.date.timeIntervalSinceReferenceDate, width: geo.size.width))
            }
        }
        .clipped()
    }
}
