import NekkoKit
import NekkoProtocol
import QuickLook
import StoreKit
import SwiftUI
import UIKit
import WebKit

/// Library (#4388): the artifacts the account's computers synced through Nekko Cloud, read-only. When there is
/// nothing to read from, the page says what it needs: Nekko Cloud, or a server of your own. The rules for what
/// it shows are `LibraryGate` (NekkoKit); `LibraryScreen` only draws them, so the Debug fixture can too.
/// Files opened from a share link (#4729) are listed with them as Shared with you, and open here.
struct LibraryView: View {
    @Binding var path: [Route]
    @Environment(CloudSync.self) private var cloud
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    @State private var storefront: String?
    @State private var trialDays: Int?

    private var page: LibraryGate.Page {
        LibraryGate.page(signedIn: cloud.signedIn, phase: cloud.phase, canSync: cloud.account?.canSync == true,
                         featureOn: cloud.libraryEnabled, storefront: storefront, trialDays: trialDays,
                         entries: cloud.libraryEntries.count + app.shared.copies.count)
    }

    var body: some View {
        LibraryScreen(page: page, entries: cloud.libraryEntries, shared: app.shared, storefront: storefront,
                      thumbnail: { cloud.libraryThumbnail($0) }, fileURL: { cloud.libraryURL($0) },
                      refresh: { _ = try? await cloud.sync() }, act: act)
            .task { storefront = await Storefront.current?.countryCode }
            // The trial line is the API's number, asked only where it may be shown.
            .task(id: "\(page.state)-\(storefront ?? "")") {
                if page.state == .needsPlan, LibraryGate.isUnitedStates(storefront) { trialDays = await cloud.trialDays() }
            }
            // The list follows each sync the phone already runs; opening it asks once more.
            .task { await cloud.syncQuietly() }
    }

    private func act(_ action: LibraryGate.Action) {
        switch action {
        case .signIn: path.append(.account)
        case .openSync: path.append(.cloud)
        case .startAtWebsite, .manageAccount:
            if let url = URL(string: "https://nekkoagent.com/account") { openURL(url) }
        case .none: break
        }
    }
}

/// The page itself, from what the gate decided and what is synced.
struct LibraryScreen: View {
    let page: LibraryGate.Page
    let entries: [LibraryEntry]
    /// Files opened from a share link: listed as Shared with you, and the card while one opens.
    var shared: SharedWithYou?
    /// The storefront's country code, for the neutral account link's wording.
    var storefront: String?
    let thumbnail: (LibraryEntry) -> Data?
    let fileURL: (LibraryEntry) -> URL?
    var refresh: () async -> Void = {}
    var act: (LibraryGate.Action) -> Void = { _ in }
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL
    @State private var query = ""
    @State private var kind: LibraryKind?
    @State private var opened: LibraryEntry?

    /// How to run the artifact server yourself.
    static let serverReadme = "https://github.com/nekko-labs/nekko-agent/tree/main/apps/artifact-server#readme"

    var body: some View {
        Group {
            if page.state == .list { list } else { needs }
        }
        .appBackground()
        .navigationTitle("Library")
        .navigationBarTitleDisplayMode(.large)
        .fullScreenCover(item: $opened) { entry in
            LibraryItemView(entry: entry, url: url(entry), thumbnail: entry.isShared ? nil : thumbnail(entry), shared: shared)
        }
        .overlay {
            if let opening = shared?.opening {
                SharedFileCard(opening: opening, close: { shared?.dismiss() }, signIn: {
                    shared?.dismiss()
                    act(.signIn)
                })
                .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.2), value: shared?.opening == nil)
        // A share link that just opened: show it full screen, as a tapped row would.
        .onChange(of: shared?.opened, initial: true) { _, entry in
            guard let entry else { return }
            shared?.opened = nil
            opened = entry
        }
        // Leaving Library closes a problem's card; one still opening finishes and shows next time.
        .onDisappear { if shared?.opening?.problem != nil { shared?.dismiss() } }
    }

    /// The kept file of a row: a synced one's, or a shared copy's.
    private func url(_ e: LibraryEntry) -> URL? { e.isShared ? shared?.url(e) : fileURL(e) }

    /// Synced files and shared copies together, newest first.
    private var all: [LibraryEntry] {
        guard let shared, !shared.copies.isEmpty else { return entries }
        return (shared.entries + entries).sorted { ($0.modifiedAt, $0.id) > ($1.modifiedAt, $1.id) }
    }

    // MARK: The list

    private var kinds: [LibraryKind] {
        LibraryKind.allCases.filter { k in all.contains { $0.kind == k.rawValue } }
    }

    private var shown: [LibraryEntry] {
        let words = query.lowercased().split(separator: " ").map(String.init)
        return all.filter { e in
            if let kind, e.kind != kind.rawValue { return false }
            let hay = "\(e.displayTitle) \(e.chat) \(e.device) \(e.isShared ? Self.sharedWords : "")".lowercased()
            return words.allSatisfy { hay.contains($0) }
        }
    }

    @ViewBuilder private var list: some View {
        Group {
            if page.loading && all.isEmpty {
                RowsSkeleton().padding(.horizontal, 20).padding(.top, 12).frame(maxHeight: .infinity, alignment: .top)
                    .accessibilityIdentifier("library.loading")
            } else if all.isEmpty {
                ScrollView {
                    Text("Nothing here yet. What your agents make on a computer with Nekko Cloud sync on shows up here.")
                        .font(.body).foregroundStyle(palette.inkSoft)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(20)
                        .accessibilityIdentifier("library.empty")
                }
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(shown) { e in row(e) }
                        if shown.isEmpty {
                            Text("No matches").font(.body).foregroundStyle(palette.inkSoft).padding(20)
                        }
                    }
                    .padding(.horizontal, 20)
                }
            }
        }
        .refreshable { await refresh() }
        .searchable(text: $query, prompt: Text("Search Library"))
        .toolbar {
            if kinds.count > 1 {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Picker("Kind", selection: $kind) {
                            Text("All").tag(LibraryKind?.none)
                            ForEach(kinds, id: \.self) { k in Text(k.title).tag(Optional(k)) }
                        }
                    } label: {
                        Label("Filter", systemImage: kind == nil ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                    }
                    .accessibilityIdentifier("library.kind")
                }
            }
        }
    }

    private func row(_ e: LibraryEntry) -> some View {
        Button { opened = e } label: {
            HStack(spacing: 14) {
                LibraryThumb(entry: e, data: thumbnail(e)).frame(width: 56, height: 56)
                VStack(alignment: .leading, spacing: 2) {
                    Text(e.displayTitle).font(.body.weight(.medium)).foregroundStyle(palette.ink).lineLimit(2)
                    Text(detail(e)).font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .frame(minHeight: 64)
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // A Button already reads as one element; .accessibilityElement(children: .ignore) here wrapped it
        // in a second one that took the label and id, leaving the tappable button without either.
        .accessibilityLabel("\(e.displayTitle), \(e.libraryKind?.singular ?? ""), \(e.isShared ? Self.sharedWords : e.device), \(e.modified.formatted(date: .abbreviated, time: .omitted))")
        .accessibilityIdentifier("library.row")
    }

    /// The computer it came from, the chat when there is one, and when it changed. A shared copy says so where
    /// the chat would be, and when it was kept.
    private func detail(_ e: LibraryEntry) -> String {
        [e.device, e.isShared ? Self.sharedWords : e.chat, e.modified.formatted(date: .abbreviated, time: .omitted)]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    static var sharedWords: String { String(localized: "Shared with you") }

    // MARK: What Library needs

    private var needs: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                // Opened from a link without Nekko Cloud sync: those files are here all the same.
                if let shared, !shared.copies.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        Text("Shared with you").font(.headline).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                            .padding(.bottom, 4)
                        ForEach(shared.entries) { e in row(e) }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("library.shared")
                }
                Text("Library shows what your agents make: documents, pages, designs, diagrams, data and images. It needs somewhere to read them from.")
                    .font(.body).foregroundStyle(palette.inkSoft)
                way(title: "Nekko Cloud", id: "library.cloud") {
                    Text(cloudText).font(.body).foregroundStyle(palette.ink)
                    if let label = actionLabel {
                        Button { act(page.action) } label: { Text(label).frame(maxWidth: .infinity, minHeight: 44) }
                            .buttonStyle(.borderedProminent).tint(palette.accent)
                            .accessibilityIdentifier("library.action")
                    }
                }
                way(title: "Your own server", id: "library.server") {
                    Text("Free and open source: run the Nekko Artifacts server yourself.").font(.body).foregroundStyle(palette.ink)
                    Button {
                        if let url = URL(string: Self.serverReadme) { openURL(url) }
                    } label: { Text("How to run it").frame(maxWidth: .infinity, minHeight: 44) }
                        .buttonStyle(.bordered).tint(palette.accent)
                        .accessibilityIdentifier("library.run")
                }
            }
            .padding(20)
        }
    }

    private func way<Content: View>(title: LocalizedStringKey, id: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.headline).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
            content()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        // An identifier on a container would replace its children's (the action buttons), so it keeps them apart.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }

    /// What Nekko Cloud would do for Library in this state. Never a price, and no number but the API's.
    private var cloudText: LocalizedStringKey {
        switch page.state {
        case .signedOut:
            return "Your computers keep Library backed up to Nekko Cloud, sealed with keys only your devices hold, and it shows up here."
        case .needsJoin: return "Add this iPhone to your Nekko Cloud sync and your Library shows up here."
        case .awaitingApproval: return "This iPhone is waiting for one of your computers to approve it. Then your Library shows up here."
        case .notSetUp: return "Turn on Nekko Cloud sync on one of your computers, and your Library shows up here."
        case .needsPlan:
            switch page.offer {
            case .trial(let days):
                return "Try Nekko Cloud free for \(days) days."
            case .seePlans: return "Library sync is part of a Nekko Cloud plan."
            case .neutral: return "Library sync is part of a Nekko Cloud plan."
            }
        case .list: return ""
        }
    }

    private var actionLabel: LocalizedStringKey? {
        switch page.action {
        case .signIn: return "Sign in to Nekko Cloud"
        case .openSync: return "Open Nekko Cloud sync"
        case .startAtWebsite:
            if page.offer == .seePlans { return "See plans at nekkoagent.com" }
            return "Start at nekkoagent.com"
        case .manageAccount: return LocalizedStringKey(AccountView.billingLink(countryCode: storefront).label)
        case .none: return nil
        }
    }
}

extension LibraryKind {
    /// The filter's name for the kind.
    var title: LocalizedStringKey {
        switch self {
        case .doc: return "Documents"
        case .web: return "Pages"
        case .design: return "Designs"
        case .diagram: return "Diagrams"
        case .data: return "Data"
        case .office: return "Office"
        case .image: return "Images"
        }
    }

    /// One file's kind, as VoiceOver reads it.
    var singular: String {
        switch self {
        case .doc: return String(localized: "Document")
        case .web: return String(localized: "Page")
        case .design: return String(localized: "Design")
        case .diagram: return String(localized: "Diagram")
        case .data: return String(localized: "Data")
        case .office: return String(localized: "Office file")
        case .image: return String(localized: "Image")
        }
    }

    var symbol: String {
        switch self {
        case .doc: return "doc.text"
        case .web: return "globe"
        case .design: return "paintpalette"
        case .diagram: return "point.3.connected.trianglepath.dotted"
        case .data: return "tablecells"
        case .office: return "doc.richtext"
        case .image: return "photo"
        }
    }
}

/// A row's picture: the thumbnail its computer made, or the kind's glyph.
private struct LibraryThumb: View {
    let entry: LibraryEntry
    let data: Data?
    @Environment(\.palette) private var palette

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 10, style: .continuous).fill(palette.surface2)
            if let data, let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Image(systemName: entry.libraryKind?.symbol ?? "doc").font(.title3).foregroundStyle(palette.inkFaint)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityHidden(true)
    }
}

// MARK: One file, read-only

/// A Library file opened full screen: in the viewer its kind uses, with its title, its computer and Share.
struct LibraryItemView: View {
    let entry: LibraryEntry
    let url: URL?
    let thumbnail: Data?
    /// For a shared copy: View on the web and Remove from Library.
    var shared: SharedWithYou?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.palette) private var palette
    @State private var content: Content?

    private enum Content {
        case image(UIImage)
        case markdown(String)
        case text(String)
        case web(String)
        case diagram(String)
        case quickLook(URL)
        case thumbnailOnly
        case missing
        case failed
    }

    var body: some View {
        NavigationStack {
            ZStack {
                palette.paper.ignoresSafeArea()
                if let content { view(content) } else { ProgressView().accessibilityLabel("Opening") }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 0) {
                        Text(entry.displayTitle).font(.headline).foregroundStyle(palette.ink).lineLimit(1)
                        Text(entry.isShared ? LibraryScreen.sharedWords : entry.device).font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                }
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { dismiss() }.accessibilityIdentifier("library.item.done")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if entry.isShared {
                        // Read-only, as on the desktop (#4728): it changes only where it was shared from, so no Share
                        // of the copy; the share itself is a tap away.
                        Menu {
                            if let web = shared?.web(entry) {
                                Button { openURL(web) } label: { Label("View on the web", systemImage: "safari") }
                                    .accessibilityIdentifier("library.item.web-link")
                            }
                            Button(role: .destructive) {
                                shared?.remove(entry)
                                dismiss()
                            } label: { Label("Remove from Library", systemImage: "trash") }
                                .accessibilityIdentifier("library.item.remove")
                        } label: { Label("More", systemImage: "ellipsis.circle") }
                            .accessibilityIdentifier("library.item.more")
                    } else if let url, !entry.thumbOnly {
                        ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
                            .accessibilityIdentifier("library.item.share")
                    }
                }
            }
        }
        .task { content = await load() }
    }

    @ViewBuilder private func view(_ content: Content) -> some View {
        switch content {
        case .image(let image):
            ZoomableImage(image: image).ignoresSafeArea(edges: .bottom)
                .accessibilityLabel(entry.displayTitle).accessibilityAddTraits(.isImage)
        case .markdown(let text):
            ScrollView {
                MarkdownText(text: text).foregroundStyle(palette.ink)
                    .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityIdentifier("library.item.markdown")
        case .text(let text):
            ScrollView([.vertical, .horizontal]) {
                Text(text).font(.system(.footnote, design: .monospaced)).foregroundStyle(palette.ink)
                    .textSelection(.enabled).fixedSize(horizontal: true, vertical: false).padding(16)
            }
            .accessibilityIdentifier("library.item.text")
        case .web(let html):
            LibraryPageView(html: html).ignoresSafeArea(edges: .bottom)
                .accessibilityLabel(entry.displayTitle).accessibilityIdentifier("library.item.web")
        case .diagram(let source):
            ScrollView {
                MermaidBlock(source: source, closed: true, style: .standard(palette))
                    .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityIdentifier("library.item.diagram")
        case .quickLook(let url):
            QuickLookView(url: url).ignoresSafeArea(edges: .bottom).accessibilityIdentifier("library.item.quicklook")
        case .thumbnailOnly:
            note(String(localized: "This file is too large to sync to your iPhone. It is on \(entry.device).")) {
                if let thumbnail, let image = UIImage(data: thumbnail) {
                    Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 280)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous)).accessibilityHidden(true)
                }
            }
        case .missing:
            if entry.isShared {
                note(String(localized: "This copy is no longer on your iPhone. Open the link again to get it.")) { EmptyView() }
            } else {
                note(String(localized: "This file is not on your iPhone. Pull to refresh the Library, or open it on \(entry.device).")) { EmptyView() }
            }
        case .failed:
            note(String(localized: "This file could not be opened.")) { EmptyView() }
        }
    }

    private func note<Extra: View>(_ text: String, @ViewBuilder extra: () -> Extra) -> some View {
        VStack(spacing: 20) {
            extra()
            Text(text).font(.body).foregroundStyle(palette.inkSoft).multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("library.item.note")
    }

    /// Reads the kept file for the viewer its kind uses. Text is cut for display, as the preview window does.
    private func load() async -> Content {
        let viewer = LibraryViewer.choose(kind: entry.kind, fileName: entry.fileName, thumbOnly: entry.thumbOnly, kept: url != nil)
        switch viewer {
        case .thumbnailOnly: return .thumbnailOnly
        case .missing: return .missing
        default: break
        }
        guard let url else { return .missing }
        if viewer == .quickLook { return .quickLook(url) }
        let data = await Task.detached { try? Data(contentsOf: url) }.value
        guard let data else { return .failed }
        let text = PreviewWindow.shown(String(decoding: data, as: UTF8.self))
        switch viewer {
        case .image: return UIImage(data: data).map(Content.image) ?? .quickLook(url)
        case .markdown: return .markdown(text)
        case .text: return .text(text)
        case .web: return .web(String(decoding: data, as: UTF8.self))
        case .diagram: return .diagram(text)
        default: return .failed
        }
    }
}

/// Office files and anything else: the system's own preview.
private struct QuickLookView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
    }
}

/// A page or design an agent wrote, in the isolated web view the previews use: the file's own text only. It gets
/// a non-persistent data store, no script handlers, no file access and no network (every load is blocked by the
/// preview's rule list), and every navigation away is cancelled.
private struct LibraryPageView: View {
    let html: String
    @State private var rules: WKContentRuleList?
    @State private var failed = false
    @Environment(\.palette) private var palette

    var body: some View {
        Group {
            if let rules {
                LibraryPageHost(html: html, rules: rules)
            } else if failed {
                Text("The page couldn’t be isolated on this iPhone, so it wasn’t opened.")
                    .font(.body).foregroundStyle(palette.inkSoft).multilineTextAlignment(.center).padding(24)
            } else {
                Color.clear
            }
        }
        .task {
            do { rules = try await PreviewWeb.ruleList() } catch { failed = true }
        }
    }
}

private struct LibraryPageHost: UIViewRepresentable {
    let html: String
    let rules: WKContentRuleList

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.userContentController.add(rules)
        c.defaultWebpagePreferences.allowsContentJavaScript = true
        c.preferences.javaScriptCanOpenWindowsAutomatically = false
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = .all
        c.dataDetectorTypes = []
        let web = WKWebView(frame: .zero, configuration: c)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsLinkPreview = false
        web.loadHTMLString(html, baseURL: nil)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.stopLoading()
        web.navigationDelegate = nil
        web.uiDelegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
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
    }
}
