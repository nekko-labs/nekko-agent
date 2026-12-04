import NekkoKit
import NekkoProtocol
import SwiftUI

/// The repositories the computer's connected GitHub or GitLab account can reach (`repos:list`),
/// each one tapped to be cloned onto the computer and added to this chat (`repos:clone`, a
/// Change: Face ID or the passcode). Phones cannot connect a provider or choose the
/// repositories folder; both are said plainly (decision 0136, #2415).
struct RepositoryPicker: View {
    /// Adds the repository to the chat; throws `RepoFolderNeeded` when the computer has no repositories folder.
    var add: (RemoteRepo) async throws -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var list: RepoList?
    @State private var loading = true
    @State private var loadError: String?
    @State private var adding: String?
    @State private var problem: String?
    @State private var needsFolder = false

    var body: some View {
        NavigationStack {
            List {
                if needsFolder {
                    Label { Text("Choose where repositories sync on your computer first: Settings › General › Repositories folder.") }
                        icon: { Image(systemName: "folder.badge.questionmark") }
                        .font(.footnote).foregroundStyle(palette.warning)
                        .accessibilityIdentifier("repos.needsFolder")
                }
                if let problem {
                    Label(problem, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger)
                        .accessibilityIdentifier("repos.error")
                }
                if let loadError {
                    Label(loadError, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger)
                } else if let list {
                    ForEach(list.providers.filter { $0.error != nil }, id: \.kind) { p in
                        Label("\(p.kind.name): \(p.error ?? "")", systemImage: "exclamationmark.triangle")
                            .font(.footnote).foregroundStyle(palette.warning)
                    }
                    if list.noProvider {
                        Text("Connect GitHub or GitLab in Connectors on your computer.").foregroundStyle(palette.inkSoft)
                            .accessibilityIdentifier("repos.noProvider")
                    } else if list.repos.isEmpty && list.errors.isEmpty {
                        Text("No repositories found.").foregroundStyle(palette.inkSoft)
                    }
                    ForEach(list.repos) { repo in row(repo) }
                } else if loading {
                    HStack { Spacer(); ProgressView(); Spacer() }
                }
            }
            .appBackground()
            .navigationTitle("Repositories")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: Text("Search repositories"))
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(adding != nil) } }
            .task(id: query) { await load() }
            .accessibilityIdentifier("repos.list")
        }
    }

    private func row(_ repo: RemoteRepo) -> some View {
        Button { pick(repo) } label: {
            HStack(alignment: .top, spacing: 12) {
                mark(repo.provider)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(repo.fullName).font(.body.weight(.medium)).foregroundStyle(palette.ink)
                        if repo.isPrivate {
                            Label("Private", systemImage: "lock.fill").font(.caption2).foregroundStyle(palette.inkSoft)
                        }
                    }
                    if !repo.description.isEmpty {
                        Text(repo.description).font(.caption).foregroundStyle(palette.inkSoft).lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
                if adding == repo.id {
                    HStack(spacing: 6) { ProgressView().controlSize(.small); Text("Adding…").font(.caption) }
                        .foregroundStyle(palette.inkSoft)
                }
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(adding != nil)
        .accessibilityHint("Add repository")
        .accessibilityIdentifier("repos.row")
    }

    /// GitHub's mark is monochrome (the ink); GitLab keeps its colours, as the connector cards do.
    private func mark(_ provider: RepoProvider) -> some View {
        Image("connector-\(provider.rawValue)")
            .renderingMode(provider == .github ? .template : .original)
            .resizable().scaledToFit().foregroundStyle(palette.ink)
            .frame(width: 22, height: 22).accessibilityLabel(provider.name)
    }

    private func load() async {
        if !query.isEmpty {
            try? await Task.sleep(nanoseconds: 350_000_000)
            if Task.isCancelled { return }
        }
        loading = true
        defer { loading = false }
        do {
            let found = try await store.listRepos(search: query)
            if Task.isCancelled { return }
            list = found
            loadError = nil
        } catch {
            if Task.isCancelled { return }
            loadError = error.localizedDescription
        }
    }

    private func pick(_ repo: RemoteRepo) {
        guard adding == nil else { return }
        adding = repo.id
        problem = nil
        needsFolder = false
        Task {
            defer { adding = nil }
            do { try await add(repo) }
            catch is RepoFolderNeeded { needsFolder = true }
            catch { problem = error.localizedDescription }
        }
    }
}
