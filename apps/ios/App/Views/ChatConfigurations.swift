import NekkoKit
import NekkoProtocol
import SwiftUI

/// The composer's Configurations chip (the desktop's `ConfigurationsButton`): the configuration the chat
/// is in ("Phil's", "Phil's (edited)" or Custom) with its own icon. Advanced adds a small icon for each
/// setting that differs from an everyday chat (decision 0187). It opens the Configurations sheet.
///
/// A configuration is a named set of a chat's settings; a mode is what the chat is (Chat, Photo, Video, Voice).
/// A computer that sends no saved configurations yet (an older one) gets the Approvals level instead.
struct ChatConfigurationsButton: View {
    let chat: ChatModel
    /// While the keyboard is up the row is short of room: the icon alone.
    var compact = false
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @State private var open = false

    var body: some View {
        let mode = ChatConfigurationsSheet.mode(chat, app: app, store: store)
        let state = chat.modeState
        let name = Self.name(state, mode: mode)
        let marks = Self.marks(chat, state: state)
        Button { open = true } label: {
            ConfigurationChipLabel(icon: state?.supported == true ? state?.named?.icon : nil, approvals: mode, name: compact ? nil : name,
                                   marks: prefs.expertMode && !compact ? marks : [], open: open)
        }
        .buttonStyle(.plain)
        .disabled(chat.savedAt != nil)
        .accessibilityLabel("Configurations")
        .accessibilityValue(([name] + marks.map(\.name)).joined(separator: ", "))
        .accessibilityIdentifier("chat.configurations")
        .sheet(isPresented: $open) {
            ChatConfigurationsSheet(chat: chat)
                // Tall enough for all of Simple without scrolling; both views share it, so switching never moves the slider.
                .presentationDetents([.height(680), .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(palette.paper)
        }
    }

    /// The saved mode, "Name (edited)" or Custom; the Approvals level on a computer without saved modes.
    static func name(_ state: ModeState?, mode: PcSettings.ChatMode) -> String {
        guard let state, state.supported else { return SimpleMode.asksName(mode) }
        return state.name ?? String(localized: "Custom")
    }

    struct Mark { let symbol: String; let name: String }

    /// One icon per setting that sets this chat apart, as the desktop's Configurations button shows them (four at most).
    static func marks(_ chat: ChatModel, state: ModeState?) -> [Mark] {
        if let state, state.supported {
            var seen = Set<String>()
            return state.parts.compactMap { p in SavedModeGlyphs.part(p).map { Mark(symbol: $0, name: p.label) } }
                .filter { seen.insert($0.symbol).inserted }.prefix(4).map { $0 }
        }
        var out: [Mark] = []
        switch chat.session?.executionMode {
        case "worktree": out.append(Mark(symbol: "arrow.triangle.branch", name: String(localized: "Worktree")))
        case "sandbox": out.append(Mark(symbol: "shippingbox", name: String(localized: "Sandbox")))
        default: break
        }
        if chat.runOptions["offline"]?.bool == true { out.append(Mark(symbol: "wifi.slash", name: String(localized: "Offline"))) }
        if chat.runOptions["incognito"]?.bool == true { out.append(Mark(symbol: "eye.slash", name: String(localized: "Incognito"))) }
        return out
    }
}

/// The Configurations chip's face, in a chat and in New chat: the configuration's icon (the Approvals level's
/// when it has none), its name and any option icons.
struct ConfigurationChipLabel: View {
    /// The computer's glyph name (`bolt`, `cloud`).
    let icon: String?
    /// A symbol that stands in for both (a chat on this iPhone).
    var symbol: String?
    let approvals: PcSettings.ChatMode
    let name: String?
    var marks: [ChatConfigurationsButton.Mark] = []
    var open = false
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 5) {
            Group {
                if let symbol = symbol ?? icon.map(SavedModeGlyphs.mode) {
                    Image(systemName: symbol).font(.system(size: 13, weight: .medium))
                } else {
                    ToolPolicyPicker.image(approvals)
                }
            }
            .frame(width: 15, height: 15)
            .foregroundStyle(palette.accent)
            // A long name gives way: the model beside it, with its bars, matters more.
            if let name { Text(name).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.tail).frame(maxWidth: 104).fixedSize(horizontal: true, vertical: false) }
            ForEach(marks, id: \.symbol) { mark in
                Image(systemName: mark.symbol).font(.system(size: 11, weight: .medium)).foregroundStyle(palette.inkFaint)
            }
            ChipCaret()
        }
        .font(.footnote.weight(.medium))
        .liftedChip(open: open)
    }
}

/// A choice as a track with an accent knob that slides under the picked side: Simple or Advanced, the model
/// picker's accounts, All, Cloud and Local.
struct PillSwitch<Value: Hashable>: View {
    struct Option { let value: Value; let title: Text; let id: String }
    let options: [Option]
    let selection: Value
    var height: CGFloat = 36
    var pick: (Value) -> Void
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @Namespace private var knob

    var body: some View {
        HStack(spacing: 0) {
            ForEach(options, id: \.value) { option in
                let on = option.value == selection
                Button {
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { pick(option.value) }
                } label: {
                    option.title
                        .font(.subheadline.weight(.semibold)).lineLimit(1)
                        .foregroundStyle(on ? palette.onAccent : palette.inkSoft)
                        .padding(.horizontal, 16).frame(minHeight: height)
                        .background {
                            if on { Capsule().fill(palette.accent).matchedGeometryEffect(id: "knob", in: knob) }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
                .accessibilityIdentifier(option.id)
            }
        }
        .padding(4)
        .background(Capsule().fill(palette.ink.opacity(0.12)))
        .accessibilityElement(children: .contain)
    }
}

/// Simple or Advanced, the same as the desktop panel's. It is the phone's own setting, the one the view menus change.
struct DetailSwitch: View {
    @Environment(Prefs.self) private var prefs

    var body: some View {
        PillSwitch(options: [.init(value: false, title: Text("Simple"), id: "configurations.detail.simple"),
                             .init(value: true, title: Text("Advanced"), id: "configurations.detail.advanced")],
                   selection: prefs.expertMode) { prefs.expertMode = $0 }
            .accessibilityLabel("How much to show")
            .accessibilityIdentifier("configurations.detail")
    }
}

/// The top of a Configurations sheet, in place of a navigation bar: the slider at the left and Done at the right.
struct ConfigurationsHeader: View {
    var done: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        HStack {
            DetailSwitch()
            Spacer(minLength: 12)
            Button("Done", action: done)
                .font(.body.weight(.semibold)).foregroundStyle(palette.accent)
                .buttonStyle(.plain).frame(minWidth: 44, minHeight: 44)
        }
        .padding(.horizontal, 16).padding(.top, 20).padding(.bottom, 8)
        .background(palette.paper)
    }
}

/// Simple's Approvals: one row per level, each saying what it does.
struct ApprovalRows: View {
    let selection: PcSettings.ChatMode
    /// The computer always asks in a sandbox: nothing to pick.
    var sandboxed = false
    var pick: (PcSettings.ChatMode) -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        ForEach(PcSettings.ChatMode.allCases, id: \.self) { row($0) }
    }

    private func row(_ mode: PcSettings.ChatMode) -> some View {
        let on = sandboxed ? mode == .ask : mode == selection
        return Button { if !on { pick(mode) } } label: {
            HStack(spacing: 12) {
                ToolPolicyPicker.image(mode).frame(width: 20, height: 20)
                    .foregroundStyle(on ? palette.accent : palette.inkSoft)
                VStack(alignment: .leading, spacing: 2) {
                    Text(SimpleMode.asksName(mode)).foregroundStyle(on ? palette.accent : palette.ink)
                    Text(detail(mode)).font(.footnote).foregroundStyle(palette.inkSoft)
                }
                Spacer(minLength: 8)
                if on { Image(systemName: "checkmark").font(.footnote.weight(.semibold)).foregroundStyle(palette.accent) }
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(sandboxed)
        .opacity(sandboxed && !on ? 0.5 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("configurations.approvals.\(mode.rawValue)")
    }

    private func detail(_ mode: PcSettings.ChatMode) -> String {
        switch mode {
        case .ask: return sandboxed ? String(localized: "A sandbox always asks") : String(localized: "Before every file change and command")
        case .guardrails: return String(localized: "Edits freely, asks before most commands")
        case .yolo: return String(localized: "Never asks")
        }
    }
}

/// One configuration as a pill: 34pt tall behind a 44pt target. The ring is drawn inside it, so nothing clips it.
struct ConfigurationPill: View {
    let configuration: SavedMode
    let active: Bool
    var edited = false
    let starred: Bool
    var busy = false
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 6) {
            if starred {
                Image(systemName: "star.fill").font(.caption2).foregroundStyle(palette.warning)
            }
            Image(systemName: SavedModeGlyphs.mode(configuration.icon)).font(.caption)
                .foregroundStyle(active || edited ? palette.accent : palette.inkFaint)
            Text(configuration.name).lineLimit(1)
            if busy { ProgressView().controlSize(.mini) }
        }
        .font(.subheadline.weight(.medium))
        .foregroundStyle(active || edited ? palette.accent : palette.ink)
        .padding(.horizontal, 13).frame(minHeight: 34)
        .background(Capsule().fill(active ? palette.accent.opacity(0.14) : edited ? Color.clear : palette.surface2))
        .overlay(Capsule().strokeBorder(active || edited ? palette.accent : Color.clear, lineWidth: 1))
        .padding(.vertical, 5)
        .contentShape(Rectangle())
        .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 22))
    }
}

/// SF Symbols for the computer's saved-mode glyph names and summary parts (Android's `savedModeGlyph`
/// and `summaryPartGlyph`, the desktop's `summaryPartIcon`).
enum SavedModeGlyphs {
    static func mode(_ icon: String) -> String {
        switch icon {
        case "bolt": "bolt"
        case "dial": "gauge.with.dots.needle.67percent"
        case "incognito": "eye.slash"
        case "box": "shippingbox"
        case "cap": "graduationcap"
        case "shield": "shield"
        case "globe-off": "network.slash"
        case "cloud": "cloud"
        case "route": "point.topleft.down.to.point.bottomright.curvepath"
        case "laptop": "laptopcomputer"
        default: "sparkles"
        }
    }

    static func part(_ p: SavedModeSummaryPart) -> String? {
        switch p.key {
        case "where": p.value == "sandbox" ? "shippingbox" : "arrow.triangle.branch"
        case "models":
            switch p.value {
            case "cloud": "cloud"
            case "fusion": "point.topleft.down.to.point.bottomright.curvepath"
            default: "laptopcomputer"
            }
        case "approvals": p.value == PcSettings.ChatMode.yolo.rawValue ? "shield.slash" : "shield"
        case "offline": "icloud.slash"
        case "incognito": "eye.slash"
        case "effort": "gauge.with.dots.needle.67percent"
        case "memory": "brain"
        case "guidance": "list.bullet.clipboard"
        case "code": "chevron.left.forwardslash.chevron.right"
        default: nil
        }
    }
}

/// The Configurations sheet. Simple is Incognito, Folders, Approvals and where the chat runs. Advanced is the
/// computer's saved configurations as pills, then this chat's Approvals, where it runs, its run settings and tools.
/// An inset grouped list, as tall as Simple needs, that pulls up to full (spec/phone/phone-composer-matches-the-desktop.md).
struct ChatConfigurationsSheet: View {
    let chat: ChatModel
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var yoloAsk: YoloAsk?
    @State private var choosingTools = false
    @State private var choosingGrants = false
    @State private var error: String?
    /// The mode being applied, or the list being changed (`""`).
    @State private var working: String?
    /// What applying a mode could not do from a phone.
    @State private var note: String?
    @State private var savingNew = false
    @State private var renaming: SavedMode?
    @State private var renameText = ""
    @State private var deleting: SavedMode?

    /// The chat's own Approvals level, else what new chats on its computer get.
    @MainActor static func mode(_ chat: ChatModel, app: AppModel, store: ComputersStore) -> PcSettings.ChatMode {
        chat.session?.mode.flatMap(PcSettings.ChatMode.init(rawValue:)) ?? app.prefs.newChatTools(computer: store.activeId, settings: store.pcSettings)
    }

    var body: some View {
        let mode = Self.mode(chat, app: app, store: store)
        let state = chat.isImageChat ? nil : chat.modeState
        let sandboxed = chat.session?.executionMode == "sandbox"
        NavigationStack {
            List {
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(palette.danger)
                }
                // The line stays enabled mid-reply (android-density-and-shape-design-v3.html): a change saves
                // to the chat at once, and the running reply keeps what it started with.
                if chat.running {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("This reply keeps the settings it started with. Changes apply from your next message.")
                            .font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 4)
                        Button("Stop reply") { chat.abort() }
                            .font(.footnote.weight(.semibold)).foregroundStyle(palette.danger)
                            .buttonStyle(.plain).frame(minHeight: 44)
                            .accessibilityIdentifier("configurations.stopReply")
                    }
                    .listRowBackground(Color.clear)
                }
                if let note {
                    Label(note, systemImage: "info.circle").font(.footnote).foregroundStyle(palette.inkSoft)
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("configurations.note")
                }
                if prefs.expertMode, let state {
                    if state.supported {
                        Section {
                            if let edited = state.edited { changedRow(edited, state.changed) }
                            modes(state)
                        }
                    } else if store.pcSettings.known {
                        Text("This computer has no saved configurations yet. Update Nekko Agent on it to use them.")
                            .font(.footnote).foregroundStyle(palette.inkSoft)
                            .listRowBackground(Color.clear)
                            .accessibilityIdentifier("configurations.tooOld")
                    }
                }
                if !chat.isImageChat && prefs.expertMode && prefs.shows("asks") {
                    Section("Approvals") {
                        if sandboxed {
                            // The computer forces Ask in a sandbox: nothing to pick.
                            Text("Always ask in a Sandbox").foregroundStyle(palette.inkSoft)
                                .frame(minHeight: 44)
                                .accessibilityIdentifier("configurations.approvals")
                        } else {
                            Picker("Approvals", selection: Binding(get: { mode }, set: pickMode)) {
                                ForEach(PcSettings.ChatMode.allCases, id: \.self) { m in
                                    Text(Self.segmentName(m)).tag(m)
                                        .accessibilityLabel(SimpleMode.asksName(m))
                                }
                            }
                            .pickerStyle(.segmented)
                            .listRowBackground(Color.clear)
                            .listRowInsets(EdgeInsets())
                            .accessibilityIdentifier("configurations.approvals")
                        }
                    }
                }
                if !chat.isImageChat && prefs.expertMode && (Self.whereItRuns(chat.session?.executionMode) != nil || prefs.shows("run-settings") || chat.hasGrants) {
                    Section("This chat") {
                        if let where_ = Self.whereItRuns(chat.session?.executionMode) {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Where it runs")
                                    if let detail = Self.whereItRunsDetail(chat.session?.executionMode) {
                                        Text(detail).font(.footnote).foregroundStyle(palette.inkSoft)
                                    }
                                }
                                Spacer()
                                Text(where_).foregroundStyle(palette.inkSoft)
                            }
                            .frame(minHeight: 44)
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("configurations.where")
                        }
                        if prefs.shows("run-settings") {
                            ForEach(RunOption.all, content: runOption)
                            Button { choosingTools = true } label: {
                                row(String(localized: "Tools"), value: chat.disabledTools.isEmpty ? nil : String(localized: "\(chat.disabledTools.count) off"), symbol: nil)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("run.disabledTools")
                        }
                        if chat.hasGrants {
                            Button { choosingGrants = true } label: {
                                row(String(localized: "Allowed without asking"), value: "\(chat.allowedMcpTools.count + chat.knownRecipients.count)", symbol: nil)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("run.grants")
                        }
                    }
                }
                if !chat.isImageChat && !prefs.expertMode { simple(mode, sandboxed: sandboxed) }
                if state?.supported == true && prefs.expertMode {
                    Section {
                        HStack {
                            Text("Skills, MCP servers and connectors")
                            Spacer()
                            Text("Set on the computer").foregroundStyle(palette.inkSoft)
                        }
                        .font(.subheadline)
                        .frame(minHeight: 44)
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .listSectionSpacing(.compact)
            .contentMargins(.top, 8, for: .scrollContent)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if prefs.expertMode, let edited = state?.edited { footer(edited) }
            }
            .safeAreaInset(edge: .top, spacing: 0) { ConfigurationsHeader { dismiss() } }
            .navigationTitle("Configurations")
            .toolbar(.hidden, for: .navigationBar)
        }
        .yoloWarning($yoloAsk)
        .sheet(isPresented: $choosingTools) {
            ToolsList(load: { try await chat.tools() }, disabled: { chat.disabledTools }, set: { try await chat.setTool($0, on: $1) })
        }
        .sheet(isPresented: $choosingGrants) {
            ChatGrantsList(tools: { chat.allowedMcpTools }, recipients: { chat.knownRecipients },
                           revokeTool: { try await chat.revokeAlwaysAllowed($0) },
                           forgetRecipient: { try await chat.forgetRecipient($0) })
        }
        .sheet(isPresented: $savingNew) {
            SaveConfigurationSheet(suggested: state.map(SavedModes.suggestedName) ?? "") { name, star in
                try await chat.editSavedModes(SavedModes.saveFromChat(chatId: chat.sessionId, name: name, star: star))
            }
            .presentationDetents([.medium])
            .presentationBackground(palette.paper)
        }
        .alert("Rename configuration", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { m in
            TextField("Name", text: $renameText)
                .onChange(of: renameText) { _, t in if t.count > SavedModes.nameLimit { renameText = String(t.prefix(SavedModes.nameLimit)) } }
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                let name = renameText.trimmingCharacters(in: .whitespacesAndNewlines)
                if !name.isEmpty, name != m.name { edit(SavedModes.rename(modeId: m.id, name: name)) }
            }
        }
        .confirmationDialog(deleting.map { String(localized: "Delete “\($0.name)”?") } ?? "",
                            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { m in
            Button("Delete", role: .destructive) { edit(SavedModes.delete(modeId: m.id)) }
        } message: { _ in
            Text("It goes from every chat’s list and from your other computers. Chats already in it keep their settings.")
        }
        .accessibilityIdentifier("configurations.sheet")
    }

    /// Simple, in the desktop panel's order. No saved configurations, so no Revert or Update either.
    @ViewBuilder private func simple(_ mode: PcSettings.ChatMode, sandboxed: Bool) -> some View {
        Section {
            Toggle(isOn: Binding(get: { chat.runOptions["incognito"]?.bool == true }, set: setIncognito)) {
                simpleLabel("eye.slash", "Incognito", detail: "Not saved to your history")
            }
            .tint(palette.accent)
            .frame(minHeight: 44)
            .accessibilityIdentifier("run.incognito")
            simpleValue("folder", "Folders", value: folders, id: "configurations.folders")
        }
        if prefs.shows("asks") {
            Section("Approvals") { ApprovalRows(selection: mode, sandboxed: sandboxed, pick: pickMode) }
        }
        Section {
            simpleValue(sandboxed ? "shippingbox" : "desktopcomputer", "Runs on",
                        value: sandboxed ? String(localized: "Sandbox") : store.active?.name ?? "", id: "configurations.runsOn")
        } footer: {
            if !alsoSet.isEmpty {
                Button { prefs.expertMode = true } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Also set: \(alsoSet.joined(separator: ", "))").foregroundStyle(palette.inkSoft)
                        Text("Show in Advanced").fontWeight(.medium).foregroundStyle(palette.accent)
                    }
                    .font(.footnote).multilineTextAlignment(.leading)
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("configurations.alsoSet")
            }
        }
    }

    private func simpleLabel(_ symbol: String, _ title: LocalizedStringKey, detail: LocalizedStringKey? = nil) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).foregroundStyle(palette.inkSoft).frame(width: 20)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(palette.ink)
                if let detail { Text(detail).font(.footnote).foregroundStyle(palette.inkSoft) }
            }
        }
    }

    /// Something a phone can read but not change: no arrow.
    private func simpleValue(_ symbol: String, _ title: LocalizedStringKey, value: String, id: String) -> some View {
        HStack(spacing: 8) {
            simpleLabel(symbol, title)
            Spacer(minLength: 8)
            Text(value).foregroundStyle(palette.inkSoft).lineLimit(1).truncationMode(.middle)
        }
        .frame(minHeight: 44)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(id)
    }

    /// The chat's folders by name, its main one first.
    private var folders: String {
        guard let session = chat.session else { return "" }
        let ids = (session.workspaceId.map { [$0] } ?? []) + session.supportingWorkspaceIds
        if ids.isEmpty { return String(localized: "No folder") }
        return ids.map { id in store.workspaces.first { $0.id == id }?.name ?? String(localized: "Saved folder") }.joined(separator: ", ")
    }

    /// The settings only Advanced shows that are set for this chat, so none of them is a surprise.
    /// The model and effort are on the message box.
    private var alsoSet: [String] {
        let shownHere: Set<String> = ["approvals", "incognito", "models", "effort"]
        var out: [String] = []
        for part in chat.modeState?.parts ?? [] where !shownHere.contains(part.key) {
            if part.key == "where" && part.value == "sandbox" { continue }
            out.append(part.label)
        }
        if !chat.disabledTools.isEmpty { out.append(String(localized: "\(chat.disabledTools.count) tools off")) }
        let grants = chat.allowedMcpTools.count + chat.knownRecipients.count
        if grants > 0 { out.append(String(localized: "\(grants) allowed without asking")) }
        return out
    }

    private func setIncognito(_ on: Bool) {
        error = nil
        Task { do { try await chat.setRunOption("incognito", .bool(on)) } catch { self.error = error.localizedDescription } }
    }

    /// "Changed from “Phil's”: effort" with Revert, over the pills while the chat has moved away from its mode.
    private func changedRow(_ edited: SavedMode, _ changed: [String]) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "pencil").font(.footnote).foregroundStyle(palette.inkSoft)
            Text(Self.changedLine(edited.name, changed))
                .font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button("Revert") { apply(edited) }
                .font(.footnote.weight(.semibold)).foregroundStyle(palette.accent)
                .buttonStyle(.plain).frame(minHeight: 44)
                .disabled(working != nil)
                .accessibilityIdentifier("configurations.revert")
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
        .listRowSeparator(.hidden)
    }

    /// "Changed from “Phil's”: effort, approvals".
    static func changedLine(_ name: String, _ changed: [String]) -> String {
        changed.isEmpty ? String(localized: "Changed from “\(name)”")
            : String(localized: "Changed from “\(name)”: \(changed.joined(separator: ", "))")
    }

    /// The one list of configurations as pills that wrap onto more lines, the star on the one new chats
    /// start in, and New configuration last.
    private func modes(_ state: ModeState) -> some View {
        WrapLayout(spacing: 8, lineSpacing: 0) {
            ForEach(state.modes) { m in pill(m, state) }
            Button { savingNew = true } label: {
                HStack(spacing: 6) {
                    Image(systemName: "plus").font(.caption.weight(.semibold))
                    Text("New configuration").lineLimit(1)
                }
                    .font(.subheadline.weight(.medium))
                    .padding(.horizontal, 13).frame(minHeight: 34)
                    .foregroundStyle(palette.accent)
                    .overlay(Capsule().strokeBorder(palette.line, lineWidth: 1))
                    .padding(.vertical, 5)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(working != nil)
            .accessibilityIdentifier("configurations.new")
        }
        .padding(.vertical, 2)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
        .listRowSeparator(.hidden)
    }

    private func pill(_ m: SavedMode, _ state: ModeState) -> some View {
        let active = state.active?.id == m.id
        let edited = state.edited?.id == m.id
        let starred = store.pcSettings.defaultSavedModeId == m.id
        return Button { apply(m) } label: {
            ConfigurationPill(configuration: m, active: active, edited: edited, starred: starred, busy: working == m.id)
        }
        .buttonStyle(.plain)
        .disabled(working != nil)
        .contextMenu {
            Button { edit(SavedModes.star(modeId: starred ? nil : m.id)) } label: {
                starred ? Label("Stop starting new chats in it", systemImage: "star.slash")
                    : Label("Start new chats in it", systemImage: "star")
            }
            Button { renameText = m.name; renaming = m } label: { Label("Rename", systemImage: "pencil") }
            Button { edit(SavedModes.duplicate(modeId: m.id)) } label: { Label("Duplicate", systemImage: "plus.square.on.square") }
            Button(role: .destructive) { deleting = m } label: { Label("Delete", systemImage: "trash") }
        }
        .accessibilityLabel(m.name)
        .accessibilityValue(active ? String(localized: "In use") : edited ? String(localized: "Edited") : "")
        .accessibilityHint(starred ? String(localized: "Starts new chats") : "")
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier("configurations.pill.\(m.id)")
    }

    /// Update and Save as new, pinned under the list while the chat has moved away from its mode.
    private func footer(_ edited: SavedMode) -> some View {
        HStack(spacing: 12) {
            Button { savingNew = true } label: { Text("Save as new").frame(maxWidth: .infinity) }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("configurations.saveNew")
            Button { edit(SavedModes.updateFromChat(chatId: chat.sessionId, modeId: edited.id)) } label: {
                Text("Update “\(edited.name)”").lineLimit(1).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("configurations.update")
        }
        .controlSize(.large)
        .disabled(working != nil)
        .padding(.horizontal, 20).padding(.vertical, 10)
        .background(palette.paper)
    }

    /// Put the chat in `m`. Raising what the chat may do asks first (No restrictions' warning, then Face ID).
    private func apply(_ m: SavedMode) {
        guard working == nil else { return }
        let current = chat.modeState?.current.mode
        yoloAsk = prefs.gateYolo(from: current, to: m.options.mode) {
            working = m.id
            error = nil
            note = nil
            Task {
                do {
                    if try await chat.applySavedMode(m.id) == "sandbox" {
                        note = String(localized: "This configuration runs in a Sandbox, which is set up on the computer. The chat keeps its other settings.")
                    }
                } catch { self.error = error.localizedDescription }
                working = nil
            }
        }
    }

    /// Change the list (always Face ID): star, rename, duplicate, delete, update.
    private func edit(_ op: JSONValue) {
        guard working == nil else { return }
        working = ""
        error = nil
        Task {
            do { try await chat.editSavedModes(op) } catch { self.error = error.localizedDescription }
            working = nil
        }
    }

    /// The Approvals segments' short names: the full ones don't fit three across on a phone.
    static func segmentName(_ mode: PcSettings.ChatMode) -> String {
        mode == .guardrails ? String(localized: "When it matters") : SimpleMode.asksName(mode)
    }

    /// What each place means, as the sheet says it under "Where it runs".
    static func whereItRunsDetail(_ executionMode: String?) -> String? {
        switch executionMode {
        case "worktree": String(localized: "A copy of the folder on a new branch")
        case "sandbox": String(localized: "A container with no network")
        default: nil
        }
    }

    /// How the computer runs the chat's agent; a phone can read it but not change it.
    static func whereItRuns(_ executionMode: String?) -> String? {
        switch executionMode {
        case "worktree": String(localized: "Worktree")
        case "sandbox": String(localized: "Sandbox")
        case "unified": String(localized: "In the folder")
        default: nil
        }
    }

    private func row(_ title: String, value: String?, symbol: String?) -> some View {
        HStack(spacing: 8) {
            Text(title).foregroundStyle(palette.ink)
            Spacer(minLength: 8)
            if let value { Text(value).foregroundStyle(palette.inkSoft).lineLimit(1).truncationMode(.middle) }
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(palette.inkFaint)
        }
        .frame(minHeight: 44).contentShape(Rectangle())
    }

    private func runOption(_ option: RunOption) -> some View {
        RunOptionRow(option: option, value: chat.runOptions[option.key]) { value in
            error = nil
            Task { do { try await chat.setRunOption(option.key, value) } catch { self.error = error.localizedDescription } }
        }
    }

    private func pickMode(_ next: PcSettings.ChatMode) {
        let current = Self.mode(chat, app: app, store: store)
        guard next != current else { return }
        yoloAsk = prefs.gateYolo(from: current, to: next) {
            error = nil
            Task { do { try await chat.setOptions(mode: next) } catch { self.error = error.localizedDescription } }
        }
    }
}

/// Save as new: the chat's settings as a new saved mode, named here, optionally starred.
struct SaveConfigurationSheet: View {
    let suggested: String
    let save: (String, Bool) async throws -> Void
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var star = false
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focused: Bool

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $name)
                        .focused($focused)
                        .submitLabel(.done)
                        .onSubmit(commit)
                        .onChange(of: name) { _, t in if t.count > SavedModes.nameLimit { name = String(t.prefix(SavedModes.nameLimit)) } }
                        .accessibilityIdentifier("configurations.saveNew.name")
                } footer: {
                    if let error { Text(error).foregroundStyle(palette.danger) }
                }
                Section {
                    Toggle(isOn: $star) { Label("Start new chats in it", systemImage: "star") }
                        .accessibilityIdentifier("configurations.saveNew.star")
                } footer: {
                    Text("Saves this chat’s model, effort, Approvals, where it runs and approach. Syncs to your other computers.")
                }
            }
            .scrollContentBackground(.hidden)
            .navigationTitle("Save configuration")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else {
                        Button("Save", action: commit).disabled(trimmed.isEmpty)
                            .accessibilityIdentifier("configurations.saveNew.save")
                    }
                }
            }
        }
        .onAppear {
            name = suggested
            focused = true
        }
    }

    private func commit() {
        guard !trimmed.isEmpty, !saving else { return }
        saving = true
        error = nil
        Task {
            do {
                try await save(trimmed, star)
                dismiss()
            } catch { self.error = error.localizedDescription }
            saving = false
        }
    }
}

/// A row of New chat's Configurations sheet whose value is a menu: the computer, the folder.
struct ConfigurationMenuRow<Icon: View>: View {
    let title: LocalizedStringKey
    let value: String
    @ViewBuilder var icon: Icon
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 12) {
            icon.foregroundStyle(palette.inkSoft).frame(width: 20)
            Text(title).foregroundStyle(palette.ink)
            Spacer(minLength: 8)
            Text(value).foregroundStyle(palette.inkSoft).lineLimit(1).truncationMode(.middle)
            Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
        }
        .frame(minHeight: 44).contentShape(Rectangle())
    }
}

/// New chat's Configurations sheet: where the chat runs, its Approvals and, in Advanced, which saved configuration it
/// starts in. The chat does not exist yet, so nothing is saved or renamed here; its other settings are the configuration's.
struct NewChatConfigurationsSheet<Place: View>: View {
    let configurations: [SavedMode]
    /// The one the chat starts in; nil with none starred or picked.
    let current: SavedMode?
    @Binding var approvals: PcSettings.ChatMode
    /// The chat runs on this iPhone: only where it runs can be set.
    let onPhone: Bool
    var pick: (SavedMode) -> Void
    /// The computer and folder rows, which New chat owns.
    @ViewBuilder var place: Place
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var yoloAsk: YoloAsk?

    var body: some View {
        let sandboxed = current?.options.executionMode == "sandbox"
        NavigationStack {
            List {
                if prefs.expertMode && !onPhone && !configurations.isEmpty { Section {
                    WrapLayout(spacing: 8, lineSpacing: 0) {
                        ForEach(configurations) { c in
                            Button {
                                yoloAsk = prefs.gateYolo(from: approvals, to: c.options.mode) { pick(c) }
                            } label: {
                                ConfigurationPill(configuration: c, active: current?.id == c.id, starred: store.pcSettings.defaultSavedModeId == c.id)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(c.name)
                            .accessibilityAddTraits(current?.id == c.id ? .isSelected : [])
                            .accessibilityIdentifier("newChat.configuration.\(c.id)")
                        }
                    }
                    .padding(.vertical, 2)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                } }
                Section("Where it runs") { place }
                if sandboxed && !onPhone {
                    Label("This configuration runs in a Sandbox, which is set up on the computer. The chat keeps its other settings.", systemImage: "info.circle")
                        .font(.footnote).foregroundStyle(palette.inkSoft).listRowBackground(Color.clear)
                }
                if prefs.shows("asks") && !prefs.expertMode && !onPhone {
                    Section("Approvals") {
                        ApprovalRows(selection: approvals) { next in
                            yoloAsk = prefs.gateYolo(from: approvals, to: next) { approvals = next }
                        }
                    }
                }
                if prefs.shows("asks") && prefs.expertMode && !onPhone {
                    Section("Approvals") {
                        Picker("Approvals", selection: Binding(get: { approvals }, set: { next in
                            yoloAsk = prefs.gateYolo(from: approvals, to: next) { approvals = next }
                        })) {
                            ForEach(PcSettings.ChatMode.allCases, id: \.self) { m in
                                Text(ChatConfigurationsSheet.segmentName(m)).tag(m).accessibilityLabel(SimpleMode.asksName(m))
                            }
                        }
                        .pickerStyle(.segmented)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                        .accessibilityIdentifier("newChat.configurations.approvals")
                    }
                }
                // Advanced says what the configuration sets, in the words its icons stand for.
                if prefs.expertMode, !onPhone, let parts = current.map({ SavedModes.summaryParts($0.options) }), !parts.isEmpty {
                    Section("This configuration") {
                        ForEach(parts, id: \.key) { p in
                            Label { Text(p.label) } icon: { SavedModeGlyphs.part(p).map { Image(systemName: $0) }.foregroundStyle(palette.inkSoft) }
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .listSectionSpacing(.compact)
            .contentMargins(.top, 8, for: .scrollContent)
            .safeAreaInset(edge: .top, spacing: 0) { ConfigurationsHeader { dismiss() } }
            .navigationTitle("Configurations")
            .toolbar(.hidden, for: .navigationBar)
        }
        .yoloWarning($yoloAsk)
    }
}
