import NekkoProtocol
import SwiftUI
import UIKit

/// A compaction cuts the chat in two like paper, as on the desktop (`.paper-cut` in
/// styles.css, nekko-designs/compaction-paper-cut-design-v2.html). The chat itself is the
/// paper, so this draws only the gap: the table seen through it, cut to a sawtooth top and
/// bottom, with each half's shadow falling on it. It works over any backdrop.
struct PaperCut: View {
    /// The desktop's `--tooth` and `--depth`.
    static let tooth: CGFloat = 64, depth: CGFloat = 22
    @Environment(\.palette) private var palette

    var body: some View {
        let colors = Colors(palette)
        Canvas { ctx, size in
            let gap = Self.gap(size)
            let upper = Self.upper(size), lower = Self.lower(size)
            ctx.drawLayer { layer in
                layer.fill(gap, with: .color(colors.table))
                // Each half casts its shadow onto the gap (the desktop's drop-shadows: colour, blur, y).
                for (sheet, shadow) in [(upper, (colors.rim, 0.0, 1.0)), (upper, (colors.shade, 1.0, 2.0)), (upper, (colors.shade, 6.0, 12.0)),
                                        (lower, (colors.rim, 0.0, -1.0)), (lower, (colors.shade, 2.0, -2.0))] {
                    layer.drawLayer { s in
                        s.addFilter(.shadow(color: shadow.0, radius: shadow.1, x: 0, y: shadow.2, options: .shadowOnly))
                        s.fill(sheet, with: .color(.black))
                    }
                }
                // Keep only what falls in the gap: erase both halves (a blend only touches what a fill covers).
                layer.blendMode = .destinationOut
                layer.fill(upper, with: .color(.black))
                layer.fill(lower, with: .color(.black))
            }
        }
        .accessibilityHidden(true)
    }

    /// The table, light or dark, as the desktop's `--cut-table`, `--cut-rim` and `--cut-shade`.
    struct Colors {
        let table, rim, shade: Color
        init(_ p: Palette) {
            var (r, g, b, a) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
            UIColor(p.paper).getRed(&r, green: &g, blue: &b, alpha: &a)
            if 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5 {
                // Dark: near-black in the paper's own hue, and a faint rim so the edge shows on near-black themes.
                let ink = Color(.sRGB, red: r * 0.4, green: g * 0.4, blue: b * 0.4)
                (table, rim, shade) = (ink.opacity(0.78), p.ink.opacity(0.16), ink.opacity(0.85))
            } else {
                (table, rim, shade) = (p.ink.opacity(0.10), .clear, p.ink.opacity(0.24))
            }
        }
    }

    /// The teeth line up on the middle of the width, as the desktop's masks do (50%).
    private static func xs(_ size: CGSize) -> [CGFloat] {
        let mid = size.width / 2
        let start = mid - ceil(mid / tooth + 1) * tooth
        return Array(stride(from: start, through: size.width + tooth, by: tooth))
    }

    /// The upper half's bottom edge: points up at the middle, a tooth down half a tooth on.
    private static func topEdge(_ path: inout Path, _ size: CGSize) {
        for x in xs(size) {
            path.addLine(to: CGPoint(x: x, y: 0))
            path.addLine(to: CGPoint(x: x + tooth / 2, y: depth))
        }
    }

    /// The lower half's top edge, the same cut moved down: a tooth up at the middle.
    private static func bottomEdge(_ size: CGSize) -> [CGPoint] {
        xs(size).flatMap { x in [CGPoint(x: x, y: size.height - depth), CGPoint(x: x + tooth / 2, y: size.height)] }
    }

    static func gap(_ size: CGSize) -> Path {
        var p = Path()
        let first = xs(size).first ?? 0
        p.move(to: CGPoint(x: first, y: 0))
        topEdge(&p, size)
        for point in bottomEdge(size).reversed() { p.addLine(to: point) }
        p.closeSubpath()
        return p
    }

    static func upper(_ size: CGSize) -> Path {
        var p = Path()
        let first = xs(size).first ?? 0
        p.move(to: CGPoint(x: first, y: -200))
        topEdge(&p, size)
        p.addLine(to: CGPoint(x: size.width + tooth * 2, y: -200))
        p.closeSubpath()
        return p
    }

    static func lower(_ size: CGSize) -> Path {
        var p = Path()
        let points = bottomEdge(size)
        p.move(to: CGPoint(x: points.first?.x ?? 0, y: size.height + 200))
        for point in points { p.addLine(to: point) }
        p.addLine(to: CGPoint(x: points.last?.x ?? size.width, y: size.height + 200))
        p.closeSubpath()
        return p
    }
}

/// A saved compaction in the transcript: the notice sits in the gap of a paper cut, as on the desktop.
struct CompactionSection: View {
    let summary: String
    let at: Int64?
    let result: JSONValue
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var open = false
    /// A compaction that just finished pulls apart once (the desktop's `data-fresh`); scrolling back to one does not.
    @State private var parted = true

    /// How long after finishing a compaction still plays its cut (the desktop's `FRESH_MS`).
    private static let freshMs: Double = 5000

    private var date: Date? { at.map { Date(timeIntervalSince1970: Double($0) / 1000) } }

    private var context: String? {
        let before = result.long("tokensBefore").flatMap { $0 > 0 ? $0.formatted() : nil }
        let after = result.long("tokensAfter").flatMap { $0 > 0 ? $0.formatted() : nil }
        switch (before, after) {
        case let (b?, a?): return String(localized: "Context: \(b) → \(a) tokens")
        case let (b?, nil): return String(localized: "Previous context: \(b) tokens")
        case let (nil, a?): return String(localized: "New context: \(a) tokens")
        default: return nil
        }
    }

    private var hasSummary: Bool { !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if hasSummary {
                Button { open.toggle() } label: { heading }
                    .buttonStyle(.plain)
            } else {
                heading
            }
            if open && hasSummary {
                MarkdownText(text: summary).font(.footnote).foregroundStyle(palette.inkSoft).padding(.top, 8)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .opacity(parted ? 1 : 0)
        .padding(.vertical, PaperCut.depth + 14)
        .background {
            // Reaches across the transcript's 16pt gutters to the pane's edges.
            PaperCut().padding(.horizontal, -24).scaleEffect(x: 1, y: parted ? 1 : 0.35)
        }
        .padding(.vertical, 4)
        .onAppear {
            guard !reduceMotion, let date, abs(date.timeIntervalSinceNow * 1000) < Self.freshMs else { return }
            parted = false
            withAnimation(.timingCurve(0.22, 1, 0.36, 1, duration: 0.26)) { parted = true }
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 8) { title; Spacer(minLength: 0); time }
                VStack(alignment: .leading, spacing: 4) { title; time }
            }
            if let count = result.long("summarized"), count > 0 {
                Text("Messages summarized: \(count)").font(.caption).foregroundStyle(palette.inkSoft)
            }
            if let context {
                Group {
                    if result.flag("estimated") { Text("Estimated: \(context)") } else { Text(context) }
                }.font(.caption).foregroundStyle(palette.ink).monospacedDigit()
            }
            if hasSummary {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                    Text(open ? "Hide summary" : "Show summary")
                }
                .font(.caption.weight(.medium)).foregroundStyle(palette.accent)
                .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var title: some View {
        Text("Conversation compacted").font(.subheadline.weight(.medium)).foregroundStyle(palette.ink)
    }

    @ViewBuilder private var time: some View {
        if let date {
            Text(date.formatted(date: .abbreviated, time: .shortened)).font(.caption).foregroundStyle(palette.inkSoft)
        }
    }
}
