import NekkoKit
import NekkoProtocol
import SwiftUI

/// A file or loopback page opens in the existing preview window, and a web
/// link uses the system. A finished reply also shows a card under the block
/// that first names each file (#5181, `ReplyArtifactCards.swift`). Nothing
/// reads a preview until the user taps, except a card's thumbnail once it is
/// on screen.
struct AssistantReply: View {
    let text: String
    let streaming: Bool
    let sessionId: String
    var voice: Voice? = nil
    /// The chat's folder on its computer: relative links and named files in the reply are read against it.
    var folder: String? = nil
    @Environment(AppModel.self) private var app
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL
    @Environment(\.libraryLookup) private var libraryOverride
    @State private var previewing: ChatPreviewLink?
    @State private var inLibrary: OpenedLibraryFile?

    /// A Library file opened from a card, in Library's own viewer.
    struct OpenedLibraryFile: Identifiable {
        let entry: LibraryEntry
        let url: URL?
        let thumbnail: Data?
        var id: String { entry.id }
    }

    var body: some View {
        let lookup = libraryOverride ?? LibraryLookup(entries: app.cloud.libraryEntries,
                                                      thumbnail: { [cloud = app.cloud] in cloud.libraryThumbnail($0) },
                                                      fileURL: { [cloud = app.cloud] in cloud.libraryURL($0) })
        let computer = app.store.active
        MarkdownText(text: text, topics: true, askTail: voice == .reply || voice == .attention,
                     richPreviews: true, muted: voice == .working, streaming: streaming,
                     cards: streaming ? nil : ReplyCards(base: folder) { links in
                         AnyView(ReplyCardList(links: links, sessionId: sessionId, loader: app.previews, lookup: lookup,
                                               computerId: computer?.id, computerName: computer?.name,
                                               open: { previewing = $0 },
                                               openLibrary: { entry, url, thumb in inLibrary = OpenedLibraryFile(entry: entry, url: url, thumbnail: thumb) }))
                     })
            .foregroundStyle(voice == .working ? palette.inkSoft : palette.ink)
            .environment(\.chatFolder, folder)
            .environment(\.openURL, OpenURLAction { url in route(url) })
            .fullScreenCover(item: $previewing) { link in
                PreviewWindow(link: link, sessionId: sessionId, loader: app.previews)
                    .environment(\.palette, palette)
            }
            .background {
                Color.clear.fullScreenCover(item: $inLibrary) { opened in
                    LibraryItemView(entry: opened.entry, url: opened.url, thumbnail: opened.thumbnail)
                        .environment(\.palette, palette)
                }
            }
    }

    private func route(_ url: URL) -> OpenURLAction.Result {
        switch ChatLinks.classify(url, base: folder) {
        case .artifact, .loopback:
            // Keep the existing reply label where available. As before, a
            // stream in progress can open an already complete link.
            guard let link = ChatLinks.preview(for: url, in: streaming ? [] : PreviewLinks.of(text, base: folder), base: folder) else { return .discarded }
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

    static func of(_ text: String, base: String? = nil) -> [ChatPreviewLink] {
        let key = "\(base ?? "")\n\(text)" as NSString
        if let hit = cache.object(forKey: key) { return hit.links }
        let links = ChatLinks.previews(in: text, base: base)
        cache.setObject(Box(links), forKey: key)
        return links
    }
}
