import NekkoKit
import SwiftUI

/// Account > Close or delete account.
///
/// Presents two options:
///  - Close account: 14-day grace period (POST /v1/account/closure). Apple 5.1.1(v).
///  - Delete account now: immediate hard deletion (DELETE /v1/account), requiring
///    the user to type their email address to confirm.
///
/// Tax-law note shown to both: invoices are kept for 7 years even after deletion.
struct AccountClosureView: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var showCloseConfirm = false
    @State private var showDeleteConfirm = false

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    Text("What is deleted")
                        .font(.headline)
                        .foregroundStyle(palette.ink)
                    Text("Your Nekko account, email, sign-in connection, end-to-end encrypted sync data and cloud machine history.")
                        .font(.body)
                        .foregroundStyle(palette.inkSoft)
                    Text("What is kept")
                        .font(.headline)
                        .foregroundStyle(palette.ink)
                    Text("Invoices and receipts are retained for 7 years as required by tax law. They are unlinked from your email address.")
                        .font(.body)
                        .foregroundStyle(palette.inkSoft)
                }
                .listRowBackground(Color.clear)
            }

            Section {
                Button {
                    showCloseConfirm = true
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Close account")
                            .foregroundStyle(palette.ink)
                        Text("14-day grace period. Reopen by signing in.")
                            .font(.caption)
                            .foregroundStyle(palette.inkFaint)
                    }
                }
                .accessibilityIdentifier("account.closure.close")
            } header: { SectionHeader("Grace period") } footer: {
                Text("Your account is marked for deletion. You can reopen it at any time within 14 days by signing in. After 14 days it is permanently deleted.")
                    .foregroundStyle(palette.inkSoft)
            }

            Section {
                Button {
                    showDeleteConfirm = true
                } label: {
                    Text("Delete account now")
                        .foregroundStyle(palette.danger)
                }
                .accessibilityIdentifier("account.closure.delete")
            } header: { SectionHeader("Delete immediately") } footer: {
                Text("Your account and all associated data are deleted without a grace period. This cannot be undone.")
                    .foregroundStyle(palette.inkSoft)
            }
        }
        .listStyle(.plain)
        .listRowSeparator(.hidden)
        .listSectionSeparator(.hidden)
        .listSectionSpacing(20)
        .appBackground()
        .navigationTitle("Close or delete account")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showCloseConfirm) { CloseAccountSheet() }
        .sheet(isPresented: $showDeleteConfirm) { DeleteAccountSheet() }
    }
}

// MARK: Close account sheet (14-day grace)

private struct CloseAccountSheet: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Image(systemName: "clock.badge.exclamationmark")
                    .font(.system(size: 48))
                    .foregroundStyle(palette.warning)
                Text("Close your account?")
                    .font(.title2.weight(.bold))
                    .foregroundStyle(palette.ink)
                Text("Your account will be marked for deletion and you will be signed out everywhere.\n\nYou have 14 days to reopen it by signing in. After that, it is permanently deleted.")
                    .font(.body)
                    .foregroundStyle(palette.inkSoft)
                    .multilineTextAlignment(.center)

                if let error {
                    Text(error).font(.footnote).foregroundStyle(palette.danger).multilineTextAlignment(.center)
                }

                Spacer()

                VStack(spacing: 12) {
                    Button {
                        Task { await close() }
                    } label: {
                        HStack {
                            if busy { ProgressView().tint(.white) }
                            Text(busy ? "Closing account..." : "Close account")
                                .frame(maxWidth: .infinity)
                        }
                        .frame(minHeight: 50)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(palette.warning)
                    .disabled(busy)
                    .accessibilityIdentifier("account.closure.close.confirm")

                    Button("Keep my account") { dismiss() }
                        .foregroundStyle(palette.ink)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("account.closure.close.cancel")
                }
            }
            .padding(24)
            .background { AppBackdrop() }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func close() async {
        busy = true
        defer { busy = false }
        do {
            _ = try await cloud.closeAccount()
            dismiss()
        } catch {
            self.error = (error as? CloudError)?.message ?? error.localizedDescription
        }
    }
}

// MARK: Delete account sheet (immediate)

private struct DeleteAccountSheet: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var typedEmail = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    private var expectedEmail: String { cloud.account?.email ?? "" }
    private var emailMatches: Bool { typedEmail.trimmingCharacters(in: .whitespaces).lowercased() == expectedEmail.lowercased() }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 48))
                        .foregroundStyle(palette.danger)
                    Text("Delete your account?")
                        .font(.title2.weight(.bold))
                        .foregroundStyle(palette.ink)
                    Text("This immediately and permanently deletes your account, sign-in connection and all synced data. Invoices are kept for 7 years as required by tax law.\n\nThis cannot be undone.")
                        .font(.body)
                        .foregroundStyle(palette.inkSoft)
                        .multilineTextAlignment(.center)

                    VStack(alignment: .leading, spacing: 8) {
                        Text("Type your email address to confirm:")
                            .font(.subheadline)
                            .foregroundStyle(palette.ink)
                        Text(expectedEmail)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(palette.inkSoft)
                        TextField("Your email address", text: $typedEmail)
                            .textContentType(.emailAddress)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(12)
                            .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(focused ? palette.accent : palette.line))
                            .focused($focused)
                            .accessibilityIdentifier("account.closure.delete.email")
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    if let error {
                        Text(error).font(.footnote).foregroundStyle(palette.danger).multilineTextAlignment(.center)
                    }

                    VStack(spacing: 12) {
                        Button {
                            Task { await delete() }
                        } label: {
                            HStack {
                                if busy { ProgressView().tint(.white) }
                                Text(busy ? "Deleting..." : "Delete my account")
                                    .frame(maxWidth: .infinity)
                            }
                            .frame(minHeight: 50)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(palette.danger)
                        .disabled(!emailMatches || busy)
                        .accessibilityIdentifier("account.closure.delete.confirm")

                        Button("Keep my account") { dismiss() }
                            .foregroundStyle(palette.ink)
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("account.closure.delete.cancel")
                    }
                }
                .padding(24)
            }
            .background { AppBackdrop() }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .onAppear { focused = true }
    }

    private func delete() async {
        guard emailMatches else { return }
        busy = true
        defer { busy = false }
        do {
            try await cloud.deleteAccount()
            dismiss()
        } catch {
            self.error = (error as? CloudError)?.message ?? error.localizedDescription
        }
    }
}
