import NekkoKit
import NekkoProtocol
import SwiftUI

/// A folder or repository in one glyph: its provider's mark, or a folder.
private struct FolderMark: View {
    let folder: WorkspaceFolder
    @Environment(\.palette) private var palette

    var body: some View {
        Group {
            if let repo = folder.repo { RepoMark(provider: repo.provider, size: 18) } else { Image(systemName: "folder").foregroundStyle(palette.inkSoft) }
        }
        .frame(width: 20)
    }
}

/// The main folder's mark beside its name, when the chat has others too.
private struct MainTag: View {
    @Environment(\.palette) private var palette

    var body: some View { Text("main").font(.caption).foregroundStyle(palette.inkSoft).fixedSize() }
}

@MainActor private func connectedFolders(_ chat: any AdvancedChat, _ store: ComputersStore) -> [WorkspaceFolder] {
    ChatEnvironment.connected(store.workspaces, primary: chat.session?.workspaceId, supporting: chat.session?.supportingWorkspaceIds ?? [],
                              unknown: String(localized: "Saved folder"))
}

/// Whether `id` can be taken out from the phone: a started chat's main folder can't, and nothing can while a reply runs.
@MainActor private func removable(_ id: String, from chat: any AdvancedChat) -> Bool {
    !chat.running && (chat is NewChatSettings || id != chat.session?.workspaceId)
}

/// Configurations' Folders row and, under it, what the chat has: each folder and repository by name, main
/// first, with a way out (#5860). The desktop panel's list, at a phone's row height.
struct ConnectedFolderRows: View {
    let chat: any AdvancedChat
    var run: (@escaping () async throws -> Void) -> Void
    var open: () -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    /// The most it names before it says how many more, as on the desktop.
    private static let shown = 4

    var body: some View {
        let folders = connectedFolders(chat, store)
        Button(action: open) {
            ConfigRow(symbol: "folder", title: "Folders", detail: nil,
                      value: folders.isEmpty ? String(localized: "No folder") : String(localized: "Add or change"), opens: true, id: nil)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("configurations.folders")
        .listRowSeparator(folders.isEmpty ? .automatic : .hidden, edges: .bottom)
        ForEach(folders.prefix(Self.shown)) { f in
            HStack(spacing: 0) {
                FolderMark(folder: f).padding(.trailing, 12)
                HStack(spacing: 6) {
                    Text(verbatim: f.label).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                    if folders.count > 1 && f.id == chat.session?.workspaceId { MainTag() }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if removable(f.id, from: chat) {
                    RemoveButton(name: f.label) { run { try await chat.removeFolder(f.id) } }
                        .accessibilityIdentifier("connected.remove.\(f.id)")
                }
            }
            .padding(.leading, 32).frame(minHeight: 46)
            .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 8))
            .listRowSeparator(.hidden, edges: f.id == folders.last?.id ? .top : .all)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("connected.\(f.id)")
        }
        if folders.count > Self.shown {
            Text("and \(folders.count - Self.shown) more").font(.subheadline).foregroundStyle(palette.inkSoft)
                .padding(.leading, 64).frame(minHeight: 32)
                .listRowSeparator(.hidden, edges: .top)
                .accessibilityIdentifier("connected.more")
        }
    }
}

private struct RemoveButton: View {
    let name: String
    var action: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkSoft)
                // iOS draws a half-height sheet at 0.96, so 44 would be 42 on screen.
                .frame(width: 46, height: 46).contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel("Remove \(name) from this chat")
    }
}

/// The chat's folders and repositories (#5860): what is in the chat first, main one on top, then the saved ones
/// that could join it, then a typed path or, in a started chat, a repository to clone. The star connects one in every
/// new chat. A started chat's main folder is set when it starts, so only New chat can change it.
struct ChatFoldersSheet: View {
    let chat: any AdvancedChat
    @Environment(ComputersStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var error: String?
    /// The folder being added, removed or starred; `typed` for the path.
    @State private var working: String?
    @State private var typing = false
    @State private var path = ""
    @State private var browsing = false
    @FocusState private var pathFocused: Bool
    private static let typed = "typed"

    private var newChat: NewChatSettings? { chat as? NewChatSettings }
    private var main: String? { chat.session?.workspaceId }

    var body: some View {
        let inChat = connectedFolders(chat, store)
        let others = ChatEnvironment.pickable(store.workspaces, primary: main, supporting: chat.session?.supportingWorkspaceIds ?? [])
        let repositories = others.filter { $0.repo != nil }
        NavigationStack {
            List {
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger)
                        .accessibilityIdentifier("folders.error")
                }
                Section {
                    if inChat.isEmpty { Text("No folder").foregroundStyle(palette.inkSoft).frame(minHeight: 44).accessibilityIdentifier("folders.none") }
                    ForEach(inChat) { f in connectedRow(f, of: inChat.count) }
                    if let newChat, inChat.count > 1 { mainMenu(inChat, newChat) }
                } header: {
                    Text(inChat.isEmpty ? "In this chat" : "In this chat \(inChat.count)")
                } footer: {
                    if chat.running { Text("Folders can change once the reply finishes.") }
                    else if newChat == nil && main != nil { Text("The main folder is set when the chat starts.") }
                }
                Section("Folders") {
                    ForEach(others.filter { $0.repo == nil }) { f in otherRow(f) }
                    if typing { pathRow } else {
                        Button { typing = true; pathFocused = true } label: { addLabel("Add a folder") }
                            .disabled(blocked).accessibilityIdentifier("folders.add")
                    }
                }
                if !repositories.isEmpty || chat is ChatModel {
                    Section("Repositories") {
                        ForEach(repositories) { f in otherRow(f) }
                        if chat is ChatModel {
                            Button { browsing = true } label: { addLabel("Add a repository") }
                                .disabled(blocked).accessibilityIdentifier("folders.addRepository")
                        }
                    }
                }
                if !store.workspaces.isEmpty {
                    Text("Starred ones are connected in every new chat.").font(.footnote).foregroundStyle(palette.inkSoft)
                        .listRowBackground(Color.clear).accessibilityIdentifier("folders.starred")
                }
            }
            .listSectionSpacing(.compact)
            .scrollContentBackground(.hidden)
            .background(palette.paper)
            .navigationTitle("Folders")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .accessibilityIdentifier("folders.sheet")
        }
        .presentationBackground(palette.paper)
        // The computer's list may have changed since the phone last read it; the saved one shows until then.
        .task { if store.conn == .online { _ = try? await store.refreshWorkspaces() } }
        .sheet(isPresented: $browsing) {
            if let open = chat as? ChatModel {
                RepositoryPicker { repo in
                    _ = try await open.addRepository(repo)
                    browsing = false
                }
            }
        }
    }

    private var blocked: Bool { chat.running || working != nil }

    private func connectedRow(_ f: WorkspaceFolder, of count: Int) -> some View {
        HStack(spacing: 0) {
            name(f, main: count > 1 && f.id == main).frame(maxWidth: .infinity, alignment: .leading).padding(.trailing, 4)
            star(f)
            if removable(f.id, from: chat) {
                RemoveButton(name: f.label) { act(f.id) { try await chat.removeFolder(f.id) } }
                    .disabled(blocked).accessibilityIdentifier("folders.remove.\(f.id)")
            } else if count > 1 {
                // The main folder's star stays in line with the others.
                Color.clear.frame(width: 46, height: 1)
            }
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 4, trailing: 8))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("folders.\(f.id)")
    }

    private func otherRow(_ f: WorkspaceFolder) -> some View {
        HStack(spacing: 0) {
            Button { act(f.id) { _ = try await chat.addSavedFolder(f) } } label: {
                HStack(spacing: 8) {
                    name(f, main: false)
                    Spacer(minLength: 0)
                    if working == f.id { ProgressView().controlSize(.small) }
                    else { Image(systemName: "plus").font(.footnote.weight(.semibold)).foregroundStyle(palette.accent) }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless).disabled(blocked)
            .accessibilityHint("Adds it to this chat")
            .accessibilityIdentifier("folders.other.\(f.id)")
            star(f)
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 4, trailing: 8))
    }

    private func name(_ f: WorkspaceFolder, main: Bool) -> some View {
        HStack(spacing: 12) {
            FolderMark(folder: f)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(verbatim: f.label).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                    if main { MainTag() }
                }
                if let path = f.path, !path.isEmpty {
                    Text(verbatim: path).font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1).truncationMode(.middle)
                }
            }
        }
        .frame(minHeight: 44)
    }

    private func star(_ f: WorkspaceFolder) -> some View {
        let starred = store.pcSettings.defaultWorkspaceIds.contains(f.id)
        return Button { act(f.id) { try await store.setDefaultWorkspace(f.id, included: !starred) } } label: {
            Image(systemName: starred ? "star.fill" : "star").foregroundStyle(starred ? palette.accent : palette.inkSoft)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.borderless).disabled(working != nil || store.conn != .online)
        .accessibilityLabel(starred ? "Stop starting new chats with \(f.label)" : "Start new chats with \(f.label)")
        .accessibilityIdentifier("folders.star.\(f.id)")
    }

    /// New chat only: which of the chat's folders the agent starts in.
    private func mainMenu(_ folders: [WorkspaceFolder], _ newChat: NewChatSettings) -> some View {
        Menu {
            Picker("Main folder", selection: Binding(get: { main ?? "" }, set: { newChat.makeMain($0) })) {
                ForEach(folders) { f in Text(verbatim: f.label).tag(f.id) }
            }
        } label: {
            ConfigurationMenuRow(title: "Main folder", value: folders.first { $0.id == main }?.label ?? "") { Image(systemName: "house") }
        }
        .accessibilityLabel("Main folder")
        .accessibilityValue(folders.first { $0.id == main }?.label ?? "")
        .accessibilityIdentifier("newChat.folder")
    }

    /// A phone can't browse the computer's disk (`dir:list` is never allowed), so another folder is typed.
    private var pathRow: some View {
        HStack(spacing: 8) {
            TextField("Folder path on the computer", text: $path)
                .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                .submitLabel(.done).onSubmit(addPath).focused($pathFocused)
                .accessibilityIdentifier("folders.path")
            if working == Self.typed { ProgressView().controlSize(.small) } else {
                Button("Add", action: addPath).buttonStyle(.borderless).frame(minWidth: 44, minHeight: 44)
                    .disabled(blocked || path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("folders.path.add")
            }
        }
        .frame(minHeight: 44)
    }

    private func addLabel(_ title: LocalizedStringKey) -> some View {
        Label(title, systemImage: "plus").foregroundStyle(palette.accent).frame(minHeight: 44)
    }

    private func addPath() {
        let p = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !p.isEmpty else { return }
        act(Self.typed) {
            _ = try await chat.addTypedFolder(p)
            path = ""
            typing = false
        }
    }

    private func act(_ id: String, _ work: @escaping () async throws -> Void) {
        guard working == nil else { return }
        working = id
        error = nil
        Task {
            defer { working = nil }
            do { try await work() } catch { self.error = error.localizedDescription }
        }
    }
}
