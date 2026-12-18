import ImageIO
import NekkoProtocol
import UIKit
import UniformTypeIdentifiers

/// Classifies the destinations Foundation's Markdown parser has already found.
/// The parser leaves code alone and gives image runs their alt text and imageURL.
enum MarkdownPreview: Equatable {
    enum Kind: String {
        case pull, issue, web, design, file, image

        var symbol: String {
            switch self {
            case .pull: "arrow.triangle.branch"
            case .issue: "exclamationmark.circle"
            case .web: "globe"
            case .design: "macwindow"
            case .file: "doc"
            case .image: "photo"
            }
        }
    }

    struct Raster: Equatable, Hashable, Sendable {
        static let types: [String: UTType] = ["image/png": .png, "image/jpeg": .jpeg, "image/webp": .webP, "image/gif": .gif]
        let mime: String
        let base64: String

        init?(url: URL) {
            let raw = url.absoluteString
            guard let comma = raw.prefix(33).firstIndex(of: ","),
                  (1...(352 * 1024)).contains(raw[raw.index(after: comma)...].utf8.count) else { return nil }
            let header = raw[..<comma].lowercased()
            guard header.hasPrefix("data:"), header.hasSuffix(";base64") else { return nil }
            let mime = String(header.dropFirst(5).dropLast(7))
            guard Self.types[mime] != nil else { return nil }
            self.mime = mime
            base64 = String(raw[raw.index(after: comma)...])
        }

        /// An inert, downsampled first frame. Validate actual format and declared
        /// dimensions before asking ImageIO to decode pixels.
        func decode() -> CGImage? {
            guard let data = Data(base64Encoded: base64), data.count <= 256 * 1024,
                  let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
                  let actual = CGImageSourceGetType(source) as String?, actual == Self.types[mime]?.identifier,
                  let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let width = props[kCGImagePropertyPixelWidth] as? Int, (1...4096).contains(width),
                  let height = props[kCGImagePropertyPixelHeight] as? Int, (1...4096).contains(height) else { return nil }
            return CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 512,
                kCGImageSourceShouldCacheImmediately: true,
            ] as CFDictionary)
        }
    }

    case chip(Kind, label: String, url: URL)
    case raster(Raster)

    /// A code span that is exactly one page, picture or PDF path (`reports/x-design.html`) is the file's chip,
    /// in reading order, as on the desktop (#5181). A relative one needs the chat's folder; without it, or for
    /// any other code, it stays code.
    static func named(code: String, base: String?) -> Self? {
        guard let written = ChatLinks.namedOutputPath(code: code),
              case .artifact(let path) = ChatLinks.classify(written, base: base),
              let url = URL(string: ChatLinks.fileURL(path)),
              case .chip(let kind, _, let chipURL)? = classify(label: "", link: url, image: nil) else { return nil }
        return .chip(kind, label: path.split(separator: "/").last.map(String.init) ?? path, url: chipURL)
    }

    static func classify(label: String, link: URL?, image: URL?, base: String? = nil) -> Self? {
        guard let url = image ?? link else { return nil }
        let isImage = image != nil
        if isImage, url.scheme?.lowercased() == "data" { return Raster(url: url).map(Self.raster) }
        if let local = ChatLinks.preview(for: url, label: label, base: base) {
            let kind: Kind = isImage || local.kind == .image ? .image : local.kind?.isWeb == true ? .design : local.kind == nil ? .web : .file
            return .chip(kind, label: isImage && !label.isEmpty ? label : local.title, url: url)
        }
        guard case .web = ChatLinks.classify(url), let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        let bare = label == url.absoluteString || label.isEmpty
        if !isImage, host == "github.com", let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
           c.user == nil, c.password == nil, c.port == nil,
           let parts = c.percentEncodedPath.wholeMatch(of: #/\/[A-Za-z0-9_.-]+\/([A-Za-z0-9_.-]+)\/(pull|issues)\/([1-9][0-9]*)\/?/#) {
            return .chip(parts.2 == "pull" ? .pull : .issue,
                         label: bare ? "\(parts.1)#\(parts.3)" : label, url: url)
        }
        let title = bare ? host : "\(label) · \(host)"
        return .chip(isImage ? .image : .web, label: title, url: url)
    }
}
