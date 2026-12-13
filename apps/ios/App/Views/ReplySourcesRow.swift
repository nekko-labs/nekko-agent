import NekkoProtocol
import SwiftUI

/// The pages a reply drew on (#4677), under the turn's reply: a numbered pill
/// per page (its initial, number and host), the desktop's SourcesRow. A
/// letter, not a favicon: drawing the row fetches nothing from those sites.
struct ReplySourcesRow: View {
    let sources: [ReplySource]
    static let shown = 6
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL
    @State private var all = false

    var body: some View {
        // A lone extra page shows itself rather than a "+1".
        let fold = !all && sources.count > Self.shown + 1
        let visible = fold ? Array(sources.prefix(Self.shown)) : sources
        VStack(alignment: .leading, spacing: 6) {
            Text("Sources").font(.caption.weight(.semibold)).foregroundStyle(palette.inkFaint)
            WrapLayout(spacing: 6, lineSpacing: 6) {
                ForEach(Array(visible.enumerated()), id: \.element.url) { i, s in
                    Button { if let url = URL(string: s.url) { openURL(url) } } label: { pill(s, n: i + 1) }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Source \(i + 1): \(s.title ?? s.host)")
                        .accessibilityHint(s.host)
                }
                if fold {
                    Button("+\(sources.count - Self.shown)") { all = true }
                        .font(.footnote.weight(.medium)).foregroundStyle(palette.inkSoft)
                        .padding(.horizontal, 10).frame(minHeight: 28)
                        .background(palette.surface2, in: Capsule())
                        .accessibilityLabel("Show \(sources.count - Self.shown) more sources")
                }
            }
        }
        .accessibilityIdentifier("chat.sources")
    }

    private func pill(_ s: ReplySource, n: Int) -> some View {
        HStack(spacing: 6) {
            Text(String(s.host.prefix(1)).uppercased())
                .font(.caption2.weight(.bold)).foregroundStyle(palette.accent)
                .frame(width: 18, height: 18)
                .background(palette.accent.opacity(0.16), in: Circle())
            Text("\(n)").font(.footnote.weight(.semibold)).foregroundStyle(palette.ink)
            Text(s.host).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(1)
        }
        .padding(.leading, 5).padding(.trailing, 10).frame(minHeight: 28)
        .background(palette.surface2, in: Capsule())
        .contentShape(Capsule())
    }
}
