import SwiftUI
import ImageIO
import NekkoProtocol

struct ChatPicture: Hashable {
    let url: URL
    let caption: String

    static func eligible(_ url: URL) -> Bool {
        url.scheme == "https" && url.host?.isEmpty == false && url.user == nil && url.password == nil && url.port == nil
    }

    static func trusted(_ url: URL) -> Bool {
        eligible(url) && url.host == "github.com" && url.query == nil && url.fragment == nil &&
        url.path(percentEncoded: true).wholeMatch(of: #//nekko-labs/nekko-agent/releases/download/pr-media(-[0-9]+)?/pr-[0-9]+-[a-zA-Z0-9._-]+[.](png|jpe?g|webp|gif)/#) != nil
    }
}

private final class ImageRedirect: NSObject, URLSessionTaskDelegate {
    let origin: URL
    init(_ origin: URL) { self.origin = origin }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        guard let next = request.url, ChatPicture.eligible(next),
              next.host == origin.host || (ChatPicture.trusted(origin) && next.host == "release-assets.githubusercontent.com")
        else { completionHandler(nil); return }
        completionHandler(request)
    }
}

extension ChatPicture {
    #if DEBUG
    @MainActor private static var galleryFixtureLoads = Set<URL>()
    #endif

    func load() async throws -> CGImage {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestMarkdownLab"),
           ProcessInfo.processInfo.arguments.contains("-labGallery") {
            guard Self.trusted(url) else { throw URLError(.notConnectedToInternet) }
            return try await MainActor.run {
                // A repeat load in the cache test simulates an offline revisit.
                if ProcessInfo.processInfo.arguments.contains("-labGalleryCache"),
                   !Self.galleryFixtureLoads.insert(url).inserted {
                    throw URLError(.notConnectedToInternet)
                }
                let bounds = CGRect(x: 0, y: 0, width: 320, height: 200)
                let sample = UIGraphicsImageRenderer(bounds: bounds).image { ctx in
                    UIColor.systemIndigo.setFill()
                    ctx.fill(bounds)
                    UIImage(systemName: "photo")?.withTintColor(.white, renderingMode: .alwaysOriginal).draw(in: bounds.insetBy(dx: 90, dy: 44))
                }
                guard let image = sample.cgImage
                else { throw URLError(.cannotDecodeContentData) }
                return image
            }
        }
        #endif
        guard Self.eligible(url) else { throw URLError(.badURL) }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 25
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(from: url, delegate: ImageRedirect(url))
        let limit = 12 * 1024 * 1024
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.expectedContentLength <= Int64(limit)
        else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < limit else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(source) as String?,
              ["public.png", "public.jpeg", "org.webmproject.webp", "com.compuserve.gif"].contains(type),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, (1...8192).contains(w),
              let h = props[kCGImagePropertyPixelHeight] as? Int, (1...8192).contains(h),
              w * h <= 32_000_000,
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 2048,
                kCGImageSourceShouldCacheImmediately: true
              ] as CFDictionary) else { throw URLError(.cannotDecodeContentData) }
        return image
    }
}

struct ChatImageGallery: View {
    private struct PageID: Hashable {
        let url: URL
        let occurrence: Int
    }

    private struct Page: Identifiable {
        let id: PageID
        let picture: ChatPicture
    }

    private struct LoadID: Equatable, Sendable {
        let url: URL
        let attempt: Int
    }

    private let pages: [Page]
    @State private var selectedID: PageID?
    @State private var expanded = false
    @State private var allowed = Set<URL>()
    // Most recently viewed first. Each decoded thumbnail is already capped at 2048 px.
    @State private var images: [(url: URL, image: CGImage)] = []
    private static let imageLimit = 3
    @State private var failed: URL?
    @State private var attempt = 0

    init(pictures: [ChatPicture]) {
        var occurrences: [URL: Int] = [:]
        pages = pictures.map { picture in
            let occurrence = occurrences[picture.url, default: 0]
            occurrences[picture.url] = occurrence + 1
            return Page(id: PageID(url: picture.url, occurrence: occurrence), picture: picture)
        }
    }

    private var index: Int { pages.firstIndex { $0.id == selectedID } ?? 0 }

    var body: some View {
        let item = pages[index].picture
        let loadID = allowed.contains(item.url) ? LoadID(url: item.url, attempt: attempt) : nil
        pager(full: false)
            .fullScreenCover(isPresented: $expanded) {
                VStack {
                    Button("Done") { expanded = false }.padding().frame(maxWidth: .infinity, alignment: .trailing)
                    pager(full: true)
                }.preferredColorScheme(.dark)
            }
            .task(id: loadID) {
                guard loadID != nil else { return }
                failed = nil
                if let hit = images.firstIndex(where: { $0.url == item.url }) {
                    if hit > 0 {
                        let entry = images.remove(at: hit)
                        images.insert(entry, at: 0)
                    }
                    return
                }
                do {
                    let result = try await item.load()
                    try Task.checkCancellation()
                    if images.count == Self.imageLimit { images.removeLast() }
                    images.insert((item.url, result), at: 0)
                } catch {
                    if !Task.isCancelled { failed = item.url }
                }
            }
    }

    private func pager(full: Bool) -> some View {
        let index = self.index
        let selection = Binding(
            get: { pages[self.index].id },
            set: { selectedID = $0 }
        )
        return VStack(spacing: 6) {
            TabView(selection: selection) {
                ForEach(pages) { item in
                    page(item.picture).tag(item.id)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .frame(height: full ? nil : 230)
            .background(.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
            HStack {
                Text(pages[index].picture.caption).lineLimit(2)
                Spacer()
                if pages.count > 1 {
                    Button { selectedID = pages[index - 1].id } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }
                        .disabled(index == 0).accessibilityLabel("Previous image")
                    Text("\(index + 1) / \(pages.count)").monospacedDigit()
                    Button { selectedID = pages[index + 1].id } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }
                        .disabled(index == pages.count - 1).accessibilityLabel("Next image")
                }
            }.font(.caption).buttonStyle(.plain)
        }
    }

    @ViewBuilder private func page(_ item: ChatPicture) -> some View {
        if let image = images.first(where: { $0.url == item.url })?.image {
            Button { expanded.toggle() } label: {
                Image(image, scale: 1, label: Text(item.caption)).resizable().scaledToFit()
            }.buttonStyle(.plain).accessibilityIdentifier("gallery.picture")
        } else if failed == item.url {
            VStack {
                Text("Couldn’t load image")
                Button("Retry") { attempt += 1 }
                Link("Open original", destination: item.url)
            }
        } else if !allowed.contains(item.url) {
            VStack {
                Text(item.url.host ?? "").font(.caption)
                Button("Load image") { allowed.insert(item.url) }
            }
        } else {
            ProgressView().accessibilityLabel("Loading image")
        }
    }
}

extension ChatPicture {
    // Only consume complete image paragraphs. Keep mixed links and code in prose.
    static func groups(_ blocks: [MarkdownBlock]) -> [Int: [ChatPicture]] {
        var groups: [Int: [ChatPicture]] = [:]
        var start: Int?
        for (i, block) in blocks.enumerated() {
            guard case .paragraph(let text) = block, text.contains("!["),
                  let parsed = InlineMarkdown.attributed(text) else { start = nil; continue }
            var pages: [ChatPicture] = []
            var valid = true
            var pendingCaption: String?
            for run in parsed.runs {
                let label = String(parsed[run.range].characters)
                if let url = run.imageURL, eligible(url), run.link == nil {
                    pages.append(Self(url: url, caption: pendingCaption ?? (label.isEmpty ? url.host ?? "Image" : label)))
                    pendingCaption = nil
                } else if run.inlinePresentationIntent?.contains(.stronglyEmphasized) == true, run.link == nil, pendingCaption == nil, label.count <= 60 {
                    pendingCaption = label
                } else if !label.allSatisfy({ $0.isWhitespace }) { valid = false; break }
            }
            guard valid, pendingCaption == nil, !pages.isEmpty else { start = nil; continue }
            let first = start ?? i
            start = first
            groups[first, default: []].append(contentsOf: pages)
            if first != i { groups[i] = [] }
        }
        return groups
    }
}
