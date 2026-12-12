import NekkoKit
import SwiftUI

/// Account passkeys on the iPhone (#4648, decision 0176), from nekko-designs/web-sign-in-design-v3.html:
/// the one-time offer after sign-in, the reminder on the account page, and Account > Passkeys with the
/// list, Add and a confirmation before Remove. Icons stand on the surface alone, no circle or plate
/// behind them; the wording is the web's, with Face ID or Touch ID named. A closed system sheet is
/// never an error. The email code always works, and the copy says so.

// MARK: The offer

/// The step after sign-in: optional, recommended. Create a passkey is the one primary; Not now moves on.
struct PasskeyOfferView: View {
    let cloud: CloudSync
    let authorizer: PasskeyAuthorizer
    let done: () -> Void
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var busy = false
    @State private var saved = false
    @State private var note: String?
    private let unlock = SystemPasskeys.unlock

    init(cloud: CloudSync, authorizer: PasskeyAuthorizer, done: @escaping () -> Void) {
        self.cloud = cloud; self.authorizer = authorizer; self.done = done
    }

    var body: some View {
        VStack(spacing: 20) {
            Spacer(minLength: 0)
            Image(systemName: saved ? "checkmark" : "key")
                .font(.system(size: 44, weight: .light))
                .foregroundStyle(saved ? palette.success : palette.inkSoft)
                .contentTransition(.symbolEffect(.replace))
                .accessibilityHidden(true)
            VStack(spacing: 8) {
                Text(saved ? PasskeyCopy.saved : PasskeyCopy.title).font(.title2.weight(.semibold)).foregroundStyle(palette.ink)
                Text(saved ? PasskeyCopy.saved(unlock) : PasskeyCopy.offer(unlock))
                    .font(.subheadline).foregroundStyle(palette.inkSoft).multilineTextAlignment(.center)
            }
            if !saved {
                VStack(spacing: 8) {
                    Button { Task { await create() } } label: {
                        Label(busy ? PasskeyCopy.waiting : PasskeyCopy.create, systemImage: busy ? "ellipsis" : "key").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(PrismButtonStyle()).disabled(busy)
                    .accessibilityIdentifier("passkey.create")
                    Button(PasskeyCopy.notNow) { done() }
                        .font(.body.weight(.medium)).foregroundStyle(palette.inkSoft).frame(minHeight: 44).disabled(busy)
                        .accessibilityIdentifier("passkey.notNow")
                    if let note {
                        Text(note).font(.footnote).foregroundStyle(palette.inkFaint).multilineTextAlignment(.center)
                            .accessibilityIdentifier("passkey.note")
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 24).padding(.vertical, 20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .appBackground()
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: saved)
        // Shown means offered: closing the sheet does not bring the step back.
        .task { try? await cloud.markPasskeyPrompt(.offered) }
    }

    private func create() async {
        busy = true; note = nil
        defer { busy = false }
        do {
            try await cloud.addPasskey(name: PasskeyNames.thisDevice, using: authorizer)
            saved = true
            try? await Task.sleep(for: .milliseconds(1300))
            done()
        } catch is PasskeyCancelled {
            note = PasskeyCopy.cancelled
        } catch {
            note = (error as? CloudError)?.message ?? error.localizedDescription
        }
    }
}

enum PasskeyNames {
    /// A name a person recognises, which they can change later on the web.
    @MainActor static var thisDevice: String {
        PasskeyCopy.defaultName(device: UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone")
    }
}

/// Shows the offer once after sign-in, when the server says this account was never offered a passkey.
private struct PasskeyOffer: ViewModifier {
    @Environment(CloudSync.self) private var cloud
    @State private var showing = false
    @State private var authorizer = SystemPasskeys()
    /// One offer per launch even where two screens carry this.
    @MainActor private static var shownThisLaunch = false

    func body(content: Content) -> some View {
        content
            .task(id: cloud.signedIn) {
                guard cloud.signedIn, SystemPasskeys.supported, !Self.shownThisLaunch else { return }
                guard let state = try? await cloud.passkeys(), state.offer else { return }
                Self.shownThisLaunch = true
                showing = true
            }
            .sheet(isPresented: $showing) {
                PasskeyOfferView(cloud: cloud, authorizer: authorizer) { showing = false }
                    .presentationDetents([.medium, .large])
            }
    }
}

extension View {
    func passkeyOffer() -> some View { modifier(PasskeyOffer()) }
}

// MARK: The reminder

/// One line on the account page for an account without a passkey. Later hides it 30 days; a second Later ends it.
struct PasskeyReminderView: View {
    let cloud: CloudSync
    let authorizer: PasskeyAuthorizer
    let changed: () -> Void
    @Environment(\.palette) private var palette
    @State private var busy = false
    @State private var note: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(PasskeyCopy.offer(SystemPasskeys.unlock)).font(.footnote).foregroundStyle(palette.inkSoft)
            HStack(spacing: 16) {
                Button { Task { await add() } } label: { Text("Add a passkey").font(.body.weight(.semibold)) }
                    .foregroundStyle(palette.accent).disabled(busy)
                    .accessibilityIdentifier("passkey.reminder.add")
                Button { Task { await later() } } label: { Text(PasskeyCopy.later).font(.body) }
                    .foregroundStyle(palette.inkSoft).disabled(busy)
                    .accessibilityIdentifier("passkey.reminder.later")
            }
            .frame(minHeight: 44)
            if let note { Text(note).font(.footnote).foregroundStyle(palette.inkFaint) }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
    }

    private func add() async {
        busy = true; note = nil
        defer { busy = false }
        do { try await cloud.addPasskey(name: PasskeyNames.thisDevice, using: authorizer); changed() }
        catch is PasskeyCancelled { note = PasskeyCopy.cancelled }
        catch { note = (error as? CloudError)?.message ?? error.localizedDescription }
    }

    private func later() async {
        busy = true
        defer { busy = false }
        do { try await cloud.markPasskeyPrompt(.later); changed() }
        catch { note = (error as? CloudError)?.message ?? error.localizedDescription }
    }
}

// MARK: Account > Passkeys

struct AccountPasskeysView: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @State private var state: CloudSync.PasskeyState?
    @State private var authorizer = SystemPasskeys()
    @State private var confirming: String?
    @State private var busy = false
    @State private var error: String?
    @State private var loaded = false

    var body: some View {
        List {
            Section {
                if let state {
                    if state.passkeys.isEmpty {
                        Text("No passkeys yet. Add one to skip the email code.").font(.footnote).foregroundStyle(palette.inkFaint)
                    }
                    ForEach(state.passkeys) { p in
                        PasskeyRow(passkey: p, confirming: confirming == p.id,
                                   ask: { withAnimation(.easeOut(duration: 0.2)) { confirming = p.id } },
                                   cancel: { withAnimation(.easeOut(duration: 0.2)) { confirming = nil } },
                                   remove: { Task { await remove(p) } })
                            .transition(.opacity)
                    }
                    if state.passkeys.count < state.max {
                        Button { Task { await add() } } label: {
                            Label(busy ? PasskeyCopy.waiting : "Add a passkey", systemImage: "key").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(PrismButtonStyle()).disabled(busy)
                        .listRowSeparator(.hidden)
                        .accessibilityIdentifier("passkey.add")
                    }
                } else if loaded {
                    Text("Passkeys are not available right now.").font(.footnote).foregroundStyle(palette.inkFaint)
                } else {
                    HStack { Spacer(); ProgressView(); Spacer() }.listRowBackground(Color.clear)
                }
            } header: { SectionHeader("Passkeys") } footer: {
                Text("\(PasskeyCopy.emailAlwaysWorks) These belong to your Nekko account, apart from the security keys that protect a single computer.")
                    .foregroundStyle(palette.inkSoft)
            }
            if let error {
                Section { Text(error).font(.footnote).foregroundStyle(palette.danger) }
            }
        }
        .listStyle(.plain)
        .listRowSeparator(.hidden)
        .listSectionSeparator(.hidden)
        .listSectionSpacing(20)
        .appBackground()
        .navigationTitle("Passkeys")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        defer { loaded = true }
        do { state = try await cloud.passkeys(); error = nil } catch { self.error = (error as? CloudError)?.message ?? error.localizedDescription }
    }

    private func add() async {
        busy = true; error = nil
        defer { busy = false }
        do { try await cloud.addPasskey(name: PasskeyNames.thisDevice, using: authorizer); await load() }
        catch is PasskeyCancelled {}
        catch { self.error = (error as? CloudError)?.message ?? error.localizedDescription }
    }

    private func remove(_ p: CloudSync.Passkey) async {
        do {
            try await cloud.removePasskey(id: p.id)
            withAnimation(.easeOut(duration: 0.16)) { state?.passkeys.removeAll { $0.id == p.id }; confirming = nil }
            error = nil
        } catch { self.error = (error as? CloudError)?.message ?? error.localizedDescription }
    }
}

/// One passkey. Remove asks first, in place of the row (no Undo toast, no dialog).
struct PasskeyRow: View {
    let passkey: CloudSync.Passkey
    let confirming: Bool
    let ask: () -> Void
    let cancel: () -> Void
    let remove: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 12) {
            if confirming {
                VStack(alignment: .leading, spacing: 4) {
                    Text(PasskeyCopy.remove(passkey.name)).foregroundStyle(palette.ink)
                    Text(PasskeyCopy.removeDetail).font(.caption).foregroundStyle(palette.inkFaint)
                }
                Spacer()
                Button("Cancel", action: cancel).foregroundStyle(palette.inkSoft).frame(minHeight: 44)
                    .accessibilityIdentifier("passkey.remove.cancel")
                Button("Remove", action: remove).foregroundStyle(palette.danger).frame(minHeight: 44)
                    .accessibilityIdentifier("passkey.remove.confirm")
            } else {
                Image(systemName: "key").foregroundStyle(palette.inkSoft).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(passkey.name).foregroundStyle(palette.ink)
                    Text(Self.detail(passkey)).font(.caption).foregroundStyle(palette.inkFaint)
                }
                Spacer()
                Button("Remove", action: ask).font(.footnote).foregroundStyle(palette.danger).frame(minHeight: 44)
                    .accessibilityIdentifier("passkey.remove")
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
    }

    static func detail(_ p: CloudSync.Passkey) -> String {
        func day(_ d: Date) -> String { d.formatted(date: .abbreviated, time: .omitted) }
        var s = p.createdAt.map { "Added \(day($0))" } ?? "Added"
        if let used = p.lastUsedAt { s += " \u{00B7} used \(day(used))" }
        if p.synced { s += " \u{00B7} synced" }
        return s
    }
}
