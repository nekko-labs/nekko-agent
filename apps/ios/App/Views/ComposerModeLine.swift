import NekkoKit
import NekkoProtocol
import SwiftUI

/// The mode piece of the composer's second line (iphone-composer-mode-line-design-v2.html): the
/// saved mode the chat is in ("Phil's", "Phil's (edited)" or Custom) in quiet text. Option icons
/// summarize settings that differ from an everyday chat (decision 0187), except in Simple on iPhone.
/// Tapping opens the Mode sheet.
///
/// A computer that sends no saved modes yet (an older one) gets the Approvals level instead.
struct ChatModeButton: View {
    let chat: ChatModel
    /// While the keyboard is up the line is short of room: the option icons go.
    var compact = false
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var open = false

    var body: some View {
        let mode = ChatModeSheet.mode(chat, app: app, store: store)
        let state = chat.modeState
        let name = Self.name(state, mode: mode)
        let marks = Self.marks(chat, state: state)
        Button { open = true } label: {
            HStack(spacing: 5) {
                Group {
                    if state?.supported == true, let named = state?.named {
                        Image(systemName: SavedModeGlyphs.mode(named.icon)).font(.system(size: 13, weight: .medium))
                    } else {
                        ToolPolicyPicker.image(mode)
                    }
                }
                .frame(width: 15, height: 15)
                .foregroundStyle(open ? palette.accent : palette.inkSoft)
                Text(name).foregroundStyle(open ? palette.accent : palette.ink)
                    .lineLimit(1).truncationMode(.tail)
                if !compact && (UIDevice.current.userInterfaceIdiom != .phone || app.prefs.expertMode) {
                    ForEach(marks, id: \.symbol) { mark in
                        Image(systemName: mark.symbol).font(.system(size: 11, weight: .medium))
                            .foregroundStyle(open ? palette.accent : palette.inkFaint)
                    }
                }
                ChipCaret()
            }
            .composerLineText(open: open)
        }
        .buttonStyle(.plain)
        .disabled(chat.savedAt != nil)
        .accessibilityLabel("Mode")
        .accessibilityValue(([name] + marks.map(\.name)).joined(separator: ", "))
        .accessibilityIdentifier("chat.mode")
        .sheet(isPresented: $open) {
            ChatModeSheet(chat: chat)
                .presentationDetents([.medium, .large])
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

    /// One icon per setting that sets this chat apart, as the desktop's Mode button shows them (four at most).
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

/// The Mode sheet: the computer's saved modes as pills, then this chat's Approvals, model and
/// effort, and run settings, as an inset grouped list at half height that pulls up to full
/// (spec/phone/phone-composer-mode-line.md, decision 0187).
struct ChatModeSheet: View {
    let chat: ChatModel
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var yoloAsk: YoloAsk?
    @State private var picking = false
    @State private var choosingTools = false
    @State private var choosingGrants = false
    @State private var busy: Effort?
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
        let levels = catalogEffort(store, chat.providerId, chat.modelId)?.levels ?? []
        let level = chat.effort.flatMap { levels.firstIndex(of: $0) }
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
                        Text("This reply keeps the mode it started with. Changes apply from your next message.")
                            .font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 4)
                        Button("Stop reply") { chat.abort() }
                            .font(.footnote.weight(.semibold)).foregroundStyle(palette.danger)
                            .buttonStyle(.plain).frame(minHeight: 44)
                            .accessibilityIdentifier("mode.stopReply")
                    }
                    .listRowBackground(Color.clear)
                }
                if let note {
                    Label(note, systemImage: "info.circle").font(.footnote).foregroundStyle(palette.inkSoft)
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("mode.note")
                }
                if let state {
                    if state.supported {
                        Section("Modes") {
                            if let edited = state.edited { changedRow(edited, state.changed) }
                            modes(state)
                        }
                    } else if store.pcSettings.known {
                        Text("This computer has no saved modes yet. Update Nekko Agent on it to use them.")
                            .font(.footnote).foregroundStyle(palette.inkSoft)
                            .listRowBackground(Color.clear)
                            .accessibilityIdentifier("mode.tooOld")
                    }
                }
                if !chat.isImageChat && prefs.shows("asks") {
                    Section("Approvals") {
                        if sandboxed {
                            // The computer forces Ask in a sandbox: nothing to pick.
                            Text("Always ask in a Sandbox").foregroundStyle(palette.inkSoft)
                                .frame(minHeight: 44)
                                .accessibilityIdentifier("mode.approvals")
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
                            .accessibilityIdentifier("mode.approvals")
                        }
                    }
                }
                Section("Model") {
                    Button { picking = true } label: {
                        row(String(localized: "Model"), value: chat.modelName ?? String(localized: "Choose a model"), symbol: "cpu")
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("mode.model")
                    if !chat.isImageChat && prefs.shows("effort") && !levels.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text("Effort")
                                Spacer()
                                Text(level.map { effortLabel(levels[$0]) } ?? String(localized: "Computer default"))
                                    .foregroundStyle(level == nil ? palette.inkSoft : palette.ink)
                            }
                            EffortSlider(levels: levels, level: level, busy: busy, set: setEffort).id(levels)
                        }
                        .padding(.vertical, 6)
                        .accessibilityIdentifier("mode.effort")
                    }
                }
                if !chat.isImageChat && (Self.whereItRuns(chat.session?.executionMode) != nil || prefs.shows("run-settings") || chat.hasGrants) {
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
                            .accessibilityIdentifier("mode.where")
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
                if state?.supported == true {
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
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let edited = state?.edited { footer(edited) }
            }
            .navigationTitle("Mode")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .yoloWarning($yoloAsk)
        .sheet(isPresented: $picking) { ChatModelPicker(chat: chat) }
        .sheet(isPresented: $choosingTools) {
            ToolsList(load: { try await chat.tools() }, disabled: { chat.disabledTools }, set: { try await chat.setTool($0, on: $1) })
        }
        .sheet(isPresented: $choosingGrants) {
            ChatGrantsList(tools: { chat.allowedMcpTools }, recipients: { chat.knownRecipients },
                           revokeTool: { try await chat.revokeAlwaysAllowed($0) },
                           forgetRecipient: { try await chat.forgetRecipient($0) })
        }
        .sheet(isPresented: $savingNew) {
            SaveModeSheet(suggested: state.map(SavedModes.suggestedName) ?? "") { name, star in
                try await chat.editSavedModes(SavedModes.saveFromChat(chatId: chat.sessionId, name: name, star: star))
            }
            .presentationDetents([.medium])
            .presentationBackground(palette.paper)
        }
        .alert("Rename mode", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { m in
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
        .task { await store.loadAllModels() }
        .accessibilityIdentifier("mode.sheet")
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
                .accessibilityIdentifier("mode.revert")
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

    /// The one list of modes as pills that wrap onto more lines, the star on the one new chats
    /// start in, and New mode last. The rings are drawn inside each pill, so nothing clips them.
    private func modes(_ state: ModeState) -> some View {
        WrapLayout(spacing: 8, lineSpacing: 0) {
            ForEach(state.modes) { m in pill(m, state) }
            Button { savingNew = true } label: {
                HStack(spacing: 6) {
                    Image(systemName: "plus").font(.caption.weight(.semibold))
                    Text("New mode").lineLimit(1)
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
            .accessibilityIdentifier("mode.new")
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
            HStack(spacing: 6) {
                if starred {
                    Image(systemName: "star.fill").font(.caption2).foregroundStyle(palette.warning)
                }
                Image(systemName: SavedModeGlyphs.mode(m.icon)).font(.caption)
                    .foregroundStyle(active || edited ? palette.accent : palette.inkFaint)
                Text(m.name).lineLimit(1)
                if working == m.id { ProgressView().controlSize(.mini) }
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(active || edited ? palette.accent : palette.ink)
            .padding(.horizontal, 13).frame(minHeight: 34)
            .background(Capsule().fill(active ? palette.accent.opacity(0.14) : edited ? Color.clear : palette.surface2))
            .overlay(Capsule().strokeBorder(active || edited ? palette.accent : Color.clear, lineWidth: 1))
            // A 44pt target; the pill itself stays 34pt.
            .padding(.vertical, 5)
            .contentShape(Rectangle())
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 22))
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
        .accessibilityIdentifier("mode.pill.\(m.id)")
    }

    /// Update and Save as new, pinned under the list while the chat has moved away from its mode.
    private func footer(_ edited: SavedMode) -> some View {
        HStack(spacing: 12) {
            Button { savingNew = true } label: { Text("Save as new").frame(maxWidth: .infinity) }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("mode.saveNew")
            Button { edit(SavedModes.updateFromChat(chatId: chat.sessionId, modeId: edited.id)) } label: {
                Text("Update “\(edited.name)”").lineLimit(1).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("mode.update")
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
                        note = String(localized: "This mode runs in a Sandbox, which is set up on the computer. The chat keeps its other settings.")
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

    /// What each place means, as the Mode sheet says it under "Where it runs".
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

    private func setEffort(_ e: Effort) {
        guard e != chat.effort else { return }
        busy = e
        error = nil
        Task {
            do { try await chat.setOptions(effort: e) } catch { self.error = error.localizedDescription }
            busy = nil
        }
    }
}

/// Save as new: the chat's settings as a new saved mode, named here, optionally starred.
struct SaveModeSheet: View {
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
                        .accessibilityIdentifier("mode.saveNew.name")
                } footer: {
                    if let error { Text(error).foregroundStyle(palette.danger) }
                }
                Section {
                    Toggle(isOn: $star) { Label("Start new chats in it", systemImage: "star") }
                        .accessibilityIdentifier("mode.saveNew.star")
                } footer: {
                    Text("Saves this chat’s model, effort, Approvals, where it runs and approach. Syncs to your other computers.")
                }
            }
            .scrollContentBackground(.hidden)
            .navigationTitle("Save as a new mode")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else {
                        Button("Save", action: commit).disabled(trimmed.isEmpty)
                            .accessibilityIdentifier("mode.saveNew.save")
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
