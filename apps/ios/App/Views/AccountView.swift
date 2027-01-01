import NekkoKit
import StoreKit
import SwiftUI

/// Settings > Account: plan (read-only), billing link-out, download data,
/// email preferences, signed-in devices, close / delete account.
///
/// Apple store rules (3.1.1 / 3.1.3): billing changes link to nekkoagent.com/account.
/// No prices, payment UI or purchase steering appear here. In the US storefront
/// (after the 2025 Epic ruling) the link wording is slightly more direct; outside
/// the US it stays neutral. See AccountView.billingLink(email:countryCode:).
struct AccountView: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @State private var confirmSignOut = false
    @State private var showReopen = false
    @State private var storefrontCountryCode: String? = nil
    @State private var passkeyState: CloudSync.PasskeyState?
    @State private var passkeyAuthorizer = SystemPasskeys()

    var body: some View {
        Group {
            if cloud.signedIn {
                signedInBody
            } else {
                CloudSignInView()
            }
        }
        .appBackground()
        .navigationTitle("Account")
        .navigationBarTitleDisplayMode(.large)
        // After sign-in: if the account is in its grace period, offer to reopen.
        .sheet(isPresented: $showReopen) {
            AccountReopenView()
        }
        .passkeyOffer()
        .task(id: cloud.signedIn) { passkeyState = cloud.signedIn ? try? await cloud.passkeys() : nil }
        .task {
            storefrontCountryCode = await Storefront.current?.countryCode
            guard cloud.signedIn else { return }
            if let closing = cloud.account?.closing, closing.deleteAt > Date() {
                showReopen = true
            }
        }
        .onChange(of: cloud.account?.closing) { _, closing in
            if let closing, closing.deleteAt > Date(), cloud.signedIn {
                showReopen = true
            }
        }
        .confirmationDialog("Sign out of Nekko Cloud?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await cloud.signOut() } }
                .accessibilityIdentifier("account.signOut.confirm")
        } message: {
            Text("Synced chats stay on this iPhone until you forget everything in Settings.")
        }
    }

    // MARK: Signed-in body

    @ViewBuilder private var signedInBody: some View {
        List {
            // Header: avatar, name, email.
            Section {
                AccountHeaderView()
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
            }

            // The reminder: an account without a passkey. Later hides it for 30 days, and a second Later ends it.
            if passkeyState?.reminder == true {
                Section {
                    PasskeyReminderView(cloud: cloud, authorizer: passkeyAuthorizer) {
                        Task { passkeyState = try? await cloud.passkeys() }
                    }
                }
            }

            // Plan and billing.
            Section {
                if let account = cloud.account {
                    MembershipSky(plan: account.plan)
                    LabeledContent {
                        if account.plan == "free" { Text("Pro").foregroundStyle(palette.accent) }
                    } label: { Label("Nekko Relay · Connect without a VPN", image: "setting_relay") }
                    LabeledContent {
                        if account.plan == "free" { Text("Pro").foregroundStyle(palette.accent) }
                    } label: { Label("Sync · Continue chats on another device", image: "setting_sync") }
                }
                planRow
                billingRow
            } footer: {
                Text("Billing, invoices and payment methods at nekkoagent.com/account.")
                    .foregroundStyle(palette.inkSoft)
            }

            // Data and privacy.
            Section {
                NavigationLink(destination: AccountDataExportView()) {
                    Label("Download my data", systemImage: "arrow.down.circle").labelStyle(.quietRow)
                }
                .accessibilityIdentifier("account.downloadData")
                NavigationLink(destination: AccountProfileView()) {
                    Label("Email preferences", systemImage: "envelope").labelStyle(.quietRow)
                }
                .accessibilityIdentifier("account.emailPrefs")
            } header: { SectionHeader("Data and privacy") }

            // Signed-in devices.
            Section {
                NavigationLink(destination: AccountPasskeysView()) {
                    Label("Passkeys", systemImage: "key").labelStyle(.quietRow)
                }
                .accessibilityIdentifier("account.passkeys")
                NavigationLink(destination: AccountSessionsView()) {
                    Label("Signed-in devices", systemImage: "iphone").labelStyle(.quietRow)
                }
                .accessibilityIdentifier("account.sessions")
            } header: { SectionHeader("Devices") }

            // Nekko Cloud sync.
            Section {
                NavigationLink(value: Route.cloud) {
                    Label("Nekko Cloud sync", systemImage: "lock.icloud").labelStyle(.quietRow)
                }
                .accessibilityIdentifier("account.cloudSync")
            } header: { SectionHeader("Sync") } footer: {
                Text("End-to-end encrypted sync of your chats across devices.")
                    .foregroundStyle(palette.inkSoft)
            }

            // Account lifecycle.
            Section {
                NavigationLink(destination: AccountClosureView()) {
                    Label("Close or delete account", systemImage: "person.slash").labelStyle(.quietRow)
                }
                .foregroundStyle(palette.danger)
                .accessibilityIdentifier("account.closure")
            } header: { SectionHeader("Account") }

            // Sign out.
            Section {
                Button("Sign out", role: .destructive) { confirmSignOut = true }
                    .accessibilityIdentifier("account.signOut")
            }
        }
        .listStyle(.plain)
        .listRowSeparator(.hidden)
        .listSectionSeparator(.hidden)
        .listSectionSpacing(20)
    }

    // MARK: Plan row

    @ViewBuilder private var planRow: some View {
        HStack {
            Text("Plan").foregroundStyle(palette.ink)
            Spacer()
            if let account = cloud.account {
                PlanChip(plan: account.plan, closing: account.closing)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("account.plan")
    }

    // MARK: Billing link

    @ViewBuilder private var billingRow: some View {
        let (label, suffix) = Self.billingLink(countryCode: storefrontCountryCode)
        Button {
            if let url = URL(string: "https://nekkoagent.com/account") { UIApplication.shared.open(url) }
        } label: {
            HStack {
                Text(label).foregroundStyle(palette.ink)
                Spacer()
                Text(suffix).font(.footnote).foregroundStyle(palette.accent)
                Image(systemName: "arrow.up.right.square").font(.caption).foregroundStyle(palette.accent)
            }
        }
        .accessibilityIdentifier("account.manageBilling")
        .accessibilityHint("Opens nekkoagent.com/account in Safari")
    }

    /// The billing link label and trailing suffix, chosen by App Store storefront.
    /// US: wording is slightly more direct (permitted after the 2025 Epic ruling).
    /// Non-US / unknown: neutral wording with no price or call to buy.
    static func billingLink(countryCode: String?) -> (label: String, suffix: String) {
        if countryCode == "USA" {
            return ("Manage billing", "nekkoagent.com/account \u{2197}")
        } else {
            return ("Manage your account at nekkoagent.com", "\u{2197}")
        }
    }
}

// MARK: Header

/// The profile's cat or picture, and the email address.
private struct AccountHeaderView: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(spacing: 10) {
            if let look = cloud.look {
                ProfileMark(look: look, size: 72)
            } else {
                AvatarBadge(size: 64) { CatMark().frame(width: 32, height: 32).foregroundStyle(palette.inkSoft) }
            }
            if let email = cloud.account?.email {
                Text(email)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 20)
        .accessibilityElement(children: .combine)
    }
}

// MARK: Plan chip

/// The plan badge: "Free", "Trial", "Pro", "Enterprise" with appropriate colour.
struct PlanChip: View {
    let plan: String
    var closing: CloudSync.AccountClosing? = nil
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 6) {
            Text(label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(foreground)
                .padding(.horizontal, 10)
                .padding(.vertical, 3)
                .background(background, in: Capsule())
            if let closing {
                Text(closingLabel(closing))
                    .font(.caption2)
                    .foregroundStyle(palette.warning)
            }
        }
    }

    private var label: String {
        switch plan {
        case "pro": return "Pro"
        case "team": return "Enterprise"
        case "trial": return "Trial"
        default: return "Free"
        }
    }

    private var foreground: Color {
        switch plan {
        case "pro", "team": return palette.paper
        case "trial": return palette.warning
        default: return palette.inkSoft
        }
    }

    private var background: Color {
        switch plan {
        case "pro", "team": return palette.accent
        case "trial": return palette.warning.opacity(0.15)
        default: return palette.surface2
        }
    }

    private func closingLabel(_ c: CloudSync.AccountClosing) -> String {
        "Closes \(c.deleteAt.formatted(.relative(presentation: .named)))"
    }
}
