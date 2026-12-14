import NekkoKit
import NekkoProtocol
import SwiftUI

/// Settings → Plugins: the computer's plugins, each switched on or off from here (decision 0179).
/// A Full access plugin can be turned off but not on (the computer refuses that from a phone), and
/// one on Nekko's safety list has no switch. Installing and removing stay on the computer.
struct PluginsView: View {
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var busy: Set<String> = []
    @State private var error: String?

    var body: some View {
        List {
            if let error {
                Section { Text(error).font(.footnote).foregroundStyle(palette.danger) }
            }
            if store.plugins.isEmpty {
                Section { Text(emptyText).foregroundStyle(palette.inkSoft) }
            } else {
                Section {
                    ForEach(store.plugins) { p in row(p) }
                } footer: {
                    Text("Plugins run on your computer. Install and remove them there, and turn on a Full access plugin there too.")
                        .foregroundStyle(palette.inkSoft)
                }
            }
        }
        .appBackground()
        .navigationTitle("Plugins")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await store.refreshPlugins() }
        .task { await store.refreshPlugins() }
    }

    private var emptyText: LocalizedStringKey {
        if store.conn != .online { return "Connect to see this computer’s plugins." }
        if store.pluginsLoaded, store.pluginsError != nil { return "This computer can’t share its plugins yet. Update Nekko Agent on it." }
        if !store.pluginsLoaded { return "Loading…" }
        return "No plugins on this computer yet."
    }

    @ViewBuilder private func row(_ p: PhonePlugin) -> some View {
        let control = p.control
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(p.name).foregroundStyle(palette.ink)
                Text(Self.detail(p)).font(.footnote).foregroundStyle(palette.inkSoft)
                switch control {
                case .blocked:
                    Text("Stopped by Nekko: \(p.blockedReason ?? "")").font(.footnote).foregroundStyle(palette.danger)
                case .atComputer:
                    Text("Turn it on at the computer.").font(.footnote).foregroundStyle(palette.inkSoft)
                case .toggle, .offOnly:
                    EmptyView()
                }
            }
            Spacer(minLength: 8)
            if control == .toggle || control == .offOnly {
                Toggle(p.name, isOn: Binding(get: { p.enabled }, set: { set(p, $0) })).labelsHidden()
                    .disabled(busy.contains(p.id) || store.conn != .online)
                    .accessibilityIdentifier("plugins.toggle")
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("plugins.row")
    }

    /// "Mod · 1.2.0": the level word when it is worth showing, then the version.
    static func detail(_ p: PhonePlugin) -> String {
        [p.showsLevel ? levelName(p.level) : nil, p.version.isEmpty ? nil : p.version].compactMap { $0 }.joined(separator: " · ")
    }

    static func levelName(_ l: PhonePlugin.Level) -> String {
        switch l {
        case .style: String(localized: "Style")
        case .mod: String(localized: "Mod")
        case .full: String(localized: "Full access")
        }
    }

    private func set(_ p: PhonePlugin, _ on: Bool) {
        busy.insert(p.id)
        error = nil
        Task {
            defer { busy.remove(p.id) }
            do { try await store.setPluginEnabled(p.id, on) } catch { self.error = error.localizedDescription }
        }
    }
}
