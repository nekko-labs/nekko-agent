import NekkoKit
import SwiftUI

/// Account > Email preferences: marketing and product-update consent toggles.
/// Uses GET /v1/account/profile to load and PUT /v1/account/profile to save.
struct AccountProfileView: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @State private var profile: CloudSync.AccountProfile?
    @State private var loading = false
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        List {
            if loading {
                Section {
                    HStack { Spacer(); ProgressView(); Spacer() }
                        .listRowBackground(Color.clear)
                }
            } else if let profile {
                Section {
                    Toggle(isOn: Binding(
                        get: { profile.marketing },
                        set: { v in Task { await update(marketing: v, productUpdates: profile.productUpdates) } }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Marketing emails").foregroundStyle(palette.ink)
                            Text("News, features and special offers").font(.caption).foregroundStyle(palette.inkFaint)
                        }
                    }
                    .disabled(saving)
                    .accessibilityIdentifier("account.profile.marketing")
                    Toggle(isOn: Binding(
                        get: { profile.productUpdates },
                        set: { v in Task { await update(marketing: profile.marketing, productUpdates: v) } }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Product updates").foregroundStyle(palette.ink)
                            Text("New features and release notes").font(.caption).foregroundStyle(palette.inkFaint)
                        }
                    }
                    .disabled(saving)
                    .accessibilityIdentifier("account.profile.productUpdates")
                } header: { SectionHeader("Email preferences") } footer: {
                    Text("You can withdraw consent at any time. Changes take effect within 48 hours.")
                        .foregroundStyle(palette.inkSoft)
                }
                if let error {
                    Section {
                        Text(error).font(.footnote).foregroundStyle(palette.danger)
                    }
                }
            } else if let error {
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
        .navigationTitle("Email preferences")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do { profile = try await cloud.fetchProfile(); error = nil }
        catch { self.error = (error as? CloudError)?.message ?? error.localizedDescription }
    }

    private func update(marketing: Bool, productUpdates: Bool) async {
        saving = true
        defer { saving = false }
        do {
            let updated = try await cloud.updateProfile(marketing: marketing, productUpdates: productUpdates)
            profile = updated
            error = nil
        } catch {
            self.error = (error as? CloudError)?.message ?? error.localizedDescription
        }
    }
}
