import NekkoKit
import NekkoProtocol
import SwiftUI

/// The mode piece of the composer's second line (iphone-composer-mode-line-design.html): the
/// chat's Approvals level in quiet text, with a small icon for each setting that differs from an
/// everyday chat (a worktree or a sandbox, incognito, offline). It opens the Mode sheet.
///
/// Saved modes (the desktop's Mode panel) are not on the phone yet: the computer's phone gate
/// doesn't send them. Until it does, the piece names the Approvals level.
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
        Button { open = true } label: {
            HStack(spacing: 5) {
                ToolPolicyPicker.image(mode).frame(width: 15, height: 15)
                    .foregroundStyle(open ? palette.accent : palette.inkSoft)
                Text(SimpleMode.asksName(mode)).foregroundStyle(open ? palette.accent : palette.ink)
                    .lineLimit(1).truncationMode(.tail)
                if !compact {
                    ForEach(Self.marks(chat), id: \.self) { symbol in
                        Image(systemName: symbol).font(.system(size: 11, weight: .medium))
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
        .accessibilityValue(([SimpleMode.asksName(mode)] + Self.marks(chat).map(Self.markName)).joined(separator: ", "))
        .accessibilityIdentifier("chat.mode")
        .sheet(isPresented: $open) {
            ChatModeSheet(chat: chat)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(palette.paper)
        }
    }

    /// One icon per setting that sets this chat apart, as the desktop's Mode button shows them.
    static func marks(_ chat: ChatModel) -> [String] {
        var out: [String] = []
        switch chat.session?.executionMode {
        case "worktree": out.append("arrow.triangle.branch")
        case "sandbox": out.append("shippingbox")
        default: break
        }
        if chat.runOptions["offline"]?.bool == true { out.append("wifi.slash") }
        if chat.runOptions["incognito"]?.bool == true { out.append("eye.slash") }
        return out
    }

    static func markName(_ symbol: String) -> String {
        switch symbol {
        case "arrow.triangle.branch": String(localized: "Worktree")
        case "shippingbox": String(localized: "Sandbox")
        case "wifi.slash": String(localized: "Offline")
        default: String(localized: "Incognito")
        }
    }
}

/// The Mode sheet: this chat's Approvals, model and effort, and run settings, as an inset grouped
/// list at half height that pulls up to full. The desktop's saved modes join it once the computer
/// sends them to phones (spec/phone/phone-composer-mode-line.md).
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

    /// The chat's own Approvals level, else what new chats on its computer get.
    @MainActor static func mode(_ chat: ChatModel, app: AppModel, store: ComputersStore) -> PcSettings.ChatMode {
        chat.session?.mode.flatMap(PcSettings.ChatMode.init(rawValue:)) ?? app.prefs.newChatTools(computer: store.activeId, settings: store.pcSettings)
    }

    var body: some View {
        let mode = Self.mode(chat, app: app, store: store)
        let levels = catalogEffort(store, chat.providerId, chat.modelId)?.levels ?? []
        let level = chat.effort.flatMap { levels.firstIndex(of: $0) }
        NavigationStack {
            List {
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(palette.danger)
                }
                // The line stays enabled mid-reply (android-density-and-shape-design-v3.html): a change saves
                // to the chat at once, and the running reply keeps what it started with.
                if chat.running {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("A reply is running: it keeps the settings it started with. The next message uses these.")
                            .font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 4)
                        Button("Stop reply") { chat.abort() }
                            .font(.footnote.weight(.semibold)).foregroundStyle(palette.danger)
                            .buttonStyle(.plain).frame(minHeight: 44)
                            .accessibilityIdentifier("mode.stopReply")
                    }
                    .listRowBackground(Color.clear)
                }
                if !chat.isImageChat && prefs.shows("asks") {
                    Section("Approvals") {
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
                                Text("Where it runs")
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
            }
            .scrollContentBackground(.hidden)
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
        .task { await store.loadAllModels() }
        .accessibilityIdentifier("mode.sheet")
    }

    /// The Approvals segments' short names: the full ones don't fit three across on a phone.
    static func segmentName(_ mode: PcSettings.ChatMode) -> String {
        mode == .guardrails ? String(localized: "When it matters") : SimpleMode.asksName(mode)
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
