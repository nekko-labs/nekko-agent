import ImageIO
import NekkoKit
import SwiftUI
import UIKit

// Library v2 (design: nekko-designs/phone-library-tour-and-cards-design-v2.html): files sit as cards in groups, one
// group per kind. Each group builds its first twelve cards, and Show more builds a hundred more. A card is only
// text until it is nearly on screen: the lazy grid builds a card's picture as it comes near, and the picture is read
// and decoded off the main thread, at the size the card shows it, into a capped cache (`LibraryThumbnails`).

/// The groups of cards, with the chips that jump between them. Library draws it under the system's title and
/// search; the tour draws the same view on its stage.
struct LibraryShelfView<Header: View>: View {
    let groups: [LibraryShelf.Group]
    @Binding var built: [String: Int]
    let thumbnailURL: (LibraryEntry) -> URL?
    /// The file itself, which a card with no thumbnail draws its picture from (`LibraryPictures`).
    let fileURL: (LibraryEntry) -> URL?
    var open: (LibraryEntry) -> Void
    var refresh: (() async -> Void)?
    /// Hands the scroll view's proxy to the tour, which scrolls it.
    var onProxy: ((ScrollViewProxy) -> Void)?
    @ViewBuilder var header: () -> Header
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    /// Each group's top as the page scrolls. Not state: only the lit chip changing redraws anything.
    @State private var tops = GroupTops()
    @State private var current: String?
    /// The group a chip jumped to stays lit until the page is dragged, even when it is too near the end to reach the top.
    @State private var jumped: String?
    /// Where that group settled, to notice the page moving on from it.
    @State private var settled: CGFloat?
    @State private var shut: Set<String> = []

    static var top: String { "library.top" }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    Color.clear.frame(height: 0).id(Self.top)
                    header()
                    LazyVStack(alignment: .leading, spacing: 20) {
                        ForEach(groups) { g in
                            group(g)
                                .id(g.id)
                                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("library.shelf")).minY } action: {
                                    tops.y[g.id] = $0
                                    follow()
                                }
                        }
                    }
                    .padding(.top, 8)
                    .padding(.bottom, 20)
                }
                // Only the files fade. The system draws its large title inside the scroll view too.
                .mask {
                    if groups.count > 1 {
                        GeometryReader { geo in
                            let top = max(0, -geo.frame(in: .named("library.shelf")).minY)
                            VStack(spacing: 0) {
                                Color.clear.frame(height: top)
                                LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                                    .frame(height: 20)
                                Color.black
                            }
                        }
                    } else {
                        Color.black
                    }
                }
            }
            .coordinateSpace(.named("library.shelf"))
            .safeAreaInset(edge: .top, spacing: 0) {
                if groups.count > 1 { Color.clear.frame(height: 48).allowsHitTesting(false) }
            }
            .modifier(Refreshable(refresh: refresh))
            // A scrolled card can take the tap from a button in the inset. Keep the controls above it.
            .overlay(alignment: .top) {
                if groups.count > 1 { chips(proxy) }
            }
            .onAppear { onProxy?(proxy) }
        }
    }

    // MARK: Chips

    /// One chip a group. The one whose group is at the top is lit, and a tap scrolls to its group.
    private func chips(_ proxy: ScrollViewProxy) -> some View {
        ScrollViewReader { bar in
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(groups) { g in
                        let on = g.id == (current ?? groups.first?.id)
                        Button {
                            jumped = g.id
                            settled = nil
                            current = g.id
                            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.36)) { proxy.scrollTo(g.id, anchor: .top) }
                            Task { @MainActor in
                                try? await Task.sleep(for: .milliseconds(450))
                                if jumped == g.id { settled = tops.y[g.id] }
                            }
                        } label: {
                            Text(libraryGroupName(g.id))
                                .font(.subheadline.weight(on ? .semibold : .regular))
                                .foregroundStyle(on ? palette.ink : palette.inkSoft)
                                .padding(.horizontal, 14)
                                .frame(height: 36)
                                .background(on ? palette.accent.opacity(0.22) : palette.surface2, in: Capsule())
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .id("chip.\(g.id)")
                        .accessibilityAddTraits(on ? .isSelected : [])
                        .accessibilityIdentifier("library.chip.\(g.id)")
                    }
                }
                .padding(.horizontal, 20)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: current)
            }
            .scrollIndicators(.hidden)
            .onChange(of: current) { _, id in
                guard let id else { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { bar.scrollTo("chip.\(id)", anchor: .center) }
            }
        }
        .padding(.vertical, 2)
    }

    /// The lit chip follows the group at the top as the page scrolls.
    private func follow() {
        if let j = jumped {
            // Lit until the page is scrolled on from where the jump left it.
            guard let settled, let y = tops.y[j], abs(y - settled) > 24 else { return }
            jumped = nil
            self.settled = nil
        }
        var lit = groups.first?.id
        for g in groups { if let y = tops.y[g.id], y < 120 { lit = g.id } }
        if lit != current { current = lit }
    }

    // MARK: A group

    private func group(_ g: LibraryShelf.Group) -> some View {
        let closed = shut.contains(g.id)
        let images = g.kind == .image
        return VStack(alignment: .leading, spacing: 4) {
            Button {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                    if closed { shut.remove(g.id) } else { shut.insert(g.id) }
                }
            } label: {
                HStack(spacing: 8) {
                    Text(libraryGroupName(g.id)).font(.title3.weight(.semibold)).foregroundStyle(palette.ink)
                    Text(g.total, format: .number).font(.subheadline).monospacedDigit().foregroundStyle(palette.inkFaint)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkFaint)
                        .rotationEffect(.degrees(closed ? -90 : 0))
                }
                .frame(minHeight: 44)
                .padding(.horizontal, 20)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(closed ? String(localized: "Collapsed") : String(localized: "Expanded"))
            .accessibilityIdentifier("library.group.\(g.id)")
            if !closed {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: images ? 8 : 12, alignment: .top), count: images ? 3 : 2),
                          spacing: images ? 8 : 12) {
                    ForEach(g.shown) { e in
                        LibraryCard(entry: e, url: e.id == LibraryShelf.exampleId ? nil : thumbnailURL(e),
                                    file: e.id == LibraryShelf.exampleId ? nil : fileURL(e), compact: images) { open(e) }
                            .libraryTourTarget(e.id == LibraryShelf.exampleId ? "example" : nil)
                    }
                }
                .padding(.horizontal, 20)
                .transition(.opacity)
                if let more = g.more { moreButton(g, more) }
            }
        }
    }

    /// Says how many are coming, and how many of the group are built.
    private func moreButton(_ g: LibraryShelf.Group, _ more: Int) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { built[g.id] = LibraryShelf.showMore(g) }
        } label: {
            HStack(spacing: 8) {
                Text("Show \(more) more").font(.body.weight(.semibold)).foregroundStyle(palette.accent)
                Text("\(g.built) of \(g.total)").font(.footnote).monospacedDigit().foregroundStyle(palette.inkFaint)
            }
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(palette.surface2, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(CardPress())
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .id("more.\(g.id)")
        .libraryTourTarget("more.\(g.id)")
        .accessibilityIdentifier("library.more.\(g.id)")
    }
}

/// A group's name, on its chip and over its cards.
func libraryGroupName(_ id: String) -> LocalizedStringKey {
    if id == LibraryShelf.sharedGroup { return "Shared with you" }
    return LibraryKind(rawValue: id)?.title ?? LocalizedStringKey(id)
}

@MainActor
private final class GroupTops {
    var y: [String: CGFloat] = [:]
}

/// Pull to refresh, when there is something to refresh from.
private struct Refreshable: ViewModifier {
    var refresh: (() async -> Void)?

    func body(content: Content) -> some View {
        if let refresh { content.refreshable { await refresh() } } else { content }
    }
}

/// A press shrinks a card to 0.97 over 120 ms (docs/design-system.md, Motion).
struct CardPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

// MARK: A card

/// One file: its picture, its title, and one quiet line (when it changed, and the computer it came from). Images
/// sit three to a row with their title only.
struct LibraryCard: View {
    let entry: LibraryEntry
    let url: URL?
    let file: URL?
    var compact = false
    var open: () -> Void
    @Environment(\.palette) private var palette
    @Environment(CloudSync.self) private var cloud: CloudSync?

    /// Who this file is shared with, from here.
    private var people: [SharePerson] { cloud?.shareRecords[entry.id]?.people ?? [] }

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 0) {
                ZStack(alignment: .topLeading) {
                    if entry.id == LibraryShelf.exampleId {
                        KyotoPicture().frame(height: compact ? 112 : 122).frame(maxWidth: .infinity).clipped()
                    } else {
                        LibraryCardPicture(entry: entry, url: url, file: file, height: compact ? 112 : 122)
                    }
                    if entry.id == LibraryShelf.exampleId {
                        // Fixed ink on a fixed dark plate, over a picture whose colours do not follow the theme.
                        Text("Example").font(.caption.weight(.semibold)).foregroundStyle(BrandColor.mark)
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .background(BrandColor.nekkoFace.opacity(0.85), in: Capsule())
                            .padding(8)
                    }
                }
                .overlay(alignment: .topTrailing) {
                    if !people.isEmpty { ShareFaces(people: people, ring: palette.surface).padding(8) }
                }
                Text(entry.displayTitle)
                    .font(compact ? .footnote.weight(.medium) : .subheadline.weight(.medium))
                    .foregroundStyle(palette.ink).lineLimit(1)
                    .padding(.horizontal, compact ? 8 : 12).padding(.top, compact ? 8 : 10)
                    .padding(.bottom, compact ? 10 : 2)
                if !compact {
                    Text(meta).font(.footnote).foregroundStyle(palette.inkFaint).lineLimit(1)
                        .padding(.horizontal, 12).padding(.bottom, 12)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .shadow(color: .black.opacity(0.12), radius: 1, y: 1)
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(CardPress())
        // A Button already reads as one element: the label and id go on it (#4388).
        .accessibilityLabel(LibraryCard.label(entry))
        .accessibilityValue(people.isEmpty ? Text(verbatim: "") : Text("Shared with \(people.map(\.displayName).formatted(.list(type: .and)))"))
        .accessibilityIdentifier("library.row")
    }

    private var meta: String {
        if entry.id == LibraryShelf.exampleId { return String(localized: "Example") }
        return [LibraryCard.when(entry.modified), entry.isShared ? LibraryScreen.sharedWords : entry.device]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// What VoiceOver reads: its title, kind, computer (or Shared with you) and date.
    static func label(_ e: LibraryEntry) -> String {
        if e.id == LibraryShelf.exampleId { return "\(e.displayTitle), \(String(localized: "Example"))" }
        return "\(e.displayTitle), \(e.libraryKind?.singular ?? ""), \(e.isShared ? LibraryScreen.sharedWords : e.device), \(e.modified.formatted(date: .abbreviated, time: .omitted))"
    }

    /// The time today, Yesterday, the weekday within the week, else the date.
    static func when(_ date: Date, now: Date = Date()) -> String {
        switch LibraryShelf.when(date, now: now) {
        case .time: return date.formatted(date: .omitted, time: .shortened)
        case .yesterday: return String(localized: "Yesterday")
        case .weekday: return date.formatted(.dateTime.weekday(.abbreviated))
        case .date: return date.formatted(.dateTime.month(.abbreviated).day())
        }
    }
}

/// A card's picture: a plain tile and the kind's glyph until the picture is ready, which then fades in. It is the
/// thumbnail the file's computer sent, or one made here from the file.
private struct LibraryCardPicture: View {
    let entry: LibraryEntry
    let url: URL?
    let file: URL?
    let height: CGFloat
    @Environment(\.palette) private var palette
    @Environment(\.displayScale) private var scale
    @State private var image: UIImage?
    @State private var width: CGFloat = 0

    init(entry: LibraryEntry, url: URL?, file: URL?, height: CGFloat) {
        self.entry = entry
        self.url = url
        self.file = file
        self.height = height
        // Scrolling back to a card whose picture is still cached shows it at once.
        _image = State(initialValue: LibraryThumbnails.shared.cached(Self.key(entry, height)))
    }

    static func key(_ e: LibraryEntry, _ height: CGFloat) -> String { "\(e.id)|\(e.modifiedAt)|\(Int(height))" }

    var body: some View {
        ZStack {
            palette.surface2
            if let image {
                Image(uiImage: image).resizable().scaledToFill().transition(.opacity)
            } else {
                Image(systemName: entry.libraryKind?.symbol ?? "doc").font(.title2).foregroundStyle(palette.inkFaint)
            }
        }
        .frame(height: height)
        .frame(maxWidth: .infinity)
        .clipped()
        .animation(.easeOut(duration: 0.16), value: image == nil)
        .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { width = $0 }
        // A thumbnail can arrive separately without changing the file or its modification date.
        .task(id: "\(Self.key(entry, height))|\(Int(width))|\(file != nil)|\(url != nil)") {
            guard image == nil, width > 0 else { return }
            let box = CGSize(width: width, height: height)
            let loaded = await LibraryPictures.shared.load(entry, synced: url, file: file, key: Self.key(entry, height), box: box, scale: scale)
            if !Task.isCancelled { image = loaded }
        }
        .accessibilityHidden(true)
    }
}

/// Card pictures, read from disk and decoded off the main thread at the size the card shows them (never the full
/// image), into a cache capped by bytes: pictures scrolled past are let go once it is full, and all of them when
/// the system is short of memory.
final class LibraryThumbnails: @unchecked Sendable {
    static let shared = LibraryThumbnails()
    /// About fifty two-column card pictures at 3x.
    static let costLimit = 40 * 1024 * 1024
    private let lock = NSLock()
    private var cache = BoundedCache<String, UIImage>(costLimit: LibraryThumbnails.costLimit)
    private var observer: NSObjectProtocol?

    init() {
        observer = NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil,
                                                          queue: nil) { [weak self] _ in self?.removeAll() }
    }

    func cached(_ key: String) -> UIImage? { lock.withLock { cache.value(for: key) } }

    func removeAll() { lock.withLock { cache.removeAll() } }

    /// Keep a picture made here (`LibraryPictures`).
    func remember(_ image: UIImage, key: String) {
        let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        lock.withLock { cache.insert(image, for: key, cost: cost) }
    }

    func load(_ url: URL, key: String, box: CGSize, scale: CGFloat) async -> UIImage? {
        if let hit = cached(key) { return hit }
        let decoded = await Task.detached(priority: .utility) { Self.decode(url, box: box, scale: scale) }.value
        guard let decoded else { return nil }
        let (image, cost) = decoded
        lock.withLock { cache.insert(image, for: key, cost: cost) }
        return image
    }

    /// Reads the image's size from its header, then decodes only enough pixels to fill `box`.
    static func decode(_ url: URL, box: CGSize, scale: CGFloat) -> (UIImage, Int)? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
              let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue else { return nil }
        let side = LibraryThumbSize.fillLongestSide(imageWidth: w, imageHeight: h, boxWidth: box.width, boxHeight: box.height,
                                                    scale: scale)
        guard side > 0 else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return (UIImage(cgImage: cg, scale: scale, orientation: .up), cg.bytesPerRow * cg.height)
    }
}

// MARK: The tour's targets

/// Where the tour's paw taps: each target's frame on the tour's stage. Outside the tour there is no stage and no
/// one listening, so the modifier does nothing.
@MainActor
final class LibraryTourTargets {
    var frames: [String: CGRect] = [:]
}

private struct LibraryTourTargetsKey: EnvironmentKey {
    static let defaultValue: LibraryTourTargets? = nil
}

extension EnvironmentValues {
    var libraryTourTargets: LibraryTourTargets? {
        get { self[LibraryTourTargetsKey.self] }
        set { self[LibraryTourTargetsKey.self] = newValue }
    }
}

private struct LibraryTourTarget: ViewModifier {
    let id: String?
    @Environment(\.libraryTourTargets) private var targets

    func body(content: Content) -> some View {
        if let id, let targets {
            content.onGeometryChange(for: CGRect.self) { $0.frame(in: .named(LibraryTourStage.space)) } action: { targets.frames[id] = $0 }
        } else {
            content
        }
    }
}

extension View {
    /// Reports this view's frame on the tour's stage under `id`, for Nekko's paw.
    func libraryTourTarget(_ id: String?) -> some View { modifier(LibraryTourTarget(id: id)) }
}
