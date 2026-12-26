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
    @Environment(\.scenePhase) private var phase
    @State private var storefront: String?
    @State private var trialDays: Int?

    private var page: LibraryGate.Page {
        LibraryGate.page(signedIn: cloud.signedIn, phase: cloud.phase, canSync: cloud.account?.canSync == true,
                         featureOn: cloud.libraryEnabled, storefront: storefront, trialDays: trialDays,
                         entries: cloud.libraryEntries.count + app.shared.copies.count, libraryLoaded: cloud.libraryLoaded)
    }

    var body: some View {
        LibraryScreen(page: page, entries: cloud.libraryEntries, shared: app.shared, storefront: storefront,
                      thumbnail: { cloud.libraryThumbnail($0) }, thumbnailURL: { cloud.libraryThumbnailURL($0) },
                      fileURL: { cloud.libraryURL($0) },
                      refresh: { _ = try? await cloud.sync() }, act: act)
            .environment(app.sharedEdits)
            .task { storefront = await Storefront.current?.countryCode }
            // The trial line is the API's number, asked only where it may be shown.
            .task(id: "\(page.state)-\(storefront ?? "")") {
                if page.state == .needsPlan, LibraryGate.isUnitedStates(storefront) { trialDays = await cloud.trialDays() }
            }
            // The list follows each sync the phone already runs; opening it asks once more.
            .task {
                await cloud.syncQuietly()
                // A file shared from here changes for the people on it when it changes here (#5711).
                await cloud.refreshShares()
                // What people with Can edit saved comes in while Library is on screen (#5733).
                while !Task.isCancelled {
                    try? await Task.sleep(for: SharedEdits.checkEvery)
                    if !Task.isCancelled, phase == .active, !cloud.shareRecords.isEmpty { await cloud.refreshShares() }
                }
            }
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

/// The page itself, from what the gate decided and what is synced. Files sit as cards in groups (Library v2,
/// nekko-designs/phone-library-tour-and-cards-design-v2.html), and the first visit gets a welcome and a short tour.
struct LibraryScreen: View {
    let page: LibraryGate.Page
    let entries: [LibraryEntry]
    /// Files opened from a share link: listed as Shared with you, and the card while one opens.
    var shared: SharedWithYou?
    /// The storefront's country code, for the neutral account link's wording.
    var storefront: String?
    /// A thumbnail-only file's picture, read when it is opened.
    let thumbnail: (LibraryEntry) -> Data?
    /// Where each card's picture is kept: `LibraryThumbnails` reads and decodes it off the main thread.
    let thumbnailURL: (LibraryEntry) -> URL?
    let fileURL: (LibraryEntry) -> URL?
    var refresh: () async -> Void = {}
    var act: (LibraryGate.Action) -> Void = { _ in }
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL
    @State private var slow = false
    @State private var query = ""
    @State private var opened: LibraryEntry?
    /// How many cards each group has built (`LibraryShelf`).
    @State private var built: [String: Int] = [:]
    /// The welcome and tour, once (`LibraryTour.welcomes`), and again from More.
    @AppStorage("library.toured") private var toured = false
    @State private var firstVisit = false
    @Environment(CloudSync.self) private var cloud: CloudSync?
    @State private var toast: LibraryShareSheet.Done?
    @State private var toastCount = 0
    @Environment(SharedEdits.self) private var edits: SharedEdits?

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
            if let shared, let opening = shared.opening {
                SharedFileCard(opening: opening, shared: shared, close: { shared.dismiss() }).transition(.opacity)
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
        .background {
            // On a view of its own: the file's full-screen cover is on the page.
            Color.clear
                .fullScreenCover(isPresented: $firstVisit) {
                    LibraryFirstVisit(entries: all, thumbnailURL: thumbnailURL, writingTogether: cloud?.writingTogether == true) { skipped in
                        toured = true
                        present(false)
                        if skipped { show(LibraryShareSheet.Done(text: String(localized: "The tour is under ••• whenever you want it."))) }
                    }
                }
        }
        .onChange(of: welcomes, initial: true) { _, on in if on { present(true) } }
        .overlay(alignment: .bottom) {
            if let toast { LibraryToast(text: toast.text, undo: undoToast) }
        }
        .animation(.easeOut(duration: 0.2), value: toastCount)
        .animation(.easeOut(duration: 0.2), value: toast == nil)
        // An edit from someone a file was shared with says so here, unless a file is open: it says so itself.
        .onChange(of: edits?.arrival) { _, a in
            if opened == nil, let done = Self.arrived(a, entries: entries, edits: edits) { show(done) }
        }
    }

    /// What an arrival in one of this iPhone's own shared files says, with Undo.
    static func arrived(_ a: SharedEdits.Arrival?, entries: [LibraryEntry], edits: SharedEdits?) -> LibraryShareSheet.Done? {
        guard let a, a.theirs, let own = a.copy.own, let edits else { return nil }
        let name = entries.first { $0.id == own }?.displayTitle ?? a.copy.name
        return LibraryShareSheet.Done(text: String(localized: "“\(name)” has an edit from someone you shared it with."),
                                      undo: { edits.undo(a); return true }, undone: String(localized: "Edit undone for everyone"))
    }

    private var welcomes: Bool {
        LibraryTour.welcomes(seen: toured, listing: page.state == .list, files: all.count, openingLink: shared?.opening != nil)
            && opened == nil
    }

    /// The welcome arrives and leaves at once, as in the design: it draws its own way in.
    private func present(_ on: Bool) {
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t) { firstVisit = on }
    }

    /// A toast that rises in and goes after 4 s, or 8 with Undo.
    private func show(_ done: LibraryShareSheet.Done) {
        toast = done
        toastCount += 1
        let mine = toastCount
        UIAccessibility.post(notification: .announcement, argument: done.text)
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(done.undo != nil ? 8 : 4))
            if mine == toastCount { toast = nil }
        }
    }

    private var undoToast: (() -> Void)? {
        guard let done = toast, let undo = done.undo else { return nil }
        return { Task { if await undo() { show(LibraryShareSheet.Done(text: done.undone)) } } }
    }

    /// The kept file of a row: a synced one's, or a shared copy's.
    private func url(_ e: LibraryEntry) -> URL? { e.isShared ? shared?.url(e) : fileURL(e) }

    /// Synced files and shared copies together, newest first.
    private var all: [LibraryEntry] {
        guard let shared, !shared.copies.isEmpty else { return entries }
        return (shared.entries + entries).sorted { ($0.modifiedAt, $0.id) > ($1.modifiedAt, $1.id) }
    }

    // MARK: The list

    private var groups: [LibraryShelf.Group] {
        LibraryShelf.groups(all, query: query, sharedWords: Self.sharedWords, built: built)
    }

    @ViewBuilder private var list: some View {
        if all.isEmpty {
            ScrollView {
                ZStack(alignment: .top) {
                    Color.clear.containerRelativeFrame(.vertical)
                    if page.loading && !slow {
                        RowsSkeleton().padding(.horizontal, 20).padding(.top, 8)
                            .accessibilityLabel(Text("Loading Library…"))
                            .accessibilityIdentifier("library.loading")
                    } else {
                        VStack(spacing: 20) {
                            if page.failed {
                                Text("Library couldn’t sync.").foregroundStyle(palette.inkSoft)
                                Button("Try again") { Task { await refresh() } }
                                    .accessibilityIdentifier("library.retry")
                            } else if page.loading {
                                Text("Still syncing your files.").foregroundStyle(palette.inkSoft)
                                Button("Open Nekko Cloud sync") { act(.openSync) }
                                    .accessibilityIdentifier("library.sync")
                            } else {
                                Text("Nothing here yet. What your agents make on a computer with Nekko Cloud sync on shows up here.")
                                    .foregroundStyle(palette.inkSoft).accessibilityIdentifier("library.empty")
                            }
                        }
                        .font(.body).multilineTextAlignment(.center)
                        .buttonStyle(.borderedProminent).tint(palette.accent).controlSize(.large)
                        .padding(20).containerRelativeFrame(.vertical)
                    }
                }
            }
            .refreshable { await refresh() }
            .task(id: page.loading) {
                slow = false
                guard page.loading else { return }
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
                slow = true
            }
        } else {
            files
        }
    }

    private var files: some View {
        let groups = groups
        return LibraryShelfView(groups: groups, built: $built, thumbnailURL: thumbnailURL, open: { opened = $0 },
                                refresh: refresh) {
            if groups.isEmpty {
                Text("No matches").font(.body).foregroundStyle(palette.inkSoft)
                    .frame(maxWidth: .infinity).padding(.vertical, 20)
            }
        }
        .searchable(text: $query, prompt: Text("Search Library"))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { present(true) } label: { Label("Watch the tour", systemImage: "arrow.counterclockwise") }
                        .accessibilityIdentifier("library.tour.again")
                    Button { act(.openSync) } label: { Label("Nekko Cloud sync", systemImage: "cloud") }
                } label: {
                    Label("More", systemImage: "ellipsis.circle")
                }
                .accessibilityIdentifier("library.more")
            }
        }
    }

    /// A shared copy's row on the page that says what Library needs.
    private func row(_ e: LibraryEntry) -> some View {
        Button { opened = e } label: {
            HStack(spacing: 20) {
                LibraryThumb(entry: e, data: thumbnail(e)).frame(width: 56, height: 56)
                VStack(alignment: .leading, spacing: 4) {
                    Text(e.displayTitle).font(.body.weight(.medium)).foregroundStyle(palette.ink).lineLimit(1)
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

    /// Nekko Cloud first (an illustration of what Library does, why, and the one next step), your own server
    /// second, as a quiet row. Design: nekko-designs/library-cloud-welcome-design.html.
    private var needs: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                // Opened from a link without Nekko Cloud sync: those files are here all the same.
                if let shared, !shared.copies.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        Text("Shared with you").font(.headline).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                            .padding(.bottom, 4)
                        ForEach(shared.entries) { e in row(e) }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("library.shared")
                    .padding(.top, 4).padding(.bottom, 20)
                }
                LibraryHero().frame(maxWidth: .infinity).padding(.top, 4)
                Group {
                    Text("Everything your agents make, on your iPhone")
                        .font(.title3.weight(.semibold)).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                        .padding(.top, 12)
                    Text("Documents, pages, designs, diagrams, data and images from every computer.")
                        .font(.body).foregroundStyle(palette.inkSoft).padding(.top, 4)
                    VStack(alignment: .leading, spacing: 12) {
                        point(.computer, "From each computer, as it is made")
                        point(.lock, "Sealed with keys only your devices hold")
                        point(.phone, "Kept on this iPhone, to open anywhere")
                    }
                    .padding(.top, 16)
                    if let label = actionLabel {
                        let primary = page.action != .manageAccount
                        Button { act(page.action) } label: {
                            Text(label).font(.body.weight(.semibold)).multilineTextAlignment(.center)
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                        // Outside the United States there is no call to buy: a wash button, not plum.
                        .tint(primary ? palette.accent : palette.surface2)
                        .foregroundStyle(primary ? palette.onAccent : palette.accent)
                        .accessibilityIdentifier("library.action")
                        .padding(.top, 20)
                    }
                    if let note = cloudNote {
                        Text(note).font(.caption).foregroundStyle(palette.inkFaint)
                            .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.top, 8)
                    }
                }
                .modifier(Arrive(delay: 0.24))
                Rectangle().fill(palette.line).frame(height: 1).padding(.top, 20)
                Button {
                    if let url = URL(string: Self.serverReadme) { openURL(url) }
                } label: {
                    HStack(spacing: 12) {
                        WelcomeGlyph(kind: .server).frame(width: 22, height: 22).foregroundStyle(palette.inkSoft)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Run your own server").font(.body.weight(.medium)).foregroundStyle(palette.ink)
                            Text("Free and open source").font(.caption).foregroundStyle(palette.inkFaint)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkFaint)
                    }
                    .frame(minHeight: 56).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("library.run")
            }
            .padding(.horizontal, 20).padding(.bottom, 20)
        }
    }

    private func point(_ glyph: WelcomeGlyph.Kind, _ text: LocalizedStringKey) -> some View {
        HStack(spacing: 12) {
            WelcomeGlyph(kind: glyph).frame(width: 20, height: 20).foregroundStyle(palette.inkSoft)
            Text(text).font(.body).foregroundStyle(palette.ink)
        }
        .accessibilityElement(children: .combine)
    }

    /// The one line under the action: what this state is waiting on. Never a price, and no number but the API's.
    private var cloudNote: LocalizedStringKey? {
        switch page.state {
        case .needsJoin: return "Add this iPhone to your Nekko Cloud sync."
        case .awaitingApproval: return "This iPhone is waiting for one of your computers to approve it."
        case .notSetUp: return "Turn on Nekko Cloud sync on one of your computers first."
        case .needsPlan:
            if case .trial = page.offer { return "Continues at nekkoagent.com" }
            return "Library sync is part of a Nekko Cloud plan."
        case .signedOut, .list: return nil
        }
    }

    private var actionLabel: LocalizedStringKey? {
        switch page.action {
        case .signIn: return "Sign in to Nekko Cloud"
        case .openSync: return "Open Nekko Cloud sync"
        case .startAtWebsite:
            if case .trial(let days) = page.offer { return "Try Nekko Cloud free for \(days) days" }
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

// MARK: One file

/// A Library file opened full screen: in the viewer its kind uses, with its title, its computer and Share. Read-only,
/// but for a text file shared with Can edit (#5733).
struct LibraryItemView: View {
    let entry: LibraryEntry
    let url: URL?
    let thumbnail: Data?
    /// For a shared copy: Edit, View on the web and Remove from Library.
    var shared: SharedWithYou?
    @Environment(SharedEdits.self) private var edits: SharedEdits?
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(CloudSync.self) private var cloud: CloudSync?
    @State private var content: Content?
    @State private var sharing = false
    @State private var toast: LibraryShareSheet.Done?
    @State private var toastCount = 0
    @State private var editing: SharedEditing?
    @State private var discarding = false
    /// This page's seat in the file's live room (#5721), and the live text a reading page draws, a few times a second.
    @State private var live: LiveEditing?
    @State private var drawn: String?
    /// The text as it is written is open while live, to type in (`focuses`) or to follow someone in.
    @State private var written = false
    @State private var focuses = true
    /// On the iPhone that shared it: the shared version isn't the computer's file any more.
    @State private var differs = false

    /// The copy this page draws from: a file shared with you, or the shared version of one shared from here.
    private var copy: SharedCopy? { shared?.copy(entry) }
    private var own: SharedCopy? { entry.isShared ? nil : copy }
    private var shownURL: URL? { copy == nil ? url : shared?.url(entry) }
    /// What is on disk changes under the same name, so this is part of what the page is drawn from.
    private var version: String { copy.map { "\($0.id) \($0.keptAt) \($0.size)" } ?? "" }
    private var check: CopyCheck? { copy.flatMap { edits?.results[$0.id] } }
    private var held: Bool { entry.isShared && copy.map { edits?.isHeld($0.id) == true } == true }
    private var mayEdit: Bool {
        guard entry.isShared, edits != nil, cloud?.signedIn == true, let copy else { return false }
        return SharedEdits.canEdit(copy)
    }

    /// Editing together: someone who can edit writes there, and whoever views or shared it from here watches. The file on
    /// the computer is the owner's, so this iPhone doesn't write to it.
    private var target: LiveTarget? {
        guard edits?.live != nil, cloud?.signedIn == true, shownURL != nil, !held, Int(copy?.size ?? entry.size) <= SharedEdits.maxEdit else { return nil }
        if entry.isShared {
            return copy.flatMap { SharedEdits.editable($0.name, kind: $0.kind) ? LiveTarget(id: $0.id, key: $0.key, writes: mayEdit) : nil }
        }
        guard let record = cloud?.shareRecords[entry.id], SharedEdits.editable(entry.fileName, kind: entry.kind) else { return nil }
        return LiveTarget(id: record.id, key: record.key, writes: false)
    }
    private var together: LiveEditing? { live?.on == true ? live : nil }
    private var typing: (any SharedTyping)? { editing ?? (written ? together : nil) }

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
                VStack(spacing: 0) {
                    if let together { LiveFaces(live: together) { follow($0) } }
                    banner
                    ZStack {
                        if let typing {
                            SharedEditor(typing: typing, live: together, focuses: editing != nil || focuses, style: editorStyle)
                            if let together { LiveFollowBar(live: together) }
                        } else if let content {
                            view(now(content))
                        } else {
                            ProgressView().accessibilityLabel("Opening")
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 0) {
                        Text(entry.displayTitle).font(.headline).foregroundStyle(palette.ink).lineLimit(1)
                        Text(line)
                            .font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1)
                            .accessibilityIdentifier("library.item.line")
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                }
                ToolbarItem(placement: .topBarLeading) {
                    if typing == nil { Button("Done") { dismiss() }.accessibilityIdentifier("library.item.done") }
                }
                actions
            }
        }
        .task(id: version) {
            content = await load()
            differs = await differsFromComputers()
        }
        .task(id: mayEdit) { await lookForChanges() }
        // Can edit was taken away: what is typed is kept here, and the page says so.
        .onChange(of: mayEdit) { _, may in if !may { finish() } }
        .onChange(of: phase) { _, now in
            if now == .background {
                editing?.flush()
                live?.away()
            } else if now == .active { live?.back() }
        }
        .onChange(of: target, initial: true) { _, now in join(now) }
        .task(id: together != nil) { await draw() }
        // Said once as people come and go, never for each letter.
        .onChange(of: together.map { liveLine($0) }) { _, now in if let now { UIAccessibility.post(notification: .announcement, argument: now) } }
        .onDisappear {
            finish()
            join(nil)
        }
        .onChange(of: edits?.arrival) { _, a in
            // Watched live, it is on screen as it happens.
            if together == nil, a?.copy.own == entry.id, let done = LibraryScreen.arrived(a, entries: [entry], edits: edits) { show(done) }
        }
        .alert("Remove changes you haven’t sent?", isPresented: $discarding) {
            Button("Remove", role: .destructive) { forget() }
            Button("Keep", role: .cancel) {}
        } message: {
            Text("Your changes to “\(entry.displayTitle)” are only on this phone.")
        }
        .sheet(isPresented: $sharing) {
            if let cloud {
                LibraryShareSheet(entry: entry, url: url, cloud: cloud) { show($0) }.environment(\.palette, palette)
            }
        }
        .overlay(alignment: .bottom) {
            if let toast {
                LibraryToast(text: toast.text, undo: undoToast)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: toastCount)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: toast == nil)
    }

    /// Each is an item of its own: inside one item's stack, a button beside the faces took no taps.
    @ToolbarContentBuilder private var actions: some ToolbarContent {
        if typing != nil {
            if let together, together.target.writes {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { together.undo() } label: { Label("Undo", systemImage: "arrow.uturn.backward") }
                        .labelStyle(.iconOnly).disabled(!together.canUndo).accessibilityIdentifier("library.live.undo")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { together.redo() } label: { Label("Redo", systemImage: "arrow.uturn.forward") }
                        .labelStyle(.iconOnly).disabled(!together.canRedo).accessibilityIdentifier("library.live.redo")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { finish() } label: { Text("Done").fontWeight(.semibold) }.accessibilityIdentifier("library.edit.done")
            }
        } else if entry.isShared {
            // As on the desktop (#4728): no Share of the copy; the share itself is a tap away.
            if mayEdit {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { startEditing() } label: { Label("Edit", systemImage: "pencil") }
                        .labelStyle(.iconOnly).accessibilityIdentifier("library.item.edit")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if let web = shared?.web(entry) {
                        Button { openURL(web) } label: { Label("View on the web", systemImage: "safari") }
                            .accessibilityIdentifier("library.item.web-link")
                    }
                    Button(role: .destructive) {
                        if let copy, together == nil, edits?.isUnsent(copy.id) == true { discarding = true } else { forget() }
                    } label: { Label("Remove from Library", systemImage: "trash") }
                        .accessibilityIdentifier("library.item.remove")
                } label: { Label("More", systemImage: "ellipsis.circle") }
                    .accessibilityIdentifier("library.item.more")
            }
        } else if let url, !entry.thumbOnly {
            if let cloud, let people = cloud.shareRecords[entry.id]?.people, !people.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    ShareFaces(people: people, ring: palette.paper).contentShape(Rectangle()).onTapGesture { openShare() }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Shared with \(people.map(\.displayName).formatted(.list(type: .and)))")
                        .accessibilityAddTraits(.isButton)
                        .accessibilityIdentifier("library.item.faces")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if cloud != nil {
                    Button { openShare() } label: { Label("Share", systemImage: "square.and.arrow.up") }
                        .labelStyle(.iconOnly)
                        .accessibilityIdentifier("library.item.share")
                } else {
                    ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
                        .accessibilityIdentifier("library.item.share")
                }
            }
        }
    }

    private func openShare() {
        toast = nil
        sharing = true
    }

    // MARK: Changing it (#5733)

    @ViewBuilder private var banner: some View {
        if held {
            SharedHeldBanner(check: check, url: shownURL) { choose($0) }
        } else if own != nil, differs || check == .conflict {
            SharedOwnBanner(computer: entry.device, conflict: check == .conflict, choose: { choose($0) }, useComputers: { useComputers() })
        }
    }

    private var editorStyle: SharedEditor.Style {
        let name = entry.fileName.lowercased()
        if name.hasSuffix(".md") || name.hasSuffix(".markdown") { return .markdown }
        return name.hasSuffix(".txt") ? .plain : .code
    }

    /// The line under the file's name.
    private var line: String {
        if let together, entry.isShared || !together.people.isEmpty { return liveLine(together) }
        return entry.isShared ? sharedCheckLine(check, held: held, canEdit: mayEdit) ?? LibraryScreen.sharedWords : entry.device
    }

    // MARK: Writing together (#5721)

    /// Takes a seat in the file's room, or gives this one up.
    private func join(_ target: LiveTarget?) {
        live?.leave()
        live = nil
        guard let target, let edits else { return }
        let seat = LiveEditing(target: target, edits: edits) {
            guard let url = shownURL else { return nil }
            return await Task.detached { (try? Data(contentsOf: url)).map { String(decoding: $0, as: UTF8.self) } }.value
        }
        seat.event = { [weak seat] e in if let seat { heard(e, seat) } }
        live = seat
        seat.join()
    }

    private func heard(_ e: LiveEditing.Event, _ seat: LiveEditing) {
        switch e {
        case .joined:
            // Can edit was just taken away: that editor closes by itself.
            guard seat.target.writes, let editor = editing else { return }
            seat.takeOver(editor)
            focuses = true
            written = true
            editing = nil
        case .over(let lost):
            // Typing goes on in the ordinary editor, from the copy the room left.
            if written, seat.target.writes, let edits {
                editing = SharedEditing(id: seat.target.id, edits: edits, selection: seat.selection)
                editing?.typed(seat.text, selection: seat.selection, composing: false)
            }
            written = false
            // The role may be what changed.
            if !lost, entry.isShared { Task { await edits?.sync(seat.target.id) } }
        case .conflict:
            show(LibraryShareSheet.Done(text: String(localized: "A version saved elsewhere changed the same lines. This text was kept, and the other version is kept in Nekko Cloud for 30 days."), stays: true))
        }
    }

    /// Carets are in the text as it is written, so following someone opens that.
    private func follow(_ who: String?) {
        if who != nil, !written {
            focuses = false
            written = true
        }
        live?.follow(who)
    }

    /// A long file is slow to draw for every letter.
    private func draw() async {
        drawn = together?.text
        while !Task.isCancelled, let together {
            if !TextMerge.same(together.text, drawn ?? "") { drawn = together.text }
            try? await Task.sleep(for: .milliseconds(250))
        }
        drawn = nil
    }

    private func now(_ content: Content) -> Content {
        guard together != nil, let drawn else { return content }
        switch content {
        case .markdown: return .markdown(PreviewWindow.shown(drawn))
        case .text: return .text(PreviewWindow.shown(drawn))
        case .diagram: return .diagram(PreviewWindow.shown(drawn))
        default: return content
        }
    }

    private func startEditing() {
        guard let edits, let copy else { return }
        guard copy.size <= SharedEdits.maxEdit else {
            show(LibraryShareSheet.Done(text: String(localized: "This file is too long to edit on a phone. Edit it on a computer.")))
            return
        }
        toast = nil
        if together != nil {
            focuses = true
            written = true
        } else { editing = SharedEditing(id: copy.id, edits: edits) }
    }

    private func finish() {
        editing?.close()
        editing = nil
        guard written else { return }
        written = false
        live?.follow(nil)
        live?.save()
    }

    private func forget() {
        shared?.remove(entry)
        dismiss()
    }

    /// What others saved, while the page is open: a file shared with you, or one shared from here.
    private func lookForChanges() async {
        guard let edits else { return }
        if entry.isShared, let id = copy?.id { await edits.look(id) }
        while !Task.isCancelled {
            try? await Task.sleep(for: SharedEdits.lookEvery)
            guard !Task.isCancelled else { return }
            guard phase == .active else { continue }
            if mayEdit, let id = copy?.id {
                await edits.look(id, every: SharedEdits.lookEvery)
            } else if !entry.isShared, let cloud, cloud.shareRecords[entry.id] != nil {
                await cloud.refreshShares()
            }
        }
    }

    private func choose(_ which: KeepVersion) {
        guard let edits, let copy else { return }
        Task {
            if own != nil {
                await cloud?.chooseShared(entry, url: url, which)
                return
            }
            let mine = edits.text(copy.id)
            let result = await edits.sync(copy.id, choose: which)
            if which == .theirs, result == .current, let mine {
                show(LibraryShareSheet.Done(text: String(localized: "You have their version now."), undo: { edits.replace(copy.id, mine); return true },
                                            undone: String(localized: "Your version is back.")))
            }
        }
    }

    private func useComputers() {
        guard let cloud else { return }
        Task {
            let everyone = cloud.shareRecords[entry.id] != nil
            guard let undo = await cloud.useComputersFile(entry, url: url) else { return }
            show(LibraryShareSheet.Done(text: everyone ? String(localized: "Everyone has the computer’s file now.") : String(localized: "This is the computer’s file now."),
                                        undo: { undo(); return true }, undone: String(localized: "Their edits are back.")))
        }
    }

    private func differsFromComputers() async -> Bool {
        guard own != nil, let shared = shownURL, let url else { return false }
        return await Task.detached {
            guard let a = try? Data(contentsOf: shared), let b = try? Data(contentsOf: url) else { return false }
            return a != b && !TextMerge.same(TextMerge.lf(String(decoding: a, as: UTF8.self)), TextMerge.lf(String(decoding: b, as: UTF8.self)))
        }.value
    }

    /// What Share did. A line with Undo stays longer: it is the only way back on this page.
    private func show(_ done: LibraryShareSheet.Done) {
        toast = done
        toastCount += 1
        let mine = toastCount
        UIAccessibility.post(notification: .announcement, argument: done.text)
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(done.undo != nil || done.stays ? 8 : 4))
            if mine == toastCount { toast = nil }
        }
    }

    private var undoToast: (() -> Void)? {
        guard let done = toast, let undo = done.undo else { return nil }
        return { Task { await take(back: undo, undone: done.undone) } }
    }

    private func take(back undo: @escaping @MainActor () async -> Bool, undone: String) async {
        if await undo() {
            show(LibraryShareSheet.Done(text: undone))
        } else {
            show(LibraryShareSheet.Done(text: String(localized: "Couldn’t reach Nekko Cloud. Check the connection and try again."), undo: undo, undone: undone))
        }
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
            // While others type, a page is loaded again for each stored version, not each pause.
            LibraryPageView(html: html).id(together == nil ? version : copy.map { "\($0.id) \($0.revision)" } ?? version).ignoresSafeArea(edges: .bottom)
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
        let viewer = LibraryViewer.choose(kind: entry.kind, fileName: entry.fileName, thumbOnly: entry.thumbOnly, kept: shownURL != nil)
        switch viewer {
        case .thumbnailOnly: return .thumbnailOnly
        case .missing: return .missing
        default: break
        }
        guard let url = shownURL else { return .missing }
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

// MARK: The welcome's pictures

/// Rises 8px in after `delay`, once; Reduce Motion keeps only the fade.
private struct Arrive: ViewModifier {
    var delay: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .offset(y: shown || reduceMotion ? 0 : 8)
            .onAppear { withAnimation(.easeOut(duration: 0.26).delay(reduceMotion ? 0 : delay)) { shown = true } }
    }
}

/// What Library does, drawn: what agents make leaves a computer, passes through Nekko Cloud (sealed, with Nekko
/// peeking over) and settles on this iPhone. Plays once on arrival, then rests; tapping Nekko makes it smile.
private struct LibraryHero: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false
    @State private var travel: CGFloat = 0
    @State private var blink = false
    @State private var happy = false

    /// Each artifact's top-left at the computer, over the cloud and on the phone, in the 264 x 172 picture.
    static let routes: [(CGPoint, CGPoint, CGPoint)] = [
        (CGPoint(x: 34, y: 118), CGPoint(x: 100, y: 30), CGPoint(x: 202, y: 118)),
        (CGPoint(x: 38, y: 122), CGPoint(x: 118, y: 24), CGPoint(x: 206, y: 126)),
        (CGPoint(x: 42, y: 116), CGPoint(x: 138, y: 26), CGPoint(x: 208, y: 134)),
        (CGPoint(x: 46, y: 120), CGPoint(x: 156, y: 32), CGPoint(x: 202, y: 140)),
    ]

    var body: some View {
        ZStack(alignment: .topLeading) {
            // Fades to clear inside its own frame, so the glow has no edge.
            EllipticalGradient(colors: [palette.accent.opacity(0.24), .clear], center: UnitPoint(x: 0.5, y: 0.48),
                               endRadiusFraction: 0.5)
                .frame(width: 264, height: 172)
                .opacity(shown ? 1 : 0)
            Canvas { ctx, _ in
                var trail = Path()
                trail.move(to: CGPoint(x: 52, y: 118))
                trail.addCurve(to: CGPoint(x: 132, y: 54), control1: CGPoint(x: 72, y: 60), control2: CGPoint(x: 112, y: 46))
                trail.addCurve(to: CGPoint(x: 214, y: 110), control1: CGPoint(x: 152, y: 62), control2: CGPoint(x: 196, y: 68))
                ctx.stroke(trail, with: .color(palette.accent.opacity(0.45)), style: StrokeStyle(lineWidth: 1.5, dash: [2, 5]))
                let line = GraphicsContext.Shading.color(palette.inkSoft)
                ctx.stroke(Path(roundedRect: CGRect(x: 18, y: 112, width: 58, height: 38), cornerRadius: 4), with: line, lineWidth: 1.5)
                var base = Path()
                base.addLines([CGPoint(x: 10, y: 156), CGPoint(x: 84, y: 156), CGPoint(x: 78, y: 150), CGPoint(x: 16, y: 150)])
                base.closeSubpath()
                ctx.stroke(base, with: line, lineWidth: 1.5)
                ctx.stroke(Path(roundedRect: CGRect(x: 196, y: 102, width: 36, height: 62), cornerRadius: 7), with: line, lineWidth: 1.5)
                ctx.fill(Path(roundedRect: CGRect(x: 208, y: 106, width: 12, height: 3), cornerRadius: 1.5), with: line)
            }
            .frame(width: 264, height: 172)
            .opacity(shown ? 1 : 0)
            cloud.opacity(shown ? 1 : 0).offset(y: shown || reduceMotion ? 0 : 8)
            ForEach(Self.routes.indices, id: \.self) { i in
                LibraryChip(index: i)
                    .modifier(ArcTravel(travel: travel, index: i, route: Self.routes[i]))
            }
            Button {
                happy = true
                Task { try? await Task.sleep(for: .milliseconds(1200)); happy = false }
            } label: {
                PixelCat(happy: happy, blink: blink).frame(width: 35, height: 35)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Make Nekko smile")
            .offset(x: 112, y: 12)
            .opacity(shown ? 1 : 0).offset(y: shown || reduceMotion ? 0 : 8)
            .animation(.easeOut(duration: 0.26).delay(reduceMotion ? 0 : 0.2), value: shown)
        }
        .frame(width: 264, height: 172)
        .task {
            guard !shown else { return }
            if reduceMotion {
                withAnimation(.easeOut(duration: 0.2)) { shown = true }
                travel = 1
                return
            }
            withAnimation(.easeOut(duration: 0.26)) { shown = true }
            withAnimation(.linear(duration: ArcTravel.total).delay(0.38)) { travel = 1 }
            try? await Task.sleep(for: .milliseconds(1700))
            blink = true
            try? await Task.sleep(for: .milliseconds(160))
            blink = false
        }
    }

    /// Nekko Cloud, sealed: the union of a few circles, outlined, with a small plum lock.
    private var cloud: some View {
        Canvas { ctx, _ in
            let parts = [Path(roundedRect: CGRect(x: 94, y: 58, width: 72, height: 24), cornerRadius: 12),
                         Path(ellipseIn: CGRect(x: 98, y: 42, width: 28, height: 28)),
                         Path(ellipseIn: CGRect(x: 114, y: 26, width: 40, height: 40)),
                         Path(ellipseIn: CGRect(x: 144, y: 46, width: 24, height: 24))]
            // Stroke every part twice as wide, then fill them all: only the union's outline stays.
            for p in parts { ctx.stroke(p, with: .color(palette.inkSoft), lineWidth: 3) }
            for p in parts { ctx.fill(p, with: .color(palette.surface2)) }
            ctx.fill(Path(roundedRect: CGRect(x: 152, y: 64, width: 12, height: 9), cornerRadius: 2), with: .color(palette.accent))
            var shackle = Path()
            shackle.addArc(center: CGPoint(x: 158, y: 64), radius: 3.5, startAngle: .degrees(180), endAngle: .degrees(360), clockwise: false)
            ctx.stroke(shackle, with: .color(palette.accent), lineWidth: 1.6)
        }
        .frame(width: 264, height: 172)
        .accessibilityHidden(true)
    }
}

/// Moves one artifact along its arc. `travel` runs 0 to 1 for the whole flight; each artifact leaves 140ms after
/// the one before and flies 1.1s, eased out.
private struct ArcTravel: ViewModifier, Animatable {
    static let flight = 1.1, stagger = 0.14
    static let total = flight + stagger * 3
    var travel: CGFloat
    let index: Int
    let route: (CGPoint, CGPoint, CGPoint)

    nonisolated var animatableData: CGFloat {
        get { travel }
        set { travel = newValue }
    }

    func body(content: Content) -> some View {
        let raw = min(max((travel * Self.total - Double(index) * Self.stagger) / Self.flight, 0), 1)
        let p = 1 - pow(1 - raw, 3)
        let (s, m, e) = route
        // A quadratic curve through the mid point at p = 0.5.
        let c = CGPoint(x: 2 * m.x - (s.x + e.x) / 2, y: 2 * m.y - (s.y + e.y) / 2)
        let x = (1 - p) * (1 - p) * s.x + 2 * (1 - p) * p * c.x + p * p * e.x
        let y = (1 - p) * (1 - p) * s.y + 2 * (1 - p) * p * c.y + p * p * e.y
        let scale = p < 0.5 ? 0.6 + 0.8 * p : 1 - 0.4 * (p - 0.5)
        return content
            .scaleEffect(scale)
            .opacity(raw <= 0 ? 0 : min(raw / 0.15, 1))
            .offset(x: x, y: y)
    }
}

/// One thing an agent made: a document, a page, a diagram, an image.
private struct LibraryChip: View {
    let index: Int
    @Environment(\.palette) private var palette

    var body: some View {
        let tint = [palette.accent, palette.info, palette.success, palette.warning][index]
        Canvas { ctx, _ in
            let ink = GraphicsContext.Shading.color(palette.ink)
            switch index {
            case 0:
                for (y, w) in [(8.0, 12.0), (12, 12), (16, 8)] {
                    ctx.stroke(Path { $0.move(to: CGPoint(x: 5, y: y)); $0.addLine(to: CGPoint(x: 5 + w, y: y)) }, with: ink, lineWidth: 1.4)
                }
            case 1:
                ctx.stroke(Path(ellipseIn: CGRect(x: 5, y: 7, width: 12, height: 12)), with: ink, lineWidth: 1.4)
                ctx.stroke(Path { $0.move(to: CGPoint(x: 5, y: 13)); $0.addLine(to: CGPoint(x: 17, y: 13)) }, with: ink, lineWidth: 1)
            case 2:
                ctx.stroke(Path { $0.addLines([CGPoint(x: 6, y: 8), CGPoint(x: 11, y: 19), CGPoint(x: 16, y: 8)]) }, with: ink, lineWidth: 1.2)
                for p in [CGPoint(x: 6, y: 8), CGPoint(x: 16, y: 8), CGPoint(x: 11, y: 19)] {
                    ctx.fill(Path(ellipseIn: CGRect(x: p.x - 2, y: p.y - 2, width: 4, height: 4)), with: ink)
                }
            default:
                ctx.fill(Path { $0.addLines([CGPoint(x: 4, y: 20), CGPoint(x: 9, y: 14), CGPoint(x: 13, y: 18), CGPoint(x: 16, y: 15), CGPoint(x: 19, y: 20)]) }, with: ink)
                ctx.fill(Path(ellipseIn: CGRect(x: 12.8, y: 5.8, width: 4.4, height: 4.4)), with: ink)
            }
        }
        .frame(width: 22, height: 26)
        .background(tint.opacity(0.3), in: RoundedRectangle(cornerRadius: 4))
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 4))
        .accessibilityHidden(true)
    }
}

/// The welcome's line glyphs, drawn in the foreground style on a 20 grid.
struct WelcomeGlyph: View {
    enum Kind { case computer, lock, phone, server }
    let kind: Kind

    var body: some View {
        Canvas { ctx, size in
            ctx.scaleBy(x: size.width / 20, y: size.height / 20)
            var p = Path()
            switch kind {
            case .computer:
                p.addRoundedRect(in: CGRect(x: 2, y: 4, width: 16, height: 10), cornerSize: CGSize(width: 2, height: 2))
                p.move(to: CGPoint(x: 7, y: 17)); p.addLine(to: CGPoint(x: 13, y: 17))
            case .lock:
                p.addRoundedRect(in: CGRect(x: 4, y: 9, width: 12, height: 8), cornerSize: CGSize(width: 2, height: 2))
                p.move(to: CGPoint(x: 7, y: 9)); p.addLine(to: CGPoint(x: 7, y: 6))
                p.addArc(center: CGPoint(x: 10, y: 6), radius: 3, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
                p.addLine(to: CGPoint(x: 13, y: 9))
            case .phone:
                p.addRoundedRect(in: CGRect(x: 6, y: 2, width: 8, height: 16), cornerSize: CGSize(width: 2, height: 2))
                p.move(to: CGPoint(x: 9, y: 15)); p.addLine(to: CGPoint(x: 11, y: 15))
            case .server:
                p.addRoundedRect(in: CGRect(x: 2.5, y: 2.5, width: 15, height: 6.5), cornerSize: CGSize(width: 2, height: 2))
                p.addRoundedRect(in: CGRect(x: 2.5, y: 11, width: 15, height: 6.5), cornerSize: CGSize(width: 2, height: 2))
                ctx.fill(Path(ellipseIn: CGRect(x: 5.5, y: 4.8, width: 2, height: 2)), with: .foreground)
                ctx.fill(Path(ellipseIn: CGRect(x: 5.5, y: 13.3, width: 2, height: 2)), with: .foreground)
            }
            ctx.stroke(p, with: .foreground, lineWidth: 1.5)
        }
        .accessibilityHidden(true)
    }
}
