import NekkoKit
import NekkoProtocol
import SwiftUI

/// Advanced's own settings for a chat, open or not yet started (New chat, #5724): every row of the desktop's Advanced Configurations panel, in its
/// order and groups (Environment, Privacy, Approach), each changeable from the phone (#5707). A row that
/// can't change from here, or not with these settings, stays and says why, as the desktop's does.
/// The groups are `configurations-panel-simple-detailed-design.html`'s narrow layout, as an inset list.
struct AdvancedChatSettings: View {
    let chat: any AdvancedChat
    let mode: PcSettings.ChatMode
    var pickMode: (PcSettings.ChatMode) -> Void
    /// Runs a change and shows what went wrong over the list.
    var run: (@escaping () async throws -> Void) -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    /// The list a row opens; the sheet shows it (`AdvancedChatSheet`), presented by the Configurations sheet.
    @Binding var open: Open?
    /// New chat's Run on menu, in place of the row that says where a started chat runs.
    var runOn: AnyView? = nil

    enum Open: String, Identifiable {
        case skills, prompts, tools, mcp, connectors, folders, grants
        var id: String { rawValue }
    }

    private var facts: ChatConfigurationRules.Facts { Self.facts(chat, store: store) }

    @MainActor static func facts(_ chat: any AdvancedChat, store: ComputersStore) -> ChatConfigurationRules.Facts {
        let s = chat.session
        let ro = chat.runOptions
        let provider = store.providers.first { $0.id == chat.providerId }
        return ChatConfigurationRules.Facts(
            sandbox: s?.executionMode == "sandbox", incognito: ro["incognito"]?.bool == true, offline: ro["offline"]?.bool == true,
            cloudModel: provider.map { !$0.isLocal } ?? false,
            // A provider the phone can't place runs Nekko's own engine; only Claude Code and agent apps lock rows.
            engine: .of(providerKind: provider?.kind ?? ""),
            computerStrategy: store.pcSettings.orchestrationStrategy,
            spawnAgentOff: chat.disabledTools.contains("spawn_agent"),
            started: !(s?.messages.isEmpty ?? true) || chat.running)
    }

    var body: some View {
        let f = facts
        let s = chat.session
        Section("Environment") {
            if let runOn {
                runOn
                if f.sandbox {
                    ConfigRow(symbol: "shippingbox", title: "Sandbox", detail: String(localized: "This computer starts new chats in a container. Pick another configuration to leave it."), id: "configurations.sandbox")
                }
            } else {
                ConfigRow(symbol: f.sandbox ? "shippingbox" : "desktopcomputer", title: "Run on",
                          detail: f.sandbox ? String(localized: "A container on the computer. Set up and left on the computer.")
                              : String(localized: "Set when the chat starts. Start a new chat to run on another computer."),
                          value: f.sandbox ? String(localized: "Sandbox") : store.active?.name ?? "", id: "configurations.runOn")
            }
            ConfigSwitch(symbol: "arrow.triangle.branch", title: "Use worktrees",
                         detail: ChatConfigurationRules.worktreeLock(f) ?? String(localized: "Edits land in a separate Git checkout, so your branch stays clean."),
                         isOn: s?.executionMode == "worktree", locked: ChatConfigurationRules.worktreeLock(f) != nil, id: "run.gitIsolation") { on in
                run { try await chat.setRunOption("gitIsolation", .bool(on)) }
            }
            Button { open = .folders } label: {
                ConfigRow(symbol: "folder", title: "Folders", detail: nil, value: folderNames, opens: true, id: nil)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("configurations.folders")
            ConfigChoice(symbol: "brain", title: "Memory", detail: ChatConfigurationRules.memoryLock(f) ?? memoryDetail,
                         options: [("all", String(localized: "Everything")), ("project", String(localized: "Project")), ("off", String(localized: "Off"))],
                         selection: chat.runOptions["memory"]?.string ?? "all", locked: ChatConfigurationRules.memoryLock(f) != nil, id: "run.memory") { v in
                run { try await chat.setRunOption("memory", .string(v)) }
            }
        }
        Section("Run with every chat") {
            Button { open = .skills } label: {
                let n = s?.approachSkills?.count ?? 0
                ConfigRow(symbol: "sparkles", title: "Skills", detail: nil, value: n == 0 ? String(localized: "None") : String(localized: "\(n) added"), opens: true, id: nil)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("configurations.skills")
            Button { open = .prompts } label: {
                let n = s?.savedPromptIds.count ?? 0
                ConfigRow(symbol: "doc.text", title: "Saved prompt", detail: nil,
                          value: ChatConfigurationRules.savedPromptsLock(f) ?? (n == 0 ? String(localized: "None") : String(localized: "\(n) added")), opens: true, id: nil)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("configurations.prompts")
        }
        Section("Privacy") {
            ConfigSwitch(symbol: "eye.slash", title: "Incognito", detail: String(localized: "This chat is not saved to your history."),
                         isOn: f.incognito, warns: f.incognito, id: "run.incognito") { on in
                run { try await chat.setRunOption("incognito", .bool(on)) }
            }
            let readLock = ChatConfigurationRules.readOtherChatsLock(f)
            ConfigSwitch(symbol: "bubble.left.and.bubble.right", title: "Read other chats",
                         detail: readLock ?? String(localized: "The agent can search and read your other saved chats on the computer."),
                         isOn: s?.readOtherChats != false && readLock == nil, locked: readLock != nil, id: "run.readOtherChats") { on in
                run { try await chat.setRunOption("readOtherChats", .bool(on)) }
            }
            let netLock = ChatConfigurationRules.internetLock(f)
            ConfigSwitch(symbol: f.offline ? "network.slash" : "network", title: "Internet access",
                         detail: netLock ?? (f.offline ? String(localized: "Blocked: online tools, connectors and MCP are off.") : String(localized: "Web tools, connectors and MCP can reach the internet.")),
                         isOn: !f.offline, locked: netLock != nil, id: "run.offline") { on in
                run { try await chat.setRunOption("offline", .bool(!on)) }
            }
            if prefs.shows("asks") { approvals(sandboxed: f.sandbox) }
            Button { open = .tools } label: {
                ConfigRow(symbol: "wrench.and.screwdriver", title: "Tools", detail: nil,
                          value: chat.disabledTools.isEmpty ? String(localized: "All on") : String(localized: "\(chat.disabledTools.count) off"), opens: true, id: nil)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("run.disabledTools")
            Button { open = .mcp } label: {
                ConfigRow(symbol: "server.rack", title: "MCP servers", detail: nil, value: mcpValue(f), opens: true, id: nil)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("configurations.mcp")
            Button { open = .connectors } label: {
                ConfigRow(symbol: "powerplug", title: "Connectors", detail: nil, value: connectorsValue(f), opens: true, id: nil)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("configurations.connectors")
            if chat.hasGrants {
                Button { open = .grants } label: {
                    ConfigRow(symbol: "checkmark.shield", title: "Allowed without asking", detail: nil,
                              value: "\(chat.allowedMcpTools.count + chat.knownRecipients.count)", opens: true, id: nil)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("run.grants")
            }
        }
        Section("Approach") {
            let orchestrationLock = ChatConfigurationRules.orchestrationLock(f)
            ConfigChoice(symbol: "point.topleft.down.to.point.bottomright.curvepath", title: "Orchestration mode",
                         detail: orchestrationLock ?? String(localized: "Whether the agent hands parts of the work to subagents."),
                         options: OrchestrationChoice.allCases.map { ($0.rawValue, $0.label) },
                         selection: OrchestrationChoice.effective(chat: s?.orchestrationMode, computer: store.pcSettings.orchestrationStrategy).rawValue,
                         locked: orchestrationLock != nil, id: "run.orchestrationMode") { v in
                run { try await chat.setRunOption("orchestrationMode", .string(v)) }
            }
            let codeLock = ChatConfigurationRules.codeModeLock(f)
            ConfigSwitch(symbol: "chevron.left.forwardslash.chevron.right", title: "Code mode",
                         detail: codeLock ?? String(localized: "The model writes code that calls your tools, so long tool lists cost far fewer tokens."),
                         isOn: codeLock == nil && ChatConfigurationRules.codeMode(toolApproach: chat.runOptions["toolApproach"]?.string),
                         locked: codeLock != nil, id: "run.toolApproach") { on in
                run { try await chat.setRunOption("toolApproach", .string(on ? "code" : "list")) }
            }
        }
        // Where the chat's models run sits with the model picker on the desktop; a phone sets it here.
        Section("Models") {
            ConfigSwitch(symbol: "wand.and.stars", title: "Choose the model automatically", detail: nil,
                         isOn: chat.runOptions["autoModel"]?.bool == true, id: "run.autoModel") { on in
                run { try await chat.setRunOption("autoModel", .bool(on)) }
            }
            ConfigSwitch(symbol: "cloud", title: "Cloud only", detail: nil, isOn: chat.runOptions["cloudOnly"]?.bool == true, id: "run.cloudOnly") { on in
                run { try await chat.setRunOption("cloudOnly", .bool(on)) }
            }
        }
    }

    @ViewBuilder private func approvals(sandboxed: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label { Text("Approvals").foregroundStyle(palette.ink) } icon: { Image(systemName: "shield").foregroundStyle(palette.inkSoft) }
            if sandboxed {
                // The computer forces Ask in a sandbox: nothing to pick.
                Text("Always ask in a Sandbox").font(.footnote).foregroundStyle(palette.inkSoft)
            } else {
                Picker("Approvals", selection: Binding(get: { mode }, set: pickMode)) {
                    ForEach(PcSettings.ChatMode.allCases, id: \.self) { m in
                        Text(ChatConfigurationsSheet.segmentName(m)).tag(m).accessibilityLabel(SimpleMode.asksName(m))
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            }
        }
        .padding(.vertical, 6)
        .accessibilityIdentifier("configurations.approvals")
    }

    private var memoryDetail: String {
        switch chat.runOptions["memory"]?.string ?? "all" {
        case "project": String(localized: "Only the notes for this chat’s folders.")
        case "off": String(localized: "No memory notes in this chat.")
        default: String(localized: "Your global notes and the notes for this chat’s folders.")
        }
    }

    private var folderNames: String {
        guard let s = chat.session else { return "" }
        let ids = (s.workspaceId.map { [$0] } ?? []) + s.supportingWorkspaceIds
        if ids.isEmpty { return String(localized: "No folder") }
        return ids.map { id in store.workspaces.first { $0.id == id }?.name ?? String(localized: "Saved folder") }.joined(separator: ", ")
    }

    private func mcpValue(_ f: ChatConfigurationRules.Facts) -> String {
        if let lock = ChatConfigurationRules.outsideLock(f) { return lock }
        guard let servers = store.pcSettings.mcpServers else { return String(localized: "Set on the computer") }
        let off = Set(chat.session?.disabledMcpServers ?? [])
        return ChatConfigurationRules.countOn(servers.filter { $0.enabled && !off.contains($0.id) }.count, of: servers.count)
    }

    private func connectorsValue(_ f: ChatConfigurationRules.Facts) -> String {
        if let lock = ChatConfigurationRules.outsideLock(f) { return lock }
        guard let kinds = store.pcSettings.connectors else { return String(localized: "Set on the computer") }
        let off = Set(chat.session?.disabledConnectors ?? [])
        return ChatConfigurationRules.countOn(kinds.filter { !off.contains($0) }.count, of: kinds.count)
    }

}

/// The list an Advanced row opens: Skills, Saved prompt, Tools, MCP servers, Connectors, Folders or what runs without asking.
struct AdvancedChatSheet: View {
    let chat: any AdvancedChat
    let which: AdvancedChatSettings.Open
    /// New chat's main folder menu, in place of the row that says which a started chat has.
    var mainFolder: AnyView? = nil
    @Environment(ComputersStore.self) private var store

    var body: some View {
        let f = AdvancedChatSettings.facts(chat, store: store)
        // New chat opens offline too: a list the phone could not read is not an empty one.
        let away: LocalizedStringKey? = store.conn == .online ? nil : "Reconnect to the computer to see this list."
        switch which {
        case .skills:
            PickList(title: "Skills", note: "Saved skills go into this chat’s system prompt, so every message has them.",
                     empty: away ?? "No saved skills yet. Install or save one on the computer’s Skills page.",
                     items: chat.skills.map { .init(id: $0.name, name: "/\($0.name)", detail: $0.description) },
                     picked: { chat.session?.approachSkills ?? [] }, set: { try await chat.setApproachSkill($0, on: $1) })
                .task { await chat.loadSkills() }
        case .prompts:
            PickList(title: "Saved prompt", note: ChatConfigurationRules.savedPromptsLock(f).map { _ in LocalizedStringKey("Sandbox chats skip saved prompts.") }
                        ?? "Saved prompts add their text to this chat’s system prompt, in the order you add them.",
                     empty: away ?? "No saved prompts yet. Save one from the composer on the computer.",
                     items: store.pcSettings.prompts.map { .init(id: $0.id, name: $0.name, detail: $0.body.replacingOccurrences(of: "\n", with: " ")) },
                     picked: { chat.session?.savedPromptIds ?? [] }, set: { try await chat.setSavedPrompt($0, on: $1) })
        case .tools:
            ToolsList(load: { try await chat.tools() }, disabled: { chat.disabledTools }, set: { try await chat.setTool($0, on: $1) })
        case .mcp:
            SwitchList(title: "MCP servers",
                       note: f.sandbox ? "MCP is unavailable in Sandbox." : f.offline ? "Internet is blocked for this chat, so MCP servers are off."
                           : "Which servers’ tools this chat sees. A server switched off here keeps running for other chats.",
                       empty: away ?? (store.pcSettings.mcpServers == nil ? "Update Nekko Agent on the computer to choose MCP servers from the phone." : "No MCP servers yet."),
                       items: (store.pcSettings.mcpServers ?? []).map {
                           .init(id: $0.id, name: $0.name, detail: $0.enabled ? nil : String(localized: "Off on the computer for every chat"), locked: !$0.enabled || f.sandbox || f.offline)
                       },
                       on: { id in !(chat.session?.disabledMcpServers ?? []).contains(id) }, set: { try await chat.setMcpServer($0, on: $1) })
        case .connectors:
            SwitchList(title: "Connectors",
                       note: f.sandbox ? "Connectors are off in Sandbox." : f.offline ? "Internet is blocked for this chat, so connectors are off."
                           : "Connected services add a few recent items to this chat’s context. Switch off the ones this chat should not read.",
                       empty: away ?? (store.pcSettings.connectors == nil ? "Update Nekko Agent on the computer to choose connectors from the phone." : "No connectors connected yet. Connect them on the computer."),
                       items: (store.pcSettings.connectors ?? []).map { .init(id: $0, name: ChatConfigurationRules.connectorName($0), detail: nil, locked: f.sandbox || f.offline) },
                       on: { kind in !(chat.session?.disabledConnectors ?? []).contains(kind) }, set: { try await chat.setConnector($0, on: $1) })
        case .folders:
            ChatFoldersSheet(chat: chat, mainFolder: mainFolder)
        case .grants:
            ChatGrantsList(tools: { chat.allowedMcpTools }, recipients: { chat.knownRecipients },
                           revokeTool: { try await chat.revokeAlwaysAllowed($0) },
                           forgetRecipient: { try await chat.forgetRecipient($0) })
        }
    }
}

/// A row with an icon, a title, an optional line under it and a value at the end; a chevron when it opens a list.
struct ConfigRow: View {
    let symbol: String
    let title: Text
    let detail: String?
    var value: String? = nil
    var opens = false
    /// Nil inside a button, which carries the id itself.
    let id: String?
    @Environment(\.palette) private var palette

    init(symbol: String, title: LocalizedStringKey, detail: String?, value: String? = nil, opens: Bool = false, id: String?) {
        self.init(symbol: symbol, text: Text(title), detail: detail, value: value, opens: opens, id: id)
    }

    /// A row named by something the person named (a folder): shown as it is, never looked up as a translation.
    init(symbol: String, text: Text, detail: String?, value: String? = nil, opens: Bool = false, id: String?) {
        self.symbol = symbol
        self.title = text
        self.detail = detail
        self.value = value
        self.opens = opens
        self.id = id
    }

    var body: some View {
        if let id {
            row.accessibilityElement(children: .combine).accessibilityIdentifier(id)
        } else {
            row
        }
    }

    private var row: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).foregroundStyle(palette.inkSoft).frame(width: 20)
            VStack(alignment: .leading, spacing: 2) {
                title.foregroundStyle(palette.ink)
                if let detail { Text(detail).font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true) }
            }
            Spacer(minLength: 8)
            if let value { Text(value).foregroundStyle(palette.inkSoft).lineLimit(1).truncationMode(.middle) }
            if opens { Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(palette.inkFaint) }
        }
        .frame(minHeight: 44).contentShape(Rectangle())
    }
}

/// A row with a switch. A locked one stays, off and faint, with its reason as the line under it.
struct ConfigSwitch: View {
    let symbol: String
    let title: LocalizedStringKey
    let detail: String?
    let isOn: Bool
    var locked = false
    /// Incognito on reads as a warning, as on the desktop (#2600).
    var warns = false
    let id: String
    var set: (Bool) -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        Toggle(isOn: Binding(get: { isOn }, set: set)) {
            HStack(spacing: 12) {
                Image(systemName: symbol).foregroundStyle(warns ? palette.warning : palette.inkSoft).frame(width: 20)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(locked ? palette.inkFaint : warns ? palette.warning : palette.ink)
                    if let detail { Text(detail).font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true) }
                }
            }
        }
        .tint(warns ? palette.warning : palette.accent)
        .disabled(locked)
        .frame(minHeight: 44)
        .accessibilityIdentifier(id)
    }
}

/// A row with a choice of a few values, as segments under its title (the desktop's tiles).
struct ConfigChoice: View {
    let symbol: String
    let title: LocalizedStringKey
    let detail: String?
    let options: [(String, String)]
    let selection: String
    var locked = false
    let id: String
    var set: (String) -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Image(systemName: symbol).foregroundStyle(palette.inkSoft).frame(width: 20)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(locked ? palette.inkFaint : palette.ink)
                    if let detail { Text(detail).font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true) }
                }
            }
            if !locked {
                Picker(selection: Binding(get: { selection }, set: { if $0 != selection { set($0) } })) {
                    ForEach(options, id: \.0) { Text($0.1).tag($0.0) }
                } label: { Text(title) }
                    .pickerStyle(.segmented)
                    .labelsHidden()
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}

/// Skills or saved prompts this chat always carries: tap one to add or remove it; the order added is the order they run in.
struct PickList: View {
    struct Item: Identifiable { let id: String; let name: String; let detail: String }
    let title: LocalizedStringKey
    let note: LocalizedStringKey
    let empty: LocalizedStringKey
    let items: [Item]
    /// Read in `body`, so the checks follow the chat as it reloads.
    let picked: () -> [String]
    let set: (String, Bool) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var busy: String?
    @State private var error: String?

    var body: some View {
        let chosen = picked()
        NavigationStack {
            List {
                if let error { Label(error, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(palette.danger) }
                Section {
                    if items.isEmpty { Text(empty).font(.footnote).foregroundStyle(palette.inkSoft) }
                    ForEach(items) { item in
                        let on = chosen.contains(item.id)
                        Button {
                            busy = item.id
                            error = nil
                            Task {
                                do { try await set(item.id, !on) } catch { self.error = error.localizedDescription }
                                busy = nil
                            }
                        } label: {
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.name).foregroundStyle(on ? palette.accent : palette.ink)
                                    if !item.detail.isEmpty { Text(item.detail).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(1) }
                                }
                                Spacer(minLength: 8)
                                if busy == item.id { ProgressView().controlSize(.small) }
                                else if on { Image(systemName: "checkmark").font(.footnote.weight(.semibold)).foregroundStyle(palette.accent) }
                            }
                            .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(busy != nil)
                        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
                        .accessibilityIdentifier("pick.\(item.id)")
                    }
                } footer: { Text(note) }
            }
            .scrollContentBackground(.hidden)
            .background(palette.paper)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationBackground(palette.paper)
    }
}

/// MCP servers or connectors, each with a switch for this chat. One that is off everywhere, or while the
/// chat can't reach outside, stays with its switch off.
struct SwitchList: View {
    struct Item: Identifiable { let id: String; let name: String; let detail: String?; let locked: Bool }
    let title: LocalizedStringKey
    let note: LocalizedStringKey
    let empty: LocalizedStringKey
    let items: [Item]
    let on: (String) -> Bool
    let set: (String, Bool) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let error { Label(error, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(palette.danger) }
                Section {
                    if items.isEmpty { Text(empty).font(.footnote).foregroundStyle(palette.inkSoft) }
                    ForEach(items) { item in
                        Toggle(isOn: Binding(get: { on(item.id) && !item.locked }, set: { next in
                            error = nil
                            Task { do { try await set(item.id, next) } catch { self.error = error.localizedDescription } }
                        })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.name).foregroundStyle(item.locked ? palette.inkFaint : palette.ink)
                                if let detail = item.detail { Text(detail).font(.footnote).foregroundStyle(palette.inkSoft) }
                            }
                        }
                        .tint(palette.accent)
                        .disabled(item.locked)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("switch.\(item.id)")
                    }
                } footer: { Text(note) }
            }
            .scrollContentBackground(.hidden)
            .background(palette.paper)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationBackground(palette.paper)
    }
}

/// The chat's folders: its main one first (set when the chat starts, so New chat can still pick it), then the others, which can be
/// taken out; Add a folder picks one of the computer's saved folders or types a path.
struct ChatFoldersSheet: View {
    let chat: any AdvancedChat
    var mainFolder: AnyView? = nil
    @Environment(ComputersStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var adding = false
    @State private var error: String?

    private func name(_ id: String) -> String { store.workspaces.first { $0.id == id }?.name ?? String(localized: "Saved folder") }

    var body: some View {
        let s = chat.session
        NavigationStack {
            List {
                if let error { Label(error, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(palette.danger) }
                Section {
                    if let mainFolder {
                        mainFolder
                    } else if let main = s?.workspaceId {
                        ConfigRow(symbol: "folder", text: Text(verbatim: name(main)), detail: String(localized: "Main folder, set when the chat starts"), id: "folders.main")
                    } else if s?.supportingWorkspaceIds.isEmpty ?? true {
                        Text("No folder").foregroundStyle(palette.inkSoft)
                    }
                    ForEach(s?.supportingWorkspaceIds ?? [], id: \.self) { id in
                        ConfigRow(symbol: "folder", text: Text(verbatim: name(id)), detail: nil, id: "folders.\(id)")
                            .swipeActions {
                                Button(role: .destructive) { remove(id) } label: { Label("Remove", systemImage: "minus.circle") }
                            }
                            .contextMenu { Button(role: .destructive) { remove(id) } label: { Label("Remove from this chat", systemImage: "minus.circle") } }
                    }
                    Button { adding = true } label: { Label("Add a folder", systemImage: "plus") }
                        .foregroundStyle(palette.accent)
                        .disabled(chat.running)
                        .accessibilityIdentifier("folders.add")
                } footer: {
                    Text(chat.running ? "Folders can change once the reply finishes." : "Swipe a folder to take it out of this chat.")
                }
            }
            .scrollContentBackground(.hidden)
            .background(palette.paper)
            .navigationTitle("Folders")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationBackground(palette.paper)
        .sheet(isPresented: $adding) {
            FolderPicker(load: { try await chat.foldersToPick() }, addSaved: { try await chat.addSavedFolder($0) },
                         addTyped: { try await chat.addTypedFolder($0) }) { _ in }
        }
    }

    private func remove(_ id: String) {
        error = nil
        Task { do { try await chat.removeFolder(id) } catch { self.error = error.localizedDescription } }
    }
}
