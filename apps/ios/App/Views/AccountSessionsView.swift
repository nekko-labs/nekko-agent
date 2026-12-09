import NekkoKit
import SwiftUI

/// Account > Signed-in devices: list of active sessions with sign-out per
/// device and "Sign out all other devices". Uses GET /v1/account/sessions,
/// DELETE /v1/account/sessions/:id and POST /v1/account/sessions/revoke-others.
struct AccountSessionsView: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @State private var sessions: [CloudSync.AccountSession] = []
    @State private var loading = false
    @State private var revoking: Set<String> = []
    @State private var revokingAll = false
    @State private var error: String?
    @State private var confirmRevokeAll = false

    var body: some View {
        List {
            if loading {
                Section {
                    HStack { Spacer(); ProgressView(); Spacer() }
                        .listRowBackground(Color.clear)
                }
            } else {
                Section {
                    ForEach(sessions) { session in
                        SessionRow(session: session, revoking: revoking.contains(session.id)) {
                            Task { await revoke(session.id) }
                        }
                    }
                } header: { SectionHeader("Active sessions") } footer: {
                    Text("Each entry is one signed-in device or integration. Signing out removes its access but keeps the device's local data.")
                        .foregroundStyle(palette.inkSoft)
                }

                if sessions.filter({ !$0.isCurrent }).count > 0 {
                    Section {
                        Button("Sign out all other devices", role: .destructive) { confirmRevokeAll = true }
                            .disabled(revokingAll)
                            .accessibilityIdentifier("account.sessions.revokeAll")
                    }
                }
            }
            if let error {
                Section {
                    Text(error).font(.footnote).foregroundStyle(palette.danger)
                }
            }
        }
        .listStyle(.plain)
        .listRowSeparator(.hidden)
        .listSectionSeparator(.hidden)
        .listSectionSpacing(20)
        .appBackground()
        .navigationTitle("Signed-in devices")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .confirmationDialog("Sign out all other devices?", isPresented: $confirmRevokeAll, titleVisibility: .visible) {
            Button("Sign out all other devices", role: .destructive) { Task { await revokeAll() } }
        } message: {
            Text("Every other signed-in device or integration will lose access immediately.")
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do { sessions = try await cloud.fetchSessions(); error = nil }
        catch { self.error = (error as? CloudError)?.message ?? error.localizedDescription }
    }

    private func revoke(_ id: String) async {
        guard !revoking.contains(id) else { return }
        revoking.insert(id)
        defer { revoking.remove(id) }
        do {
            try await cloud.revokeSession(id: id)
            sessions.removeAll { $0.id == id }
            error = nil
        } catch {
            self.error = (error as? CloudError)?.message ?? error.localizedDescription
        }
    }

    private func revokeAll() async {
        revokingAll = true
        defer { revokingAll = false }
        do {
            try await cloud.revokeOtherSessions()
            sessions = sessions.filter(\.isCurrent)
            error = nil
        } catch {
            self.error = (error as? CloudError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: Session row

private struct SessionRow: View {
    let session: CloudSync.AccountSession
    let revoking: Bool
    let onSignOut: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(session.label ?? "Device")
                        .foregroundStyle(palette.ink)
                    if session.isCurrent {
                        Text("This iPhone")
                            .font(.caption2)
                            .foregroundStyle(palette.accent)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(palette.accent.opacity(0.12), in: Capsule())
                    }
                }
                if let last = session.lastUsedAt {
                    Text("Last active \(last.formatted(.relative(presentation: .named)))")
                        .font(.caption)
                        .foregroundStyle(palette.inkFaint)
                }
            }
            Spacer()
            if !session.isCurrent {
                if revoking {
                    ProgressView().controlSize(.small)
                } else {
                    Button("Sign out") { onSignOut() }
                        .font(.footnote)
                        .foregroundStyle(palette.danger)
                        .accessibilityIdentifier("account.sessions.revoke.\(session.id)")
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}
