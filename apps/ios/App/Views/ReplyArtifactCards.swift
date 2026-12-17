import NekkoKit
import NekkoProtocol
import SwiftUI
import UIKit
import WebKit

// The cards a finished reply shows for the files it made (#5181, as the desktop's ChatArtifacts does): one per
// file per reply, right after the paragraph or list that first names it. A page or picture gets a thumbnail, any
// other file a kind badge, a dev server on the computer a Live preview card. A file the phone's Library already
// holds offers Open in Library and uses the synced thumbnail, so nothing is read for it. Nothing is read when a
// reply draws, except a thumbnail of a card that is on screen, a few at a time, then kept as a snapshot.

/// The chat's folder on its computer: what a relative link or named file in a reply is relative to.
private struct ChatFolderKey: EnvironmentKey {
    static let defaultValue: String? = nil
}

/// What Library holds, for the cards. Defaults to the signed-in account's synced files; a fixture sets its own.
struct LibraryLookup: @unchecked Sendable {
    var entries: [LibraryEntry] = []
    var thumbnail: (LibraryEntry) -> Data? = { _ in nil }
    var fileURL: (LibraryEntry) -> URL? = { _ in nil }
}

private struct LibraryLookupKey: EnvironmentKey {
    static let defaultValue: LibraryLookup? = nil
}

extension EnvironmentValues {
    var chatFolder: String? {
        get { self[ChatFolderKey.self] }
        set { self[ChatFolderKey.self] = newValue }
    }

    var libraryLookup: LibraryLookup? {
        get { self[LibraryLookupKey.self] }
        set { self[LibraryLookupKey.self] = newValue }
    }
}

/// How a reply draws its cards, given to `MarkdownText`.
struct ReplyCards {
    let base: String?
    let draw: ([ChatPreviewLink]) -> AnyView
}

/// A reply's cards by block, worked out once per text.
@MainActor
enum ReplyCardPlan {
    private final class Box {
        let plan: [[[ChatPreviewLink]]]
        init(_ plan: [[[ChatPreviewLink]]]) { self.plan = plan }
    }

    private static let cache: NSCache<NSString, Box> = {
        let c = NSCache<NSString, Box>()
        c.countLimit = 200
        return c
    }()

    /// The cards under each block of each section. `key` stands for everything the sections come from.
    static func of(key: String, sections: [[MarkdownBlock]], base: String?) -> [[[ChatPreviewLink]]] {
        let k = key as NSString
        if let hit = cache.object(forKey: k) { return hit.plan }
        let flat = ChatLinks.cards(forBlocks: sections.flatMap { $0.map(\.namingSource) }, base: base)
        var offset = 0
        let plan = sections.map { blocks -> [[ChatPreviewLink]] in
            defer { offset += blocks.count }
            return Array(flat[offset..<(offset + blocks.count)])
        }
        cache.setObject(Box(plan), forKey: k)
        return plan
    }
}

/// Which files a reply only named are known to be on the computer. A card for a named file waits for a yes
/// (the desktop's "named is not made"); a no is asked again after a minute, since the chat may make the file later.
@MainActor
@Observable
final class ArtifactPresence {
    static let shared = ArtifactPresence()
    private var answers: [String: (present: Bool, at: Date)] = [:]
    @ObservationIgnored private var asking: Set<String> = []
    static let recheck: TimeInterval = 60

    static func key(_ sessionId: String, _ path: String) -> String { "\(sessionId)|\(path.lowercased())" }

    func isPresent(_ key: String) -> Bool { answers[key]?.present == true }

    /// True once per file per minute: the caller asks the computer.
    func begin(_ key: String, now: Date = Date()) -> Bool {
        if asking.contains(key) { return false }
        if let a = answers[key], a.present || now.timeIntervalSince(a.at) < Self.recheck { return false }
        asking.insert(key)
        return true
    }

    func finish(_ key: String, _ answer: PreviewLoader.Presence, now: Date = Date()) {
        asking.remove(key)
        switch answer {
        case .present: answers[key] = (true, now)
        case .missing: answers[key] = (false, now)
        case .unknown: break
        }
    }
}

/// The cards under one block of a reply.
struct ReplyCardList: View {
    let links: [ChatPreviewLink]
    let sessionId: String
    let loader: PreviewLoader
    let lookup: LibraryLookup
    let computerId: String?
    let computerName: String?
    let open: (ChatPreviewLink) -> Void
    let openLibrary: (LibraryEntry, URL?, Data?) -> Void
    private let presence = ArtifactPresence.shared

    private struct Slot: Identifiable {
        let link: ChatPreviewLink
        let entry: LibraryEntry?
        let shown: Bool
        var id: String { link.id }
    }

    var body: some View {
        let slots = links.map { link -> Slot in
            var entry: LibraryEntry?
            if case .artifact(let path) = link.target {
                entry = LibraryMatch.entry(for: path, in: lookup.entries, computerId: computerId, computerName: computerName)
            }
            let known = entry != nil || presence.isPresent(ArtifactPresence.key(sessionId, link.original))
            return Slot(link: link, entry: entry, shown: !link.named || known)
        }
        let visible = slots.filter(\.shown)
        ZStack(alignment: .topLeading) {
            // A named file nobody has confirmed gets no card, only a look at the computer once it is on screen.
            ForEach(slots.filter { !$0.shown }) { slot in
                PresenceProbe(link: slot.link, sessionId: sessionId, loader: loader)
            }
            VStack(alignment: .leading, spacing: 8) {
                ForEach(visible) { slot in
                    PreviewCard(link: slot.link, sessionId: sessionId, loader: loader,
                                libraryThumbnail: slot.entry.flatMap { lookup.thumbnail($0) },
                                open: { open(slot.link) },
                                openLibrary: slot.entry.map { e in { openLibrary(e, lookup.fileURL(e), lookup.thumbnail(e)) } })
                }
            }
            .padding(.top, visible.isEmpty ? 0 : 8)
        }
        .frame(maxWidth: 324, alignment: .leading)
    }
}

/// Asks the computer whether a named file is there, when the card would be on screen.
private struct PresenceProbe: View {
    let link: ChatPreviewLink
    let sessionId: String
    let loader: PreviewLoader
    @State private var visible = false

    var body: some View {
        Color.clear.frame(width: 0, height: 0)
            .accessibilityHidden(true)
            .onAppear { visible = true }
            .onDisappear { visible = false }
            .task(id: visible) {
                guard visible, case .artifact(let path) = link.target else { return }
                let key = ArtifactPresence.key(sessionId, path)
                guard ArtifactPresence.shared.begin(key) else { return }
                let answer = await loader.withThumbnailSlot { await loader.presence(artifact: sessionId, path) }
                ArtifactPresence.shared.finish(key, answer)
            }
    }
}

/// One file or page the reply names: a thumbnail for pages and pictures, a kind badge for the rest, its title
/// and file name (or host and port), and Open in Library when Library holds the file. A tap anywhere opens the
/// preview window.
struct PreviewCard: View {
    let link: ChatPreviewLink
    let sessionId: String
    let loader: PreviewLoader
    var libraryThumbnail: Data? = nil
    let open: () -> Void
    var openLibrary: (() -> Void)? = nil
    @Environment(\.palette) private var palette

    private var hasThumbnail: Bool { link.kind == .html || link.kind == .svg || link.kind == .image }
    private var live: Bool { link.kind == nil }
    private var corner: RoundedRectangle { RoundedRectangle(cornerRadius: 16, style: .continuous) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if hasThumbnail {
                PreviewThumbnail(link: link, sessionId: sessionId, loader: loader, libraryThumbnail: libraryThumbnail)
                    .frame(height: 160)
                    .frame(maxWidth: .infinity)
                    .clipped()
            }
            HStack(spacing: 10) {
                if !hasThumbnail { badge }
                VStack(alignment: .leading, spacing: 2) {
                    Text(link.title).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                        .lineLimit(2).multilineTextAlignment(.leading)
                    Group {
                        if live {
                            Text("Live preview · \(link.detail)")
                        } else {
                            Text(link.detail)
                        }
                    }
                    .font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1).truncationMode(.middle)
                }
                Spacer(minLength: 4)
                if openLibrary == nil {
                    Image(systemName: "arrow.up.right").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkFaint)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .frame(minHeight: 44)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            if let openLibrary {
                HStack(spacing: 8) {
                    action("Open in Library", id: "preview.card.library", run: openLibrary)
                    action("Open", id: "preview.card.open", arrow: true, run: open)
                }
                .padding(.horizontal, 12).padding(.bottom, 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            ZStack {
                corner.fill(palette.surface)
                // The whole card is the tap target; its own buttons sit above it.
                Button(action: open) { Rectangle().fill(Color.clear).contentShape(Rectangle()) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(accessibilityText)
                    .accessibilityHint("Opens a preview from your computer")
                    .accessibilityIdentifier("preview.card")
            }
        }
        .clipShape(corner)
        .contentShape(corner)
        // A raised object, as on the desktop and Android: the surface, a soft shadow, no border.
        .shadow(color: palette.chipContact, radius: 6, x: 0, y: 2)
        .padding(.horizontal, 2).padding(.bottom, 4)
        .accessibilityElement(children: .contain)
    }

    /// `PDF`, `CSV`, `MD`, or a screen for a dev server.
    private var badge: some View {
        Group {
            if live {
                Image(systemName: "display").font(.footnote.weight(.medium))
            } else {
                Text(chip).font(.caption2.monospaced().weight(.bold))
            }
        }
        .foregroundStyle(palette.inkSoft)
        .frame(width: 36, height: 36)
        .background(palette.surface2, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func action(_ title: LocalizedStringKey, id: String, arrow: Bool = false, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            HStack(spacing: 4) {
                Text(title)
                if arrow { Image(systemName: "arrow.up.right").font(.caption2.weight(.semibold)) }
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(palette.ink)
            .padding(.horizontal, 12)
            .frame(minHeight: 36)
            .background(palette.surface2, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }

    private var chip: String {
        guard let dot = link.detail.lastIndex(of: ".") else { return "FILE" }
        return String(link.detail[link.detail.index(after: dot)...]).uppercased()
    }

    /// Title, kind, file name: "Strip design, HTML page, strip-design.html".
    private var accessibilityText: String {
        let kind: String
        switch link.kind {
        case nil: kind = String(localized: "Live preview")
        case .html?: kind = String(localized: "HTML page")
        case .svg?: kind = String(localized: "SVG image")
        case .image?: kind = String(localized: "Image")
        case .pdf?: kind = String(localized: "PDF")
        case .markdown?: kind = String(localized: "Markdown document")
        case .text?: kind = String(localized: "Text file")
        }
        return "\(link.title), \(kind), \(link.detail)"
    }
}

/// A card's picture. A page renders in the isolated web view at a phone's width (390 pt), scaled down, without
/// touches, and is then kept as a snapshot so a long chat holds no live web views. A file Library holds uses its
/// synced thumbnail and is never read. Nothing loads until the card is on screen, and only a few at a time
/// (`PreviewLoader`).
private struct PreviewThumbnail: View {
    let link: ChatPreviewLink
    let sessionId: String
    let loader: PreviewLoader
    let libraryThumbnail: Data?
    @Environment(\.palette) private var palette
    @State private var image: UIImage?
    @State private var source: PreviewSource?
    @State private var failed = false
    @State private var visible = false

    private static let viewport: CGFloat = 390
    private var key: String { "\(sessionId)|\(link.id)" }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                palette.surface2
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                        .frame(width: geo.size.width, height: geo.size.height, alignment: .top)
                } else if let source, geo.size.width > 0 {
                    let scale = geo.size.width / Self.viewport
                    PreviewWebView(source: source, interactive: false) { state in
                        switch state {
                        case .loaded(let web): snapshot(web)
                        case .failed: failed = true; self.source = nil
                        case .loading: break
                        }
                    }
                    .frame(width: Self.viewport, height: geo.size.height / scale)
                    .scaleEffect(scale, anchor: .topLeading)
                    .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
                } else if failed {
                    Image(systemName: link.isWeb ? "globe" : "photo").font(.title2).foregroundStyle(palette.inkFaint)
                        .frame(width: geo.size.width, height: geo.size.height)
                } else if visible {
                    ProgressView().frame(width: geo.size.width, height: geo.size.height)
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear { visible = true }
        .onDisappear { visible = false }
        .task(id: visible) {
            guard visible, image == nil, source == nil, !failed else { return }
            await load()
        }
    }

    @MainActor private func load() async {
        if let data = libraryThumbnail, let synced = UIImage(data: data) {
            image = synced
            return
        }
        if let hit = ThumbnailCache.images.object(forKey: key as NSString) {
            image = hit
            return
        }
        await loader.withThumbnailSlot {
            do {
                guard case .artifact(let path) = link.target else { failed = true; return }
                let body = try await loader.artifact(sessionId, path)
                ArtifactPresence.shared.finish(ArtifactPresence.key(sessionId, path), .present)
                if link.kind == .image {
                    guard let full = UIImage(data: body.data) else { throw URLError(.cannotDecodeContentData) }
                    let thumb = await full.byPreparingThumbnail(ofSize: CGSize(width: 900, height: 900 * full.size.height / max(full.size.width, 1))) ?? full
                    keep(thumb)
                } else if !body.truncated, let url = PreviewSchemes.url(artifact: path) {
                    source = PreviewSource(sessionId: sessionId, loader: loader, url: url, origin: nil)
                } else {
                    failed = true
                }
            } catch {
                failed = true
            }
        }
    }

    /// Wait until the document has painted (loaded, then two animation frames), give its scripts a moment, and
    /// keep a picture of it. A picture that comes back near-uniformly black is not kept: the page had not
    /// painted, so it is tried again, and after three tries the card shows its placeholder instead.
    @MainActor private func snapshot(_ web: WKWebView) {
        Task { @MainActor in
            for attempt in 0..<3 {
                _ = try? await web.callAsyncJavaScript("""
                    if (document.readyState !== 'complete') { await new Promise(r => addEventListener('load', r, { once: true })); }
                    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                    return true;
                    """, arguments: [:], in: nil, contentWorld: .page)
                try? await Task.sleep(nanoseconds: attempt == 0 ? 500_000_000 : 400_000_000)
                guard source != nil else { return }
                if let picture = try? await web.takeSnapshot(configuration: nil), !ThumbnailCache.nearlyBlack(picture) {
                    keep(picture)
                    source = nil
                    return
                }
            }
            failed = true
            source = nil
        }
    }

    @MainActor private func keep(_ picture: UIImage) {
        ThumbnailCache.images.setObject(picture, forKey: key as NSString)
        image = picture
    }
}

@MainActor
enum ThumbnailCache {
    static let images: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 60
        return c
    }()
}

extension ThumbnailCache {
    /// Whether a picture is, on average, close to black (an unpainted page), judged on a 16 by 16 copy.
    static func nearlyBlack(_ image: UIImage) -> Bool {
        guard let cg = image.cgImage else { return false }
        var pixels = [UInt8](repeating: 0, count: 16 * 16 * 4)
        let drawn = pixels.withUnsafeMutableBytes { raw -> Bool in
            guard let ctx = CGContext(data: raw.baseAddress, width: 16, height: 16, bitsPerComponent: 8, bytesPerRow: 64,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 16, height: 16))
            return true
        }
        guard drawn else { return false }
        var total = 0
        for i in stride(from: 0, to: pixels.count, by: 4) { total += Int(pixels[i]) + Int(pixels[i + 1]) + Int(pixels[i + 2]) }
        return Double(total) / Double(16 * 16 * 3) / 255 < 0.04
    }
}
