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

/// Agents' foot: the rows dissolve before they reach the floating slim bar, so nothing reads behind or under it.
/// An eased curve has no visible start or end, and a few wide, faint pools make it a little uneven from side to
/// side, so the eye finds no line across. The rows fade themselves; the ground behind them keeps its colour.
/// It holds still: a drifting mask would redraw the whole list on every frame.
///
/// Apply it inside the bar's bottom `safeAreaInset`, before the background.
struct FloatingBarFade: ViewModifier {
    /// How far above the bar the fade begins; the list leaves the same room under its last row.
    static let reach: CGFloat = 96
    /// The bar belongs here (iPhone, not searching). Without it the list is left alone.
    let bar: Bool
    /// The composer has grown out of the bar.
    let open: Bool
    /// The bar and the home indicator's room, kept from when the bar last showed: as the composer grows out of it
    /// the bar leaves, and the rows must not come back while Agents fades.
    @State private var foot: CGFloat = 0
    /// Smootherstep from solid to clear: flat at both ends.
    private static let curve = Gradient(stops: (0...12).map { i in
        let t = Double(i) / 12
        return .init(color: .black.opacity(1 - t * t * t * (t * (6 * t - 15) + 10)), location: t)
    })
    /// Where each pool sits across the width and above the bar, its size, and how much it takes away.
    private static let pools: [(x: CGFloat, up: CGFloat, w: CGFloat, h: CGFloat, take: Double)] = [
        (0.16, 52, 0.75, 84, 0.30), (0.58, 38, 0.60, 70, 0.22), (0.92, 60, 0.70, 92, 0.34),
    ]

    func body(content: Content) -> some View {
        content
            .modifier(SoftBottomEdge(active: bar))
            .background {
                GeometryReader { g in
                    Color.clear.onChange(of: bar && !open ? g.safeAreaInsets.bottom : nil, initial: true) { _, room in
                        if let room { foot = room }
                    }
                }
            }
            .mask {
                GeometryReader { g in
                    let top = g.safeAreaInsets.top
                    fade
                        // Out to the screen's top and foot, where the list also draws.
                        .frame(width: g.size.width, height: top + g.size.height + g.safeAreaInsets.bottom)
                        .offset(y: -top)
                }
            }
    }

    @ViewBuilder private var fade: some View {
        if bar, foot > 0 {
            Canvas { c, size in
                let edge = size.height - foot
                c.fill(Path(CGRect(x: 0, y: 0, width: size.width, height: edge)),
                       with: .linearGradient(Self.curve, startPoint: CGPoint(x: 0, y: edge - Self.reach), endPoint: CGPoint(x: 0, y: edge)))
                c.blendMode = .destinationOut
                for p in Self.pools {
                    var pool = c
                    pool.translateBy(x: size.width * p.x, y: edge - p.up)
                    pool.scaleBy(x: size.width * p.w / 2, y: p.h / 2)
                    let eased = Gradient(colors: [1, 0.85, 0.5, 0.15, 0].map { .black.opacity(p.take * $0) })
                    pool.fill(Path(ellipseIn: CGRect(x: -1, y: -1, width: 2, height: 2)),
                              with: .radialGradient(eased, center: .zero, startRadius: 0, endRadius: 1))
                }
            }
        } else {
            Color.black
        }
    }
}

/// The system draws a hard edge under a bar like the chat's; this asks for the soft one.
private struct SoftBottomEdge: ViewModifier {
    var active = true

    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) { content.scrollEdgeEffectStyle(active ? .soft : nil, for: .bottom) } else { content }
    }
}
