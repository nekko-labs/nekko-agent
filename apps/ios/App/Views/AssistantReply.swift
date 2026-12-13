import NekkoProtocol
import SwiftUI

/// A file or loopback page opens in the existing preview window, and a web
/// link uses the system. Nothing reads a preview until the user taps.
struct AssistantReply: View {
    let text: String
    let streaming: Bool
    let sessionId: String
    var voice: Voice? = nil
    @Environment(AppModel.self) private var app
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL
    @State private var previewing: ChatPreviewLink?

    var body: some View {
        MarkdownText(text: text, topics: true, askTail: voice == .reply || voice == .attention,
                     richPreviews: true, muted: voice == .working, streaming: streaming)
            .foregroundStyle(voice == .working ? palette.inkSoft : palette.ink)
            .environment(\.openURL, OpenURLAction { url in route(url) })
            .fullScreenCover(item: $previewing) { link in
                PreviewWindow(link: link, sessionId: sessionId, loader: app.previews)
                    .environment(\.palette, palette)
            }
    }

    private func route(_ url: URL) -> OpenURLAction.Result {
        switch ChatLinks.classify(url) {
        case .artifact, .loopback:
            // Keep the existing reply label where available. As before, a
            // stream in progress can open an already complete link.
            guard let link = ChatLinks.preview(for: url, in: streaming ? [] : PreviewLinks.of(text)) else { return .discarded }
            previewing = link
            return .handled
        case .web:
            openURL(url)
            return .handled
        case .unsupported:
            return .discarded
        }
    }
}

/// A reply's local destinations, worked out once per text.
@MainActor
enum PreviewLinks {
    private final class Box {
        let links: [ChatPreviewLink]
        init(_ links: [ChatPreviewLink]) { self.links = links }
    }

    private static let cache: NSCache<NSString, Box> = {
        let c = NSCache<NSString, Box>()
        c.countLimit = 200
        return c
    }()

    static func of(_ text: String) -> [ChatPreviewLink] {
        let key = text as NSString
        if let hit = cache.object(forKey: key) { return hit.links }
        let links = ChatLinks.previews(in: text)
        cache.setObject(Box(links), forKey: key)
        return links
    }
}
