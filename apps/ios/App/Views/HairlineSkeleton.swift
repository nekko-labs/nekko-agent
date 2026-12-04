import SwiftUI
import NekkoProtocol

/// Loading placeholders in the desktop's hairline language
/// (spec/desktop/full-pane-dot-wave-and-pixel-view-reveal.md#loading-skeletons):
/// 1pt outlines in the shape of what is loading that type in, light up in the
/// accent as they start, settle, hold, then clear and go again. Android draws
/// the same in HairlineSkeleton.kt; the timing is shared in SkeletonTiming.

/// The clock a skeleton's pieces share: seconds since it appeared, or nil to
/// stand still (reduce motion, or the app is not in front).
private struct SkeletonClock<Content: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var start = Date()
    @State private var shown = false
    @ViewBuilder let content: (Double?) -> Content

    var body: some View {
        Group {
            if reduceMotion || phase != .active {
                content(nil)
            } else {
                TimelineView(.animation) { context in content(context.date.timeIntervalSince(start)) }
            }
        }
        // Waits a beat before fading in, so a load that lands quickly never flashes one.
        .opacity(shown ? 1 : 0)
        .onAppear { withAnimation(.easeOut(duration: 0.2).delay(reduceMotion ? 0 : 0.12)) { shown = true } }
    }
}

/// One outline. `index` is its place in reading order among its skeleton's pieces.
private struct SkeletonPiece: View {
    @Environment(\.palette) private var palette
    let index: Int
    let elapsed: Double?
    var radius: CGFloat = 6

    var body: some View {
        let f = elapsed.map { SkeletonTiming.frame(elapsed: $0, index: index) } ?? .still
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        shape.strokeBorder(palette.ink.opacity(0.14), lineWidth: 1)
            .overlay { shape.strokeBorder(palette.accent.opacity(f.light), lineWidth: 1) }
            .mask(alignment: .leading) { GeometryReader { g in Rectangle().frame(width: g.size.width * f.reveal) } }
            .opacity(f.opacity)
    }
}

/// A chat still loading its messages: a question on the right and a three-line reply, twice.
struct TranscriptSkeleton: View {
    private static let lineWidths: [CGFloat] = [0.88, 0.76, 0.52, 0.82, 0.64, 0.71]

    var body: some View {
        SkeletonClock { t in
            GeometryReader { g in
                VStack(alignment: .leading, spacing: 20) {
                    ForEach(0..<2, id: \.self) { i in
                        VStack(alignment: .leading, spacing: 8) {
                            SkeletonPiece(index: i * 4, elapsed: t, radius: 16)
                                .frame(width: g.size.width * (i == 0 ? 0.46 : 0.34), height: 32)
                                .frame(maxWidth: .infinity, alignment: .trailing)
                            ForEach(0..<3, id: \.self) { j in
                                SkeletonPiece(index: i * 4 + j + 1, elapsed: t)
                                    .frame(width: g.size.width * Self.lineWidths[i * 3 + j], height: 14)
                            }
                        }
                    }
                }
            }
        }
        .frame(height: 216)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Loading this chat"))
    }
}

/// Chat rows still loading: a glyph and a title each.
struct RowsSkeleton: View {
    private static let titleWidths: [CGFloat] = [0.62, 0.48, 0.74, 0.55, 0.68, 0.41, 0.58, 0.70]
    var rows = 6

    var body: some View {
        SkeletonClock { t in
            GeometryReader { g in
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(0..<rows, id: \.self) { i in
                        HStack(spacing: 12) {
                            SkeletonPiece(index: i, elapsed: t, radius: 5).frame(width: 18, height: 18)
                            SkeletonPiece(index: i + 1, elapsed: t).frame(width: (g.size.width - 30) * Self.titleWidths[i % Self.titleWidths.count], height: 14)
                        }
                        .frame(height: 52)
                    }
                }
            }
        }
        .frame(height: CGFloat(rows) * 52)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Loading chats…"))
    }
}
