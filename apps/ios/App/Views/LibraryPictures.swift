import NekkoKit
import NekkoProtocol
import QuickLookThumbnailing
import SwiftUI
import UIKit
import WebKit

// A Library card's picture, made on the phone when the file's computer sent none. Only a card on screen asks
// for one, a few are made at a time, and each is kept as a small JPEG beside the file it shows, so it is made once.
// The JPEG goes with the file: a new version, a deletion, signing out and forgetting everything all delete the
// file's folder.

/// The picture for a card: the one its computer sent, the one made here before, or a new one made from the file.
@MainActor
final class LibraryPictures {
    static let shared = LibraryPictures()
    /// Web pages and diagrams take seconds and the rest an instant, so they wait in lines of their own.
    private let slow = Slots(2), quick = Slots(2)
    /// Skip repeated failures until restart, except for web pages: a WebKit failure may be transient.
    private var none: Set<String> = []

    func load(_ entry: LibraryEntry, synced: URL?, file: URL?, key: String, box: CGSize, scale: CGFloat) async -> UIImage? {
        if let synced, let image = await LibraryThumbnails.shared.load(synced, key: key, box: box, scale: scale) { return image }
        guard let file, let source = LibraryPictureSource.choose(entry), !none.contains(key) else { return nil }
        let kept = Self.kept(entry, file: file)
        if let image = await LibraryThumbnails.shared.load(kept, key: key, box: box, scale: scale) { return image }
        let slots = switch source {
        case .page, .diagram: slow
        case .image, .text, .system: quick
        }
        guard await slots.take() else { return nil }
        // Not tied to the card from here on: a picture half made when its card scrolls away is finished and kept.
        return await Task {
            defer { slots.give() }
            guard let image = await make(source, file: file, box: box, scale: scale) else {
                // Leaving the app stops a page from drawing, and a file may still be on its way. Neither says anything
                // about the file, so it may try again.
                if case .page = source { return nil }
                if UIApplication.shared.applicationState == .active, FileManager.default.isReadableFile(atPath: file.path) { none.insert(key) }
                return nil
            }
            await Self.keep(image, at: kept)
            LibraryThumbnails.shared.remember(image, key: key)
            return image
        }.value
    }

    private func make(_ source: LibraryPictureSource, file: URL, box: CGSize, scale: CGFloat) async -> UIImage? {
        switch source {
        case .image:
            return await Task.detached(priority: .utility) { LibraryThumbnails.decode(file, box: box, scale: scale)?.0 }.value
        case .text(let markdown):
            return await Task.detached(priority: .utility) { PagePicture.text(file, markdown: markdown, box: box, scale: scale) }.value
        case .page(let svg):
            guard let text = await Self.read(file) else { return nil }
            return await PageCamera.picture(svg ? PageCamera.svgPage(text) : text, box: box)
        case .diagram:
            guard let text = await Self.read(file), MermaidRules.decide(source: text, closed: true) == .draw,
                  case .success(let drawing) = await MermaidRenderer.shared.draw(source: text, dark: false, width: MermaidRules.drawWidth(358), scale: scale)
            else { return nil }
            return PagePicture.centered(drawing.image, box: box, scale: scale)
        case .system:
            let request = QLThumbnailGenerator.Request(fileAt: file, size: box, scale: scale, representationTypes: .thumbnail)
            return try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).uiImage
        }
    }

    private nonisolated static func read(_ file: URL) async -> String? {
        (try? Data(contentsOf: file)).map { String(decoding: $0, as: UTF8.self) }
    }

    /// `made/<file>-<changed>.jpg` beside the file: another version of the file has another name.
    private static func kept(_ e: LibraryEntry, file: URL) -> URL {
        file.deletingLastPathComponent().appendingPathComponent("made", isDirectory: true)
            .appendingPathComponent("\(e.fileName)-\(Int64(e.modifiedAt)).jpg")
    }

    private nonisolated static func keep(_ image: UIImage, at url: URL) async {
        guard let data = image.jpegData(compressionQuality: 0.8) else { return }
        // Never makes the file's own folder: when that is gone, so is the file, and its picture must not outlive it.
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: false)
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// A few at a time, first come first served. A card that leaves the screen gives up its place.
    @MainActor
    private final class Slots {
        private var free: Int
        private var waiting: [(id: UUID, go: CheckedContinuation<Bool, Never>)] = []

        init(_ count: Int) { free = count }

        /// False when the card left the screen before its turn.
        func take() async -> Bool {
            if Task.isCancelled { return false }
            if free > 0 { free -= 1; return true }
            let id = UUID()
            return await withTaskCancellationHandler {
                await withCheckedContinuation { go in
                    if Task.isCancelled { go.resume(returning: false) } else { waiting.append((id, go)) }
                }
            } onCancel: {
                Task { @MainActor in self.leave(id) }
            }
        }

        func give() {
            if waiting.isEmpty { free += 1 } else { waiting.removeFirst().go.resume(returning: true) }
        }

        private func leave(_ id: UUID) {
            guard let i = waiting.firstIndex(where: { $0.id == id }) else { return }
            waiting.remove(at: i).go.resume(returning: false)
        }
    }
}

/// Pictures drawn as ink on paper. The colours are fixed, the desktop's own thumbnail page: a picture of a file
/// looks the same in every theme.
private enum PagePicture {
    static let paper = UIColor(red: 0xFA / 255, green: 0xF9 / 255, blue: 0xF6 / 255, alpha: 1)
    static let ink = UIColor(red: 0x26 / 255, green: 0x23 / 255, blue: 0x2C / 255, alpha: 1)
    /// The page is laid out this wide and drawn down to the card.
    static let width: CGFloat = 320

    /// The first page of a text file.
    static func text(_ file: URL, markdown: Bool, box: CGSize, scale: CGFloat) -> UIImage? {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return nil }
        defer { try? handle.close() }
        guard let data = try? handle.read(upToCount: LibraryPictureText.maxBytes) else { return nil }
        let lines = LibraryPictureText.lines(String(decoding: data, as: UTF8.self), markdown: markdown)
        guard !lines.isEmpty else { return nil }
        let k = box.width / width, page = CGSize(width: width, height: box.height / k), margin: CGFloat = 20
        return render(box, scale) { ctx in
            ctx.scaleBy(x: k, y: k)
            var y = margin
            for line in lines where y < page.height {
                let (font, after): (UIFont, CGFloat) = switch line.style {
                case .title: (.systemFont(ofSize: 22, weight: .bold), 8)
                case .heading: (.systemFont(ofSize: 16, weight: .semibold), 4)
                case .body: (.systemFont(ofSize: 13), 4)
                case .code: (.monospacedSystemFont(ofSize: 12, weight: .regular), 2)
                case .gap: (.systemFont(ofSize: 8), 0)
                }
                if line.style == .gap { y += 8; continue }
                let text = NSAttributedString(string: line.text, attributes: [.font: font, .foregroundColor: ink])
                let room = CGSize(width: page.width - margin * 2, height: line.style == .code ? font.lineHeight : page.height - y)
                let height = ceil(text.boundingRect(with: room, options: [.usesLineFragmentOrigin], context: nil).height)
                text.draw(with: CGRect(x: margin, y: y, width: room.width, height: min(height, room.height)),
                          options: [.usesLineFragmentOrigin], context: nil)
                y += height + after
            }
        }
    }

    /// A drawing, whole, in the middle of the page.
    static func centered(_ image: UIImage, box: CGSize, scale: CGFloat) -> UIImage? {
        let room = CGSize(width: box.width - 16, height: box.height - 16)
        guard image.size.width > 0, image.size.height > 0, room.width > 0, room.height > 0 else { return nil }
        let k = min(room.width / image.size.width, room.height / image.size.height)
        let size = CGSize(width: image.size.width * k, height: image.size.height * k)
        return render(box, scale) { _ in
            image.draw(in: CGRect(x: (box.width - size.width) / 2, y: (box.height - size.height) / 2, width: size.width, height: size.height))
        }
    }

    private static func render(_ box: CGSize, _ scale: CGFloat, _ draw: (CGContext) -> Void) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = true
        return UIGraphicsImageRenderer(size: box, format: format).image { r in
            paper.setFill()
            r.fill(CGRect(origin: .zero, size: box))
            draw(r.cgContext)
        }
    }
}

/// Takes a page's picture. The page is laid out at a desktop's width, as the desktop's own thumbnails are, in the
/// same isolated web view that opens it (`LibraryPageWeb`): no network, no files, nothing of the app. The view sits
/// behind the app's own screen while it draws, untouchable and unread by VoiceOver, and goes as soon as it is done.
@MainActor
private enum PageCamera {
    static let width: CGFloat = 1440
    /// How long a page may take to load, and then to answer with a picture. A busy phone needs a few seconds to
    /// start a page; one that takes longer than this is stuck.
    private static let loading = 20.0, drawing = 8.0

    static func svgPage(_ svg: String) -> String {
        "<!doctype html><style>html,body{margin:0;height:100%;background:#fff}body{display:grid;place-items:center}svg{max-width:92vw;max-height:92vh}</style>\(svg)"
    }

    static func picture(_ html: String, box: CGSize) async -> UIImage? {
        guard box.width > 0, let rules = try? await PreviewWeb.ruleList(),
              let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else { return nil }
        let size = CGSize(width: width, height: (width * box.height / box.width).rounded())
        let web = LibraryPageWeb.make(rules, frame: CGRect(origin: .zero, size: size))
        web.isUserInteractionEnabled = false
        web.accessibilityElementsHidden = true
        // As a browser draws it, on white, in either theme.
        web.overrideUserInterfaceStyle = .light
        let watcher = LibraryPageWeb.Watcher()
        web.navigationDelegate = watcher
        web.uiDelegate = watcher
        window.insertSubview(web, at: 0)
        defer {
            // The web view holds its delegates weakly: naming the watcher here keeps it until the picture is taken.
            watcher.ended = { _ in }
            web.stopLoading()
            web.navigationDelegate = nil
            web.uiDelegate = nil
            web.removeFromSuperview()
        }
        let loaded: Bool? = await answer(within: loading) { done in
            watcher.ended = { done($0) }
            web.loadHTMLString(html, baseURL: nil)
        }
        guard loaded == true else { return nil }
        // A page's fade-in lands, then its picture is taken; one that has drawn nothing yet gets two more tries.
        for wait in [900, 900, 1500] {
            try? await Task.sleep(for: .milliseconds(wait))
            let shot: UIImage? = await answer(within: drawing) { done in
                let config = WKSnapshotConfiguration()
                config.snapshotWidth = NSNumber(value: Double(box.width))
                web.takeSnapshot(with: config) { image, _ in done(image) }
            }
            if let shot, !blank(shot) { return shot }
        }
        return nil
    }

    /// What `start` hands to its callback, or nil when that takes too long: a page stuck in its own script never answers.
    private static func answer<T: Sendable>(within patience: Double, _ start: (@escaping @MainActor (T?) -> Void) -> Void) async -> T? {
        await withCheckedContinuation { (c: CheckedContinuation<T?, Never>) in
            var waiting = true
            let done: @MainActor (T?) -> Void = { value in
                guard waiting else { return }
                waiting = false
                c.resume(returning: value)
            }
            start(done)
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(patience))
                done(nil)
            }
        }
    }

    /// One flat colour all over: nothing was drawn. Judged on a 32 by 32 copy.
    static func blank(_ image: UIImage) -> Bool {
        guard let cg = image.cgImage else { return true }
        var pixels = [UInt8](repeating: 0, count: 32 * 32 * 4)
        let drawn = pixels.withUnsafeMutableBytes { raw -> Bool in
            guard let ctx = CGContext(data: raw.baseAddress, width: 32, height: 32, bitsPerComponent: 8, bytesPerRow: 128,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 32, height: 32))
            return true
        }
        guard drawn else { return false }
        return (0..<3).allSatisfy { channel in
            let values = stride(from: channel, to: pixels.count, by: 4).map { pixels[$0] }
            return (values.max() ?? 0) - (values.min() ?? 0) < 4
        }
    }
}

/// The isolated web view a synced page opens in and has its picture taken in: the file's own text only. It gets a
/// non-persistent data store, no script handlers, no file access and no network (every load is blocked by the
/// preview's rule list, and WebRTC is taken away), and every navigation away is cancelled.
@MainActor
enum LibraryPageWeb {
    static func make(_ rules: WKContentRuleList, frame: CGRect = .zero) -> WKWebView {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.userContentController.add(rules)
        // The rule list covers loads, not WebRTC: take it away in every frame before a page's script runs.
        c.userContentController.addUserScript(WKUserScript(source: PreviewSchemes.withoutPeerConnections, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        c.defaultWebpagePreferences.allowsContentJavaScript = true
        c.preferences.javaScriptCanOpenWindowsAutomatically = false
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = .all
        c.dataDetectorTypes = []
        let web = WKWebView(frame: frame, configuration: c)
        web.allowsLinkPreview = false
        return web
    }

    @MainActor
    final class Watcher: NSObject, WKNavigationDelegate, WKUIDelegate {
        /// Told once the page has loaded (true) or failed to.
        var ended: (Bool) -> Void = { _ in }

        /// Only the page itself loads, and moving about inside it. A tapped link goes nowhere.
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
            let url = navigationAction.request.url?.absoluteString ?? ""
            decisionHandler(url.hasPrefix("about:") && navigationAction.navigationType != .linkActivated ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { ended(true) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { ended(false) }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { ended(false) }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { ended(false) }
    }
}
