#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI
import UIKit

/// Offline native acceptance for the real reply/card/window/WebKit views (#1095).
/// The synthetic paths/loopback URL are only protocol inputs: no disk or network IO.
@MainActor
struct PreviewEvidenceFixture: View {
    enum Page: String, CaseIterable { case links = "Cards", server = "Server", table = "Table", unavailable = "Unavailable", artifacts = "Artifacts" }
    @State private var page = Page.links
    @Observable final class Observations {
        var reads = 0
        var lastWeb = ""
        /// Reads of the file the reply names but never made.
        var missingReads = 0
    }
    private static let observations = Observations()
    private var observing: Bool { CommandLine.arguments.contains("-previewObserveRoutes") }
    @Environment(\.palette) private var palette
    /// The files Library holds in `-previewLibrary`: synthetic, in a temporary folder, no Nekko Cloud.
    private static let library = ProcessInfo.processInfo.arguments.contains("-previewLibrary") ? SyntheticLibrary() : nil

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("Fixture page", selection: $page) {
                    ForEach(Page.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding(12)
                ScrollView {
                    AssistantReply(text: CommandLine.arguments.contains("-previewMixedReply") ? Self.mixedReply : reply,
                                   streaming: false, sessionId: "preview-evidence", folder: "/synthetic")
                        .environment(\.libraryLookup, Self.library?.lookup)
                        .padding(16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .id(page)
                if observing {
                    Text("Preview reads: \(Self.observations.reads)").accessibilityIdentifier("fixture.previewReads")
                    Text(Self.observations.lastWeb).accessibilityIdentifier("fixture.webRoute")
                    Text("Missing checks: \(Self.observations.missingReads)").accessibilityIdentifier("fixture.missingChecks")
                }
            }
            .environment(\.openURL, OpenURLAction { url in
                Self.observations.lastWeb = url.absoluteString
                return .handled
            })
            .background(palette.paper)
            .navigationTitle("Preview evidence")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    private var reply: String {
        switch page {
        case .links:
            return """
            ## Review the prototype
            Open [Release prototype](/synthetic/release.html) to try the button.

            Read the [Release notes](/synthetic/notes.md).
            """
        case .server:
            return """
            ## Computer's dev server
            Open the [Local prototype](http://localhost:5173/demo).
            This address is fetched through the preview protocol, not this phone's network.
            """
        case .table:
            return """
            ## Release comparison
            Swipe the table sideways, then expand it.

            | Feature | Native iPhone rendering | Computer-side source | Verification status | Final column |
            | :--- | :--- | :--- | :--- | :--- |
            | HTML prototype | Interactive isolated WebKit preview | Synthetic artifact protocol response | Native interaction fixture | End of wide table |
            | Local server | Same-origin preview scheme | Synthetic preview fetch response | No real network or credentials | End of second row |
            """
        case .unavailable:
            return """
            ## Unavailable files
            Open [Missing notes](/synthetic/missing.md) to see a recoverable error.
            """
        case .artifacts:
            return """
            ## Checkout redesign
            I built the checkout in `designs/release.html` and the pricing page in [Pricing](designs/pricing.html).

            The hero picture is `images/hero.png`. Try it live at [localhost:5173](http://localhost:5173/demo), and read the [release notes](notes/release.md).

            I did not make `designs/never-made.html`, so it gets no card.
            """
        }
    }

    static let pixel = "iVBORw0KGgoAAAANSUhEUgAAADAAAAAeCAIAAADlxgqWAAAArUlEQVR4nO3U0QmAIBAGYFfrsQGaoJdoiGZqmiYIemiJDEFE5c6zMw8U/se7nw9R1XlfoqKqCzpIMujYNykgTXFTGeRpYFN7oKgGMLV3QhJBoQmYbPUfSk8HoaBxXqojfJBNdc0LWofJNbHIdOcnkEnIypDZNgYQwEqReT1sIJgVlUUbmEEoy8iA3SIggIVuUR22GQd5rMR5qoMMoobqKA6KvgD4Uv4BykgHYXkAP/6Tgc5zoYgAAAAASUVORK5CYII="
    private static let mixedReply = """
    Here are the **review links** and a few previews.

    - Review [Fix the chat layout](https://github.com/nekko-labs/nekko-agent/pull/77) and the [related issue](https://github.com/nekko-labs/nekko-agent/issues/42) before merging.
      - See the [release notes](https://example.com/releases) and [checkout design](/synthetic/release.html) side by side.
    - Check ![companion image](https://example.com/companion.png) and ![embedded sample](data:image/png;base64,\(pixel)).

    Open the [local demo](http://localhost:5173/demo) to try the flow.
    """

    static func read(_ request: PreviewRequest) async throws -> JSONValue {
        if CommandLine.arguments.contains("-previewObserveRoutes") { Self.observations.reads += 1 }
        guard request.args.first?.string == "preview-evidence" else { throw RelayError("Unknown evidence chat.") }
        let target = request.args.dropFirst().first?.string ?? ""
        if request.channel == PreviewRequest.fetchChannel {
            guard target == "http://localhost:5173/demo" else { throw RelayError("Unexpected preview request.") }
            return ["status": 200, "contentType": "text/html; charset=utf-8", "base64": .string(Data(html.utf8).base64EncodedString())]
        }
        guard request.channel == PreviewRequest.artifactChannel else { throw RelayError("Unexpected evidence channel.") }
        let content: String
        let mime: String
        switch target {
        case "/synthetic/release.html": content = html; mime = "text/html"
        case "/synthetic/notes.md", "/synthetic/notes/release.md":
            content = "# Release notes\n\nNative **Markdown preview** loaded from a synthetic computer response."; mime = "text/markdown"
        case "/synthetic/designs/release.html", "/synthetic/designs/pricing.html": content = html; mime = "text/html"
        case "/synthetic/images/hero.png":
            return ["path": .string(target), "mime": "image/png", "size": 1, "kind": "binary", "base64": .string(heroPNG.base64EncodedString()), "truncated": false]
        case "/synthetic/designs/never-made.html":
            if CommandLine.arguments.contains("-previewObserveRoutes") { Self.observations.missingReads += 1 }
            throw RelayError("not-found: no such file", fromComputer: true)
        default: throw RelayError("The file was not found on your computer.", fromComputer: true)
        }
        return ["path": .string(target), "mime": .string(mime), "size": .int(Int64(content.utf8.count)),
                "kind": "text", "content": .string(content), "truncated": false]
    }

    /// A wide synthetic picture for the hero card.
    private static let heroPNG: Data = UIGraphicsImageRenderer(size: CGSize(width: 600, height: 300)).pngData { context in
        UIColor(red: 0.08, green: 0.42, blue: 0.35, alpha: 1).setFill()
        context.fill(CGRect(x: 0, y: 0, width: 600, height: 300))
        UIColor(red: 0.95, green: 0.97, blue: 0.96, alpha: 1).setFill()
        context.fill(CGRect(x: 40, y: 40, width: 320, height: 36))
        context.fill(CGRect(x: 40, y: 100, width: 200, height: 20))
    }

    private static let html = """
    <!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>*{box-sizing:border-box}body{margin:0;padding:28px;background:#f2f8f6;color:#143d35;font:18px system-ui}h1{font-size:30px}button{font:inherit;background:#146b58;color:white;border:0;border-radius:12px;padding:14px 20px;min-height:48px}p{line-height:1.5}</style>
    <h1>Release prototype</h1><p>Self-contained HTML from a synthetic computer response.</p>
    <button onclick="this.textContent='Prototype confirmed'">Try prototype</button>
    <p>No external scripts, fonts, cookies or credentials.</p></html>
    """
}

/// Library holding the synthetic release design (`-previewLibrary`), so its card offers Open in Library, uses the
/// synced thumbnail and reads nothing. The file is written to a temporary folder.
@MainActor
private struct SyntheticLibrary {
    let entry: LibraryEntry
    private let folder: URL
    private let thumbnailData: Data

    init() {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("preview-library-fixture", isDirectory: true)
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let page = """
        <!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:18px system-ui;padding:28px">
        <h1>Release prototype</h1><p>The synced copy, opened in Library.</p></body>
        """
        try? Data(page.utf8).write(to: folder.appendingPathComponent("release.html"))
        thumbnailData = UIGraphicsImageRenderer(size: CGSize(width: 390, height: 240)).pngData { context in
            UIColor(red: 0.95, green: 0.97, blue: 0.96, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: 390, height: 240))
            UIColor(red: 0.08, green: 0.42, blue: 0.35, alpha: 1).setFill()
            context.fill(CGRect(x: 24, y: 28, width: 220, height: 26))
            context.fill(CGRect(x: 24, y: 160, width: 120, height: 36))
        }
        entry = LibraryEntry(id: "fx-release", deviceId: "dev-studio", device: "Studio Mac", path: "/synthetic/designs/release.html",
                             title: "Release prototype", kind: "design", chat: "Checkout", modifiedAt: 1_795_000_000_000,
                             size: Int64(page.utf8.count), thumbOnly: false, hasThumb: true, fileName: "release.html")
    }

    var lookup: LibraryLookup {
        let entry = entry, folder = folder, thumbnailData = thumbnailData
        return LibraryLookup(entries: [entry], thumbnail: { _ in thumbnailData },
                             fileURL: { _ in folder.appendingPathComponent("release.html") })
    }
}
#endif
