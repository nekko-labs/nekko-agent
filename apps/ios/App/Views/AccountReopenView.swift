import NekkoKit
import SwiftUI

/// Shown after sign-in when the account is in its 14-day grace period.
/// The user can reopen the account (POST /v1/account/closure/cancel) or
/// confirm closure and sign out.
struct AccountReopenView: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var error: String?

    private var deleteAt: Date? { cloud.account?.closing?.deleteAt }

    var body: some View {
        NavigationStack {
            VStack(spacing: 24) {
                Image(systemName: "clock.badge.exclamationmark")
                    .font(.system(size: 56))
                    .foregroundStyle(palette.warning)
                    .padding(.top, 32)

                VStack(spacing: 10) {
                    Text("Your account is closing")
                        .font(.title2.weight(.bold))
                        .foregroundStyle(palette.ink)
                    if let d = deleteAt {
                        Text("It will be permanently deleted \(d.formatted(.relative(presentation: .named))).")
                            .font(.body)
                            .foregroundStyle(palette.inkSoft)
                            .multilineTextAlignment(.center)
                    }
                    Text("Invoices are kept for 7 years as required by tax law.")
                        .font(.footnote)
                        .foregroundStyle(palette.inkFaint)
                        .multilineTextAlignment(.center)
                }

                if let error {
                    Text(error).font(.footnote).foregroundStyle(palette.danger).multilineTextAlignment(.center)
                }

                Spacer()

                VStack(spacing: 12) {
                    Button {
                        Task { await reopen() }
                    } label: {
                        HStack {
                            if busy { ProgressView().tint(.white) }
                            Text(busy ? "Reopening..." : "Reopen my account")
                                .frame(maxWidth: .infinity)
                        }
                        .frame(minHeight: 50)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(busy)
                    .accessibilityIdentifier("account.reopen.confirm")

                    Button("Keep it closed") {
                        Task { await cloud.signOut() }
                        dismiss()
                    }
                    .foregroundStyle(palette.inkSoft)
                    .frame(minHeight: 44)
                    .disabled(busy)
                    .accessibilityIdentifier("account.reopen.keepClosed")
                }
                .padding(.bottom, 24)
            }
            .padding(.horizontal, 32)
            .background { AppBackdrop() }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func reopen() async {
        busy = true
        defer { busy = false }
        do {
            try await cloud.cancelClosure()
            error = nil
            dismiss()
        } catch {
            self.error = (error as? CloudError)?.message ?? error.localizedDescription
        }
    }
}
