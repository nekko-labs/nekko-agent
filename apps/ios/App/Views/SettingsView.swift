import NekkoKit
import NekkoProtocol
import SwiftUI

/// Paired computers: rename, forget, and how each is reached. Every one stays
/// connected on its own (2026-11-04); one that can't be reached offers Reconnect.
struct ComputersView: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var renaming: Computer?
    @State private var name = ""
    @State private var forgetting: Computer?

    private var localComputers: [Computer] {
        let excluded = cloud.fleetExcludedComputerIds(pairedComputerIds: Set(store.computers.map(\.id)))
        return store.computers.filter { !excluded.contains($0.id) }
    }

    var body: some View {
        List {
            FleetSetupSection()
            Section {
                ForEach(localComputers) { c in
                    // A tap opens the computer's page (2026-10-24); the actions stay on swipe and touch-and-hold.
                    NavigationLink(value: Route.computer(c.id)) {
                        HStack(spacing: 10) {
                            Circle().fill(dot(store.state(of: c.id))).frame(width: 8, height: 8)
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    ComputerGlyph(icon: c.icon).foregroundStyle(palette.inkSoft)
                                    Text(c.name).font(.body.weight(.medium)).foregroundStyle(palette.ink)
                                    if c.id == app.prefs.defaultComputer {
                                        Image(systemName: "star.fill").font(.caption2).foregroundStyle(palette.warning)
                                            .accessibilityLabel("Opens at launch")
                                    }
                                }
                                Text(subtitle(c)).font(.caption).foregroundStyle(palette.inkFaint)
                            }
                        }
                    }
                    .accessibilityIdentifier("computers.row")
                    .accessibilityHint("Opens this computer's page")
                    .swipeActions {
                        // A computer from your account has no pairing to forget: signing out of Nekko Cloud removes it.
                        if !c.fromAccount { Button(role: .destructive) { forgetting = c } label: { Label("Forget", systemImage: "trash") } }
                        Button { name = c.name; renaming = c } label: { Label("Rename", systemImage: "pencil") }
                    }
                    .contextMenu {
                        if canReconnect(c.id) {
                            Button { store.reconnect(computer: c.id) } label: { Label("Reconnect", systemImage: "arrow.clockwise") }
                        }
                        Button { app.prefs.defaultComputer = c.id } label: { Label("Open at launch", systemImage: "star") }
                        Button { name = c.name; renaming = c } label: { Label("Rename", systemImage: "pencil") }
                        if !c.fromAccount { Button(role: .destructive) { forgetting = c } label: { Label("Forget", systemImage: "trash") } }
                    }
                    ComputerConnectionToggle(computer: c)
                }
            } footer: {
                Text("Forgetting deletes this iPhone’s pairing keys. To stop the computer accepting this phone, remove it in Settings → Remote access there too.")
                    .foregroundStyle(palette.inkSoft)
            }
            CloudFleetSection()
            Section { NavigationLink(value: Route.pair) { Label("Pair another computer", systemImage: "plus").labelStyle(.quietRow) } }
        }
        .appBackground()
        .navigationTitle("Computers")
        .alert("Rename computer", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Save") { if let c = renaming { store.rename(c.id, to: name) } }
        } message: {
            Text("Only this iPhone sees this name. Leave it empty to use the computer’s own name.")
        }
        .forgetDialog($forgetting)
    }

    private func subtitle(_ c: Computer) -> String {
        let line = [stateName(store.state(of: c.id)), store.liveRoute(of: c.id).map(connectionName)].compactMap { $0 }.joined(separator: " · ")
        return c.fromAccount ? String(localized: "From your Nekko Cloud account") + " · " + line : line
    }

    /// Not reachable now: offer to dial at once rather than wait for the next try.
    private func canReconnect(_ id: String) -> Bool {
        store.connectionEnabled(id) && ([.offline, .denied, .idle] as [RelayState]).contains(store.state(of: id))
    }

    private func dot(_ state: RelayState) -> Color {
        switch state {
        case .online: return palette.success
        case .connecting: return palette.info
        case .offline: return palette.warning
        case .denied: return palette.danger
        case .idle: return palette.inkFaint
        }
    }
}

/// Connection intent, not reachability: an offline host can still be enabled.
struct ComputerConnectionToggle: View {
    let computer: Computer
    var focusOnConnect = false
    @Environment(ComputersStore.self) private var store

    var body: some View {
        Toggle(isOn: Binding(get: { store.connectionEnabled(computer.id) }, set: { enabled in
            store.setConnectionEnabled(computer.id, enabled)
            if enabled && focusOnConnect && store.activeId != computer.id { store.connect(computer.id) }
        })) {
            Text("Connect to \(computer.name)")
        }
        .accessibilityIdentifier("computer.connection.\(computer.id)")
        .accessibilityHint("Disconnecting keeps the pairing and stops automatic reconnects.")
    }
}

/// The account row atop Settings: the profile's cat or picture, who you are on Nekko Cloud, and one line on
/// sync. A tap opens the account and sync. Signed out, it invites you to sign in.
struct ProfileRow: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 12) {
            if let look = cloud.look {
                ProfileMark(look: look, size: 56)
            } else {
                AvatarBadge(size: 56) { CatMark().frame(width: 28, height: 28).foregroundStyle(palette.inkSoft) }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.title3.weight(.semibold)).foregroundStyle(palette.ink).lineLimit(1)
                Text(detail).font(.footnote).foregroundStyle(palette.inkFaint).lineLimit(2)
            }
        }
        .padding(.vertical, 8)
        .accessibilityElement(children: .combine)
    }

    private var title: String {
        cloud.look?.name ?? cloud.account?.email ?? String(localized: "Sign in to Nekko Cloud")
    }

    private var detail: String {
        guard let account = cloud.account, cloud.signedIn else { return String(localized: "Keep your chats on every device.") }
        let plan: String
        switch account.plan {
        case "team": plan = String(localized: "Enterprise")
        case "trial": plan = String(localized: "Trial")
        case "pro": plan = String(localized: "Pro")
        default: plan = String(localized: "Free")
        }
        let sync: String
        switch cloud.phase {
        case .idle: sync = String(localized: "Up to date")
        case .syncing: sync = String(localized: "Syncing…")
        case .needsJoin: sync = String(localized: "Add this iPhone")
        case .awaitingApproval: sync = String(localized: "Waiting for approval")
        case .needsPlan: sync = account.plan == "free" ? String(localized: "Sync with Pro") : String(localized: "Sync unavailable")
        case .notSetUp: sync = String(localized: "Turn sync on on your computer")
        case .error: sync = String(localized: "Needs attention")
        case .signedOut: sync = ""
        }
        return sync.isEmpty ? plan : "\(plan) · \(sync)"
    }
}

/// A computer as an avatar row: its icon, a dot for whether it can be reached, its name and
/// one status line. Used where computers are listed to open.
struct ComputerAvatarRow: View {
    let computer: Computer
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette

    var body: some View {
        let state = store.state(of: computer.id)
        HStack(spacing: 12) {
            HardwareArt(computer: computer, width: 56)
                .overlay(alignment: .bottomTrailing) {
                Circle().fill(dot(state)).frame(width: 10, height: 10)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(computer.name).font(.body.weight(.medium)).foregroundStyle(palette.ink).lineLimit(1)
                Text([stateName(state), store.liveRoute(of: computer.id).map(connectionName)].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(palette.inkFaint).lineLimit(1)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private func dot(_ state: RelayState) -> Color {
        switch state {
        case .online: return palette.success
        case .connecting: return palette.info
        case .offline: return palette.warning
        case .denied: return palette.danger
        case .idle: return palette.inkFaint
        }
    }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(CloudSync.self) private var cloud
    @Environment(PhoneChats.self) private var phone
    @Environment(\.palette) private var palette
    @State private var confirmWipe = false
    @State private var error: String?
    /// A switch of the default for new chats to YOLO, waiting on the warning.
    @State private var yoloAsk: YoloAsk?
    @State private var testing = false
    @State private var testResult: (text: String, ok: Bool)?
    @State private var sendingFeedback = false
    @State private var voiceIntro = VoiceIntroGate()
    @State private var voicePhrases = false

    /// Computers that are the cloud fleet's rows show under Manage computers instead.
    private var localComputers: [Computer] {
        let excluded = cloud.fleetExcludedComputerIds(pairedComputerIds: Set(store.computers.map(\.id)))
        return store.computers.filter { !excluded.contains($0.id) }
    }

    var body: some View {
        @Bindable var prefs = app.prefs
        List {
            // Your Nekko Cloud account first, as the Apple Account sits atop iOS Settings.
            Section {
                NavigationLink(value: Route.account) { ProfileRow() }
                    .accessibilityIdentifier("settings.account")
                if cloud.signedIn, let account = cloud.account {
                    NavigationLink(value: Route.account) { MembershipSky(plan: account.plan) }
                }
            }
            if let computer = store.active {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(computer.name).font(.headline)
                        Text("✓ Phone paired").foregroundStyle(palette.success)
                        if store.summariesLoaded {
                            let count = min(50, store.summaries.count)
                            if count > 0 { Text("✓ First chat") } else { Text("Next: Start your first chat") }
                            Text("\(count) of 50 chats on this computer").font(.footnote).foregroundStyle(palette.inkSoft)
                            ProgressView(value: Double(count), total: 50)
                        }
                    }
                } header: { SectionHeader("Milestones") }
            }
            Section {
                ForEach(localComputers) { c in
                    NavigationLink(value: Route.computer(c.id)) { ComputerAvatarRow(computer: c) }
                        .accessibilityIdentifier("settings.computer")
                }
                NavigationLink(value: Route.pair) { Label("Add a computer", systemImage: "plus").labelStyle(.quietRow) }
                    .accessibilityIdentifier("settings.addComputer")
                if store.computers.count > 1 {
                    Picker("Open at launch", selection: $prefs.defaultComputer) {
                        Text("The one used last").tag(String?.none)
                        ForEach(store.computers) { ComputerLabel(c: $0).tag(Optional($0.id)) }
                    }
                }
                NavigationLink(value: Route.computers) { Label("Manage computers", image: "theme-laptop").labelStyle(.quietRow) }
                    .accessibilityIdentifier("settings.computers")
            } header: { SectionHeader("Computers") }
            Section {
                ThemePicker(selection: $prefs.theme)
                Picker("Plan display", selection: $prefs.planDisplay) {
                    ForEach(PlanDisplay.allCases) { mode in Text(mode.label).tag(mode) }
                }.accessibilityIdentifier("settings.planDisplay")
                NavigationLink(value: Route.customize) { Label("Customize", image: "setting_sliders").labelStyle(.quietRow) }
                    .accessibilityIdentifier("settings.customize")
                NavigationLink(value: Route.simpleMode) {
                    LabeledContent("Simple mode", value: prefs.expertMode ? String(localized: "Advanced") : String(localized: "Simple"))
                }
                .accessibilityIdentifier("settings.simpleMode")
                NavigationLink(value: Route.accessibility) {
                    LabeledContent("Accessibility", value: prefs.reduceMotion == .always ? String(localized: "Reduce motion") : String(localized: "Match iPhone"))
                }
                .accessibilityIdentifier("settings.accessibility")
                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                } label: {
                    LabeledContent("Language") {
                        Text(Locale.current.localizedString(forLanguageCode: Bundle.main.preferredLocalizations.first ?? "en") ?? "English")
                    }
                    .foregroundStyle(palette.ink, palette.inkSoft)
                }
                .accessibilityIdentifier("settings.language")
            } header: { SectionHeader("Appearance") } footer: {
                Text("The themes are the desktop’s. The language is chosen in this iPhone’s Settings for Nekko Agent: English, Español, Français, Deutsch, Português, 日本語 or 中文.")
                    .foregroundStyle(palette.inkSoft)
            }
            Section {
                NavigationLink {
                    PermissionChecklistView()
                } label: {
                    Label("Permissions", systemImage: "checklist").labelStyle(.quietRow)
                }
                .accessibilityIdentifier("settings.permissions")
            } header: { SectionHeader("Device access") }
            Section {
                Toggle("App lock (Face ID / passcode)", isOn: Binding(get: { prefs.appLock }, set: { on in
                    if on { prefs.appLock = true } else {
                        Task { if await app.lock.confirmDisable() { prefs.appLock = false; app.lock.disable() } }
                    }
                }))
                // The YOLO warning (decision 0054): "Don't warn me again" turns it off on this iPhone only.
                Toggle("Warn before No restrictions", isOn: Binding(get: { !prefs.skipYoloWarning }, set: { prefs.skipYoloWarning = !$0 }))
                    .accessibilityIdentifier("settings.warnBeforeYolo")
                if store.active != nil {
                    // SK-6: the active computer's step-up (security keys, passkeys, codes).
                    NavigationLink(value: Route.security) {
                        Label("Security keys and codes", systemImage: "key.horizontal").labelStyle(.quietRow)
                    }
                    .accessibilityIdentifier("settings.security")
                    UntestedHardwareNote()
                }
            } header: { SectionHeader("Security") } footer: {
                Text("Asks on every open and every return, covers the app switcher preview, and keeps notifications free of chat details. What the Lock Screen shows is set in Live Activities below.")
                    .foregroundStyle(palette.inkSoft)
            }
            Section {
                Toggle("Keep the chat list when offline", isOn: Binding(get: { prefs.keepChatList }, set: { app.setKeepChatList($0) }))
                    .accessibilityIdentifier("settings.keepChatList")
                Toggle("Keep recent chats to read offline", isOn: Binding(get: { prefs.keepTranscripts }, set: { app.setKeepTranscripts($0) }))
                    .accessibilityIdentifier("settings.keepTranscripts")
            } header: { SectionHeader("Offline") } footer: {
                Text("While a computer can’t be reached, this iPhone shows its chat list and the last 20 chats you opened, as last seen. Photos aren’t kept, nothing is backed up, and turning a switch off deletes what it kept.")
                    .foregroundStyle(palette.inkSoft)
            }
            Section {
                Toggle("Approvals and questions", isOn: Binding(get: { prefs.notifyNeedsYou }, set: { app.setNotify(.needsYou, $0) }))
                    .accessibilityIdentifier("settings.notify.needsYou")
                Toggle("Finished replies", isOn: Binding(get: { prefs.notifyFinished }, set: { app.setNotify(.finished, $0) }))
                    .accessibilityIdentifier("settings.notify.finished")
                Toggle("Failed replies", isOn: Binding(get: { prefs.notifyFailed }, set: { app.setNotify(.failed, $0) }))
                    .accessibilityIdentifier("settings.notify.failed")
                Toggle("CI runners", isOn: Binding(get: { prefs.notifyRunners }, set: { app.setNotify(.runner, $0) }))
                    .accessibilityIdentifier("settings.notify.runners")
                Button {
                    testing = true
                    Task {
                        testResult = await app.sendTestNotification()
                        testing = false
                    }
                } label: {
                    HStack {
                        Label("Send a test notification", systemImage: "bell.badge")
                        if testing { Spacer(); ProgressView() }
                    }
                }
                .disabled(testing || store.conn != .online)
                .accessibilityIdentifier("settings.notify.test")
                if let r = testResult {
                    Text(r.text).font(.footnote).foregroundStyle(r.ok ? palette.inkSoft : palette.danger)
                        .accessibilityIdentifier("settings.notify.testResult")
                }
            } header: { SectionHeader("Notify me about") } footer: {
                Text(store.conn == .online
                     ? "The test goes from \(store.active?.name ?? "your computer") through its relay. Pushes from the relay say only what happened, never your messages. When an approval or a question is answered on the computer, its notification goes away here too."
                     : "Connect to \(store.active?.name ?? "a computer") to send a test.")
                    .foregroundStyle(palette.inkSoft)
            }
            Section {
                NavigationLink(value: Route.liveActivities) {
                    LabeledContent("Live Activities", value: prefs.liveActivityLevel.label)
                }
                .accessibilityIdentifier("settings.liveActivities")
                Toggle("Vibrate for approvals and questions", isOn: $prefs.hapticNeedsYou)
                Toggle("Vibrate when a reply finishes", isOn: $prefs.hapticDone)
            } header: { SectionHeader("While a chat runs") } footer: {
                Text("One card on the Lock Screen and in the Dynamic Island shows every running chat, with Allow / Deny for approvals.")
                    .foregroundStyle(palette.inkSoft)
            }
            Section {
                // Inline: both choices are short rows with a checkmark, never cut off.
                Picker("Microphone", selection: $prefs.dictationHold) {
                    Text("Tap to keep listening").tag(false)
                    Text("Hold to talk").tag(true)
                }
                .pickerStyle(.inline)
                Toggle("Use Whisper on the computer when available", isOn: $prefs.dictationOnComputer)
                NavigationLink(value: Route.voiceWords) { LabeledContent("Words", value: app.voice.lists.words.count.formatted()) }
                    .accessibilityIdentifier("settings.voiceWords")
                NavigationLink(value: Route.voiceCommands) { LabeledContent("Voice commands", value: app.voice.lists.commands.count.formatted()) }
                    .accessibilityIdentifier("settings.voiceCommands")
            } header: { SectionHeader("Dictation") } footer: {
                VStack(alignment: .leading, spacing: 8) {
                    Text(prefs.dictationHold
                         ? "Hold the microphone while you speak and let go to stop. With VoiceOver, double-tap starts and double-tap again stops."
                         : "Tap the microphone and talk: it keeps listening through pauses until you tap stop, lock the phone, or leave the chat, and the screen stays on while it listens. Start with “Nekko” for a command, like “Nekko, send it”. Without Whisper on the computer, speech is turned into text on this iPhone only, never on a server.")
                        .foregroundStyle(palette.inkSoft)
                    Button("Watch how voice works") { voiceIntro.replay() }
                        .font(.footnote)
                        // A footnote-sized link is ~16 pt tall; the accessibility audit's hit-region check wants 44.
                        .frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        .accessibilityIdentifier("settings.voiceIntro")
                    Button("What you can say") { voicePhrases = true }
                        .font(.footnote)
                        .frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        .accessibilityIdentifier("settings.voicePhrases")
                        .sheet(isPresented: $voicePhrases) { VoicePhrasesSheet() }
                }
            }
            if store.active != nil {
                Section {
                    // Keep the choice on its own line so longer names have room.
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Tools in new chats").accessibilityHidden(true)
                        Picker("Tools in new chats", selection: Binding(get: { store.pcSettings.effectiveMode }, set: { m in
                            yoloAsk = prefs.gateYolo(from: store.pcSettings.effectiveMode, to: m) {
                                Task { do { try await store.updatePcSettings(PcSettings.patch(mode: m)) } catch { self.error = error.localizedDescription } }
                            }
                        })) {
                            ForEach(PcSettings.ChatMode.allCases, id: \.self) { Label(modeName($0), image: ToolPolicyPicker.icon($0)).tag($0) }
                        }
                        .labelsHidden()
                        .pickerStyle(.menu)
                    }
                    Picker("Chat’s main action", selection: Binding(get: { store.pcSettings.effectiveAction }, set: { a in
                        Task { do { try await store.updatePcSettings(PcSettings.patch(action: a)) } catch { self.error = error.localizedDescription } }
                    })) {
                        Text("Archive").tag(PcSettings.ChatAction.archive)
                        Text("Delete").tag(PcSettings.ChatAction.delete)
                    }
                    Toggle("Ask before deleting", isOn: Binding(get: { store.pcSettings.confirmDelete }, set: { on in
                        Task { do { try await store.updatePcSettings(PcSettings.patch(skipConfirm: !on)) } catch { self.error = error.localizedDescription } }
                    }))
                    if let error { Text(error).font(.footnote).foregroundStyle(palette.danger) }
                } header: { SectionHeader("On \(store.active?.name ?? "your computer")") } footer: {
                    Text(store.pcSettings.known ? "Saved on the computer; the desktop shows the same." : "Connect to change these.")
                        .foregroundStyle(palette.inkSoft)
                }
                .disabled(!store.pcSettings.known || store.conn != .online)
            }
            if phone.available {
                Section {
                    // Chats that run on this iPhone, on its own cloud providers (decision 0050), in beta.
                    ForEach(phone.providers) { p in
                        NavigationLink(value: Route.phoneProvider(p.id)) { PhoneProviderRow(provider: p) }
                            .accessibilityIdentifier("settings.phoneProvider")
                    }
                    NavigationLink(value: Route.phoneModels) { Label("Add a provider", systemImage: "plus").labelStyle(.quietRow) }
                        .accessibilityIdentifier("settings.phoneModels")
                } header: { SectionHeader("Models on \(ChatPlace.phoneName)") }
            }
            Section {
                // GitHub, Linear, Jira and the rest, on this iPhone itself (decision 0058).
                NavigationLink(value: Route.connectors) { Label("Connectors", systemImage: "point.3.connected.trianglepath.dotted").labelStyle(.quietRow) }
                    .accessibilityIdentifier("settings.connectors")
                NavigationLink(value: Route.connection) { Label("Connection", systemImage: "antenna.radiowaves.left.and.right").labelStyle(.quietRow) }
            }
            Section {
                // Off for a new install (PhoneProviders.betaOn); off keeps the providers, keys and chats.
                Toggle("Cloud models on \(ChatPlace.phoneName)", isOn: Binding(get: { phone.available }, set: { app.setPhoneCloudBeta($0) }))
                    .accessibilityIdentifier("settings.phoneCloudBeta")
            } header: { SectionHeader("Beta") } footer: {
                Text("Chat with a cloud provider on your own key, with no computer. Turning it off keeps your keys and chats.")
                    .foregroundStyle(palette.inkSoft)
            }
            Section {
                LabeledContent("App", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?")
                if let v = store.hostVersion { LabeledContent("Nekko Agent on \(store.active?.name ?? "computer")", value: v) }
                LabeledContent("Phone protocol", value: store.hostProtocol.map { "\(PhoneProtocol.version) here, \($0) on the computer" } ?? "\(PhoneProtocol.version)")
                ProtocolBanner()
                LabeledContent("Transport", value: store.active.flatMap { store.liveRoute(of: $0.id) }.map { "\(connectionName($0)), end-to-end encrypted" } ?? "–")
                Link("Remote access guide", destination: URL(string: "https://nekkoagent.com/docs/remote")!)
                Button { sendingFeedback = true } label: { Label("Send feedback", systemImage: "envelope") }
                    .accessibilityIdentifier("settings.feedback")
            } header: { SectionHeader("About") }
            Section {
                Button("Forget everything on this iPhone", role: .destructive) { confirmWipe = true }
            }
        }
        // The quiet design: space instead of cards and rules, groups told apart by their label.
        .listStyle(.plain)
        .listRowSeparator(.hidden)
        .listSectionSeparator(.hidden)
        .listSectionSpacing(20)
        .appBackground()
        .navigationTitle("Settings")
        .yoloWarning($yoloAsk)
        .sheet(isPresented: $sendingFeedback) { FeedbackSheet() }
        .sheet(isPresented: $voiceIntro.showing, onDismiss: { voiceIntro.closed(app.prefs) { _ in } }) { VoiceIntroView() }
        .confirmationDialog("Forget all computers and keys?", isPresented: $confirmWipe, titleVisibility: .visible) {
            Button("Forget everything", role: .destructive) { app.forgetEverything() }
        }
    }
}

extension View {
    /// Confirm, then forget a computer on this iPhone (its pairing keys and saved chats).
    func forgetDialog(_ computer: Binding<Computer?>) -> some View {
        modifier(ForgetDialog(computer: computer))
    }
}

private struct ForgetDialog: ViewModifier {
    @Binding var computer: Computer?
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.confirmationDialog("Forget \(computer?.name ?? "this computer")?",
                                   isPresented: Binding(get: { computer != nil }, set: { if !$0 { computer = nil } }),
                                   titleVisibility: .visible, presenting: computer) { c in
            Button("Forget", role: .destructive) { app.forget(c.id) }
        } message: { _ in
            Text("This iPhone deletes its pairing keys and saved chats for it. To stop the computer accepting this phone, remove it in Settings → Remote access there too.")
        }
    }
}

/// The desktop's theme presets (ThemePresets.swift), plus following the computer.
struct ThemePicker: View {
    @Binding var selection: String
    @Environment(\.palette) private var palette

    var body: some View {
        NavigationLink {
            ThemeList(selection: $selection)
        } label: {
            LabeledContent {
                HStack(spacing: 8) {
                    if let icon = Self.icon(selection) { ThemeGlyph(icon: icon, preset: ThemePreset.find(selection)) }
                    Text(Self.name(selection))
                }
            } label: { Text("Theme") }
                .foregroundStyle(palette.ink, palette.inkSoft)
        }
        .accessibilityIdentifier("settings.theme")
    }

    /// The row's icon, as the desktop's picker draws the theme (ThemeIcons).
    static func icon(_ id: String) -> String? {
        id == Prefs.matchComputer ? ThemeIcons.computer : ThemeIcons.of(ThemePreset.find(id))
    }

    static func name(_ id: String) -> String {
        switch id {
        case Prefs.matchComputer: return String(localized: "Match my computer")
        case "system": return String(localized: "Match this iPhone")
        case "light": return String(localized: "Light")
        case "dark": return String(localized: "Dark")
        default:
            guard let p = ThemePreset.find(id) else { return id }
            return p.family.map { $0 == p.label ? p.label : "\($0) · \(p.label)" } ?? p.label
        }
    }
}

private struct ThemeList: View {
    @Binding var selection: String
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss

    private var named: [ThemePreset] { ThemePreset.all.filter { $0.family == nil && !$0.isBasic } }
    private var families: [String] { ThemePreset.all.compactMap(\.family).reduce(into: []) { if !$0.contains($1) { $0.append($1) } } }

    var body: some View {
        List {
            Section {
                ForEach([Prefs.matchComputer, "system", "light", "dark"], id: \.self, content: row)
            }
            Section {
                ForEach(named.map(\.id), id: \.self, content: row)
            } header: { SectionHeader("Desktop themes") } footer: {
                Text("Spooky also brings a fall app icon in October, and Winter a snowy one from December through February.").foregroundStyle(palette.inkSoft)
            }
            Section {
                ForEach(families, id: \.self) { f in
                    ForEach(ThemePreset.all.filter { $0.family == f }.map(\.id), id: \.self, content: row)
                }
            } header: { SectionHeader("Experimental") }
        }
        .appBackground()
        .navigationTitle("Theme")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ id: String) -> some View {
        Button {
            selection = id
            dismiss()
        } label: {
            HStack(spacing: 12) {
                Group {
                    if let icon = ThemePicker.icon(id) { ThemeGlyph(icon: icon, preset: ThemePreset.find(id)) }
                }
                .frame(width: 22, height: 22)
                Text(ThemePicker.name(id)).foregroundStyle(palette.ink)
                Spacer()
                if selection == id { Image(systemName: "checkmark").foregroundStyle(palette.accent) }
            }
        }
        .accessibilityAddTraits(selection == id ? .isSelected : [])
    }
}

