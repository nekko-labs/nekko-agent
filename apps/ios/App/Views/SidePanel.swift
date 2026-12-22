import NekkoKit
import NekkoProtocol
import SwiftUI

/// The glass side panel's state (#4273): how far open it is, and what the
/// chat list it opened over offers (search, feedback, New chat).
@Observable @MainActor
final class SidePanel {
    /// How near the left edge a drag must start to be the host's own.
    static let edge: CGFloat = 24
    /// 0 closed, 1 open; between while a finger drags it.
    var progress: CGFloat = 0
    /// The panel's width on this screen, set by its host.
    @ObservationIgnored var width: CGFloat = 320
    /// The chat list's own actions, handed over as the panel opens.
    var search: (() -> Void)?
    var feedback: (() -> Void)?
    var newChat: (() -> Void)?
    /// Drag progress can reach either endpoint before the gesture settles.
    private var settledOpen = false

    /// The chat list hands over its actions as it appears, so the edge swipe offers them too.
    func offer(search: (() -> Void)?, feedback: (() -> Void)?, newChat: (() -> Void)?) {
        self.search = search
        self.feedback = feedback
        self.newChat = newChat
    }

    func settle(open: Bool, reduceMotion: Bool = UIAccessibility.isReduceMotionEnabled, haptic: Bool = true) {
        // Critically damped: it follows through from the finger and never overshoots.
        let curve: Animation = reduceMotion ? .easeOut(duration: open ? 0.2 : 0.15)
            : .spring(response: open ? 0.42 : 0.32, dampingFraction: 1)
        withAnimation(curve) { progress = open ? 1 : 0 }
        if open && haptic && !settledOpen { UISelectionFeedbackGenerator().selectionChanged() }
        settledOpen = open
    }
}

/// Hosts the side panel over the phone's screens: the screens slide aside and
/// dim, and the glass fades in over them, following a finger from the left edge.
struct SidePanelHost<Content: View>: View {
    /// Open a destination from the panel; nil goes back to the chat list.
    var go: (Route?) -> Void
    /// The edge swipe opens it only on the chat list, where Back is not the gesture.
    var edgeSwipe: Bool
    @ViewBuilder var content: Content
    @State private var panel = SidePanel()
    /// Where a drag started from, as progress.
    @State private var dragFrom: CGFloat?
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.palette) private var palette

    var body: some View {
        GeometryReader { geo in
            let width = min(geo.size.width * 0.82, 340)
            let p = panel.progress
            ZStack(alignment: .topLeading) {
                content
                    .offset(x: reduceMotion ? 0 : 64 * p)
                    // Behind the glass the screen turns to soft colour, unreadable and not distracting (v2 design).
                    .blur(radius: reduceMotion ? 0 : 14 * p)
                    .saturation(1 + 0.6 * p)
                    .overlay { palette.paper.opacity(0.3 * p).ignoresSafeArea().allowsHitTesting(false) }
                    .allowsHitTesting(p == 0)
                    .accessibilityHidden(p > 0)
                    .environment(panel)
                if p > 0 {
                    SidePanelGlass()
                        .opacity(p)
                        .ignoresSafeArea()
                        .accessibilityHidden(true)
                    // Tapping beside the panel closes it.
                    HStack(spacing: 0) {
                        Color.clear.frame(width: width)
                        Button { panel.settle(open: false) } label: { Color.clear.contentShape(Rectangle()) }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Close menu")
                            .accessibilityIdentifier("panel.close")
                    }
                    .ignoresSafeArea()
                    SidePanelView(panel: panel, go: { r in go(r); panel.settle(open: false) })
                        .frame(width: width)
                        .opacity(Double(min(1, p * 1.4)))
                        .offset(x: reduceMotion ? 0 : -40 * (1 - p))
                        .accessibilityAddTraits(.isModal)
                        .accessibilityAction(.escape) { panel.settle(open: false) }
                }
            }
            // Closed, only a drag from the left edge opens it. A gesture rather than an edge view,
            // which the accessibility audit reads as an unlabelled element.
            .simultaneousGesture(p > 0 || edgeSwipe ? drag(width: width, fromEdge: p == 0) : nil)
            .environment(panel)
            .onChange(of: width, initial: true) { _, w in panel.width = w }
        }
    }

    /// Opens from the edge or closes from anywhere, with the finger, then settles by where it was flung.
    private func drag(width: CGFloat, fromEdge: Bool) -> some Gesture {
        DragGesture(minimumDistance: 12, coordinateSpace: .global)
            .onChanged { v in
                let from = dragFrom ?? panel.progress
                if dragFrom == nil {
                    if fromEdge && v.startLocation.x > SidePanel.edge { return }
                    // A vertical drag is the panel's scroll, not a close.
                    guard abs(v.translation.width) > abs(v.translation.height) else { return }
                    dragFrom = from
                }
                panel.progress = min(1, max(0, from + v.translation.width / width))
            }
            .onEnded { v in
                guard let from = dragFrom else { return }
                dragFrom = nil
                let flung = min(1, max(0, from + v.predictedEndTranslation.width / width))
                panel.settle(open: flung > 0.5, reduceMotion: reduceMotion)
            }
    }
}

/// The frosted surface: one even tint of the theme's paper over the blurred screen, edge to
/// edge, with a faint glow of the accent. No sideways fade: Philip saw its edge as a vertical line
/// (2026-12-07); the whole screen behind reads as soft colour instead.
struct SidePanelGlass: View {
    @Environment(\.palette) private var palette

    var body: some View {
        ZStack(alignment: .topLeading) {
            Rectangle().fill(.ultraThinMaterial)
            palette.paper.opacity(0.45)
            Circle().fill(palette.accent).opacity(0.16).frame(width: 280, height: 280).blur(radius: 80).offset(x: 60, y: 140)
        }
    }
}

/// What the panel holds: search and New, the big destinations, Extras, where
/// the chats come from, recent chats, and the account with Settings.
struct SidePanelView: View {
    let panel: SidePanel
    var go: (Route?) -> Void
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(PhoneChats.self) private var phone
    @Environment(CloudSync.self) private var cloud
    @Environment(ConnectorsModel.self) private var connectors
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @AppStorage("sidePanel.more") private var moreOpen = false
    @AppStorage("sidePanel.code") private var codeOpen = false
    @State private var accountOpen = false
    /// Chats shown: 10, and 10 more for each Show more (back to 10 when the panel closes).
    @State private var chatCount = 10

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            top.padding(.trailing, 20)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    // The agents (the chat list) wear the pixel Nekko, as the desktop's Agents rail item does.
                    big("Agents", mark: PixelCat(happy: false, shocked: false, blink: false), 0, selected: true, id: "panel.chats") { go(nil) }
                    big("Library", mark: Image("nav-library").resizable().scaledToFit(), 1, id: "panel.library") { go(.library) }
                    // The computer's own to-dos and notes (#5368), the desktop Next up panel's compass.
                    if UIDevice.current.userInterfaceIdiom != .phone {
                        big("Next up", mark: Image(systemName: "safari").resizable().scaledToFit().foregroundStyle(palette.accent), 2,
                            id: "panel.nextUp") { go(.nextUp) }
                    }
                    big("Code", mark: Image("nav-code").resizable().scaledToFit(), 3, id: "panel.code") {
                        codeOpen.toggle()
                    }
                    .accessibilityValue(codeOpen ? String(localized: "Expanded") : String(localized: "Collapsed"))
                    group(open: codeOpen) { code }
                    // Kitts (the bots that replace Automations) get a big row here when they ship (design v3).
                    big("Extras", mark: Image("nav-more").resizable().scaledToFit(), 4, id: "panel.more") {
                        moreOpen.toggle()
                    }
                    .accessibilityValue(moreOpen ? String(localized: "Expanded") : String(localized: "Collapsed"))
                    group(open: moreOpen) { more }
                    // Show chats from is in the agents page's filter menu now (2026-12-07).
                    if !recent.isEmpty { recentGroup }
                }
                // On the values: a change to @AppStorage does not carry withAnimation's curve.
                .animation(groupCurve, value: codeOpen)
                .animation(groupCurve, value: moreOpen)
                .padding(.top, 20)
                .padding(.bottom, 20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollIndicators(.hidden)
            .mask(LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.9),
                                         .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
            foot.padding(.trailing, 20)
        }
        .padding(.leading, 20)
        .padding(.top, 8)
        .foregroundStyle(palette.ink)
    }

    /// The curve a group opens and closes with: the account row's critically damped spring. Reduce Motion: none, its rows fade.
    private var groupCurve: Animation? {
        reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 1)
    }

    /// A group of rows (Code, Extras), indented to the head's title. The whole section unrolls from under its
    /// head and rolls back up: its rows are always there, and only the height showing them changes.
    private func group<Rows: View>(open: Bool, @ViewBuilder rows: () -> Rows) -> some View {
        VStack(alignment: .leading, spacing: 0) { rows() }
            .padding(.leading, 40)
            .fixedSize(horizontal: false, vertical: true)
            .opacity(reduceMotion && !open ? 0 : 1)
            .animation(reduceMotion ? .easeOut(duration: 0.15) : groupCurve, value: open)
            .frame(height: open ? nil : 0, alignment: .top)
            .clipped()
            .allowsHitTesting(open)
            .accessibilityHidden(!open)
    }

    /// Search the chats, and New chat.
    private var top: some View {
        HStack(spacing: 8) {
            if let search = panel.search {
                Button { act(search) } label: {
                    Label { Text("Search") } icon: { Image("glyph-search").resizable().frame(width: 18, height: 18) }
                        .font(.body).foregroundStyle(palette.inkFaint)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .padding(.horizontal, 16)
                        .background(palette.ink.opacity(0.07), in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chats.menu.search")
            } else {
                Spacer()
            }
            if let newChat = panel.newChat {
                Button { act(newChat) } label: {
                    // The desktop's New: a plus.
                    Image("glyph-plus").resizable().frame(width: 20, height: 20).foregroundStyle(palette.ink)
                        .frame(width: 44, height: 44)
                        .background(palette.ink.opacity(0.07), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("New chat")
                .accessibilityIdentifier("panel.new")
            }
        }
    }

    /// A destination you go to often, large like a title.
    private func big(_ title: LocalizedStringKey, mark: some View, _ index: Int, selected: Bool = false, id: String,
                     action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 16) {
                // The desktop rail's colourful marks, Gentleface where it has them (ASSETS.md).
                mark.frame(width: 26, height: 26).frame(width: 28)
                Text(title).font(.title2.weight(.semibold))
            }
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(PanelPress())
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(id)
        .modifier(Arrive(index: index, progress: panel.progress))
    }

    private func row(_ title: LocalizedStringKey, _ icon: String, detail: String? = nil, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(icon).resizable().scaledToFit().frame(width: 22, height: 22).frame(width: 24)
                Text(title).font(.body)
                Spacer(minLength: 8)
                if let detail { Text(detail).font(.caption).foregroundStyle(palette.inkFaint).lineLimit(1) }
            }
            .padding(.leading, 4)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PanelPress())
        // The title alone is the label (tests and Voice Control match it); the detail is its value.
        .accessibilityLabel(title)
        .accessibilityValue(detail ?? "")
        .accessibilityIdentifier(id)
    }

    /// Code: the git provider's pull requests, the automations, the logs, the files.
    @ViewBuilder private var code: some View {
        row("Git", "nav-git", detail: connectors.gitProvider?.label, id: "chats.menu.pullRequests") { go(.pullRequests) }
        // Kitts take this row's place when they ship (nekko-designs/iphone-glass-side-panel-design-v3.html).
        row("Automations", "nav-automations", id: "panel.automations") { go(.automations) }
        row("Logs", "nav-logs", id: "computer.logs") { go(.logs) }
        row("Files", "nav-files", id: "computer.files") { go(.files) }
    }

    @ViewBuilder private var more: some View {
        row("Computers", "nav-computers", detail: computersDetail, id: "panel.computers") { go(.computers) }
        if phone.available {
            row("Models on this iPhone", "nav-models", id: "panel.phoneModels") { go(.phoneModels) }
        }
        row("Connectors", "nav-connectors", detail: connectors.gitProvider?.label, id: "panel.connectors") { go(.connectors) }
        if let feedback = panel.feedback {
            row("Send feedback", "nav-feedback", id: "computer.feedback") { act(feedback) }
        }
    }

    private var computersDetail: String? {
        guard store.computers.count > 1 else { return nil }
        let online = store.computers.filter { store.state(of: $0.id) == .online }.count
        return String(localized: "\(online) online")
    }

    // MARK: Show chats from

    private var places: [ChatPlace] { ChatPlace.all(store: store, phone: phone) }

    /// The filter as the list applies it: a forgotten computer's falls back to every computer.
    private var filter: String? {
        app.prefs.chatsFilter.flatMap { id in places.contains { $0.id == id } ? id : nil }
    }

    // MARK: Recent

    /// Every chat from where the list shows, most recently active first.
    private var recent: [SessionSummary] {
        let onPhone = filter == nil || filter == PhoneProviders.computerId
        let computers = filter == PhoneProviders.computerId ? [] : store.chats(on: filter)
        return (computers + (onPhone ? phone.summaries : [])).sorted { $0.updatedAt > $1.updatedAt }
    }

    private var activity: [String: Activity] {
        store.activity(on: filter == PhoneProviders.computerId ? nil : filter).merging(phone.activity) { a, _ in a }
    }

    private var recentGroup: some View {
        VStack(alignment: .leading, spacing: 0) {
            heading("Agents")
            let shown = Array(recent.prefix(chatCount))
            // The glyph column is there only while a chat shown is working or needs you; otherwise titles align with the heading.
            let glyphs = shown.contains { activity[$0.id] != nil }
            ForEach(shown, id: \.id) { s in
                Button { go(.chat(s.id)) } label: {
                    HStack(spacing: 10) {
                        if glyphs { ZStack { if let a = activity[s.id] { ChatStatusIcon(activity: a) } }.frame(width: 16) }
                        Text(s.title.isEmpty ? String(localized: "Untitled chat") : s.title).font(.body).lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 40)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PanelPress())
                .accessibilityIdentifier("panel.recent")
            }
            if recent.count > chatCount {
                Button {
                    withAnimation(reduceMotion ? nil : .smooth(duration: 0.2)) { chatCount += 10 }
                } label: {
                    Text("Show more").font(.body).foregroundStyle(palette.accent)
                        .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(PanelPress())
                .accessibilityIdentifier("panel.showMore")
            }
        }
    }

    private func heading(_ title: LocalizedStringKey) -> some View {
        Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(palette.inkSoft)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 20).padding(.bottom, 4)
    }

    // MARK: Account and Settings

    private var foot: some View {
        HStack(alignment: .bottom, spacing: 12) {
            // The account has depth: open, it lifts onto a raised surface and its rows grow up out of
            // it, rather than sliding in from the bottom of the screen (Philip, 2026-12-07).
            VStack(alignment: .leading, spacing: 0) {
                if accountOpen {
                    VStack(alignment: .leading, spacing: 0) {
                        row("Profile", "nav-profile", id: "chats.menu.account.profile") { go(.cloud) }
                        row("Customization", "nav-customize", id: "chats.menu.account.customize") { go(.customize) }
                        row("Usage and limits", "nav-usage", id: "chats.menu.account.usage") { go(.usage) }
                    }
                    .padding(.top, 8)
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.6, anchor: .bottom).combined(with: .opacity))
                }
                Button {
                    withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .spring(response: 0.34, dampingFraction: 1)) { accountOpen.toggle() }
                } label: {
                    HStack(spacing: 12) {
                        Image("nav-profile").resizable().scaledToFit().frame(width: 20, height: 20)
                            .frame(width: 36, height: 36)
                            .background(palette.accent.opacity(accountOpen ? 0.26 : 0.16), in: Circle())
                        VStack(alignment: .leading, spacing: 2) {
                            Text(accountTitle).font(.subheadline.weight(.medium)).lineLimit(1)
                            Text(accountDetail).font(.caption).foregroundStyle(palette.inkFaint).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 52)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PanelPress())
                .accessibilityLabel("Account, \(accountTitle), \(accountDetail)")
                .accessibilityValue(accountOpen ? String(localized: "Expanded") : String(localized: "Collapsed"))
                .accessibilityIdentifier("chats.menu.account")
            }
            .padding(.horizontal, accountOpen ? 12 : 0)
            .padding(.vertical, accountOpen ? 4 : 0)
            .background {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(palette.surface)
                    .shadow(color: .black.opacity(0.22), radius: 18, y: 8)
                    .opacity(accountOpen ? 1 : 0)
            }
            Button { go(.settings) } label: {
                Image("nav-settings").resizable().scaledToFit().frame(width: 24, height: 24).frame(width: 44, height: 44)
            }
            .buttonStyle(PanelPress())
            .accessibilityLabel("Settings")
            .accessibilityIdentifier("chats.menu.settings")
            .padding(.bottom, 4)
        }
        .padding(.bottom, 8)
    }

    private var accountTitle: String {
        cloud.account?.email ?? String(localized: "Sign in to Nekko Cloud")
    }

    private var accountDetail: String {
        guard let account = cloud.account, cloud.signedIn else {
            return String(localized: "Keep chats on every device")
        }
        let plan = account.plan == "team" ? String(localized: "Enterprise") : account.plan == "pro" ? String(localized: "Pro") : String(localized: "Free")
        let sync: String
        switch cloud.phase {
        case .idle: sync = String(localized: "Up to date")
        case .syncing: sync = String(localized: "Syncing…")
        case .needsJoin: sync = String(localized: "Add this iPhone")
        case .awaitingApproval: sync = String(localized: "Waiting for approval")
        case .needsPlan: sync = String(localized: "Sync isn’t included")
        case .notSetUp: sync = String(localized: "Turn sync on on your computer")
        case .error: sync = String(localized: "Needs attention")
        case .signedOut: sync = ""
        }
        return sync.isEmpty ? plan : "\(plan) · \(sync)"
    }

    /// One of the chat list's own actions: the panel closes as it runs.
    private func act(_ action: @escaping () -> Void) {
        panel.settle(open: false)
        action()
    }
}

/// Rows rise in as the panel opens, a little after the one above, and follow a dragging finger.
private struct Arrive: ViewModifier {
    let index: Int
    let progress: CGFloat
    @Environment(\.reduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let t = min(1, max(0, progress * 1.5 - CGFloat(index) * 0.08))
        content.opacity(Double(t)).offset(x: reduceMotion ? 0 : -14 * (1 - t))
    }
}

/// A row's press: a slight scale, quickly. No wash behind it: what the row opens is the answer.
private struct PanelPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
