import NekkoKit
import NekkoProtocol
import SwiftUI

/// Computers' way in to Fleet (#5794), shown while a connected computer offers it.
struct FleetSetupSection: View {
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette

    var body: some View {
        if store.offersFleetSetup {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Put every computer to work").font(.body.weight(.medium)).foregroundStyle(palette.ink)
                    Text("Fleet sends each chat to a computer that is free.").font(.footnote).foregroundStyle(palette.inkSoft)
                }
                .accessibilityElement(children: .combine)
                NavigationLink(value: Route.fleetSetup) { Text("Set up now on my computer") }
                    .accessibilityIdentifier("fleetSetup.now")
            } header: { SectionTitle("Fleet") }
        }
    }
}

/// *Set up now on my computer* (#5794): pick a computer and Fleet setup opens on its screen. With
/// none to pick, how to get one. Fleet itself is set up there, not here.
struct FleetSetupView: View {
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss
    @State private var rows: [FleetSetup.Row] = []
    /// The person asked for a computer that isn't listed.
    @State private var elsewhere = false
    @State private var shown: (id: String, how: FleetSetup.Shown)?
    @State private var opening: String?
    @State private var problem: String?
    /// Too old to open it: known once it refused.
    @State private var old: Set<String> = []

    var body: some View {
        List {
            if let shown, let c = store.computers.first(where: { $0.id == shown.id }) {
                opened(c, shown.how)
            } else if store.computers.isEmpty || elsewhere {
                install
            } else {
                pick
            }
        }
        .appBackground()
        .navigationTitle("Fleet")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(scenePhase):" + store.computers.map { "\($0.id)=\(store.state(of: $0.id))" }.joined(separator: ",")) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                rows = await store.fleetSetupRows()
                do { try await Task.sleep(nanoseconds: 10_000_000_000) } catch { return }
            }
        }
        .onChange(of: store.computers.count) { before, now in if now > before { elsewhere = false } }
    }

    // MARK: Pick a computer

    @ViewBuilder private var pick: some View {
        Section {
            heading(Text("Set up on which computer?"), Text("Fleet setup opens on its screen."))
            problemLine
        }
        Section {
            ForEach(listed) { row in
                if let c = store.computers.first(where: { $0.id == row.id }) { computer(c, row) }
            }
        }
        Section {
            Button("Use a computer that is not here") { elsewhere = true; problem = nil }
                .accessibilityIdentifier("fleetSetup.other")
        }
    }

    private var listed: [FleetSetup.Row] {
        rows.isEmpty ? store.computers.map { FleetSetup.Row(id: $0.id, state: .connecting) } : rows
    }

    private func computer(_ c: Computer, _ row: FleetSetup.Row) -> some View {
        let ready = row.ready && !old.contains(c.id)
        return Button { open(c.id) } label: {
            HStack(spacing: 12) {
                ComputerGlyph(icon: c.icon).foregroundStyle(ready ? palette.ink : palette.inkFaint)
                VStack(alignment: .leading, spacing: 3) {
                    Text(c.name).font(.body.weight(.medium)).foregroundStyle(ready ? palette.ink : palette.inkSoft)
                    line(row, old: old.contains(c.id)).font(.caption).foregroundStyle(palette.inkSoft)
                }
                Spacer(minLength: 0)
                if opening == c.id {
                    ProgressView()
                } else if ready {
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(palette.inkFaint).accessibilityHidden(true)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!ready || opening != nil)
        .accessibilityIdentifier("fleetSetup.computer")
    }

    private func line(_ row: FleetSetup.Row, old: Bool) -> Text {
        if old { return Text("Update Nekko Agent there first") }
        switch row.state {
        case .free: return Text("Nobody is using it")
        case .inUse: return Text("In use. It gets a notification")
        case .online: return Text("Online")
        case .connecting: return Text("Connecting…")
        case .away: return Text("Not connected. Wake it to use it")
        }
    }

    private func open(_ id: String) {
        guard opening == nil else { return }
        opening = id
        problem = nil
        Task {
            defer { opening = nil }
            do {
                let how = try await store.openFleetSetup(on: id)
                shown = (id, how)
            } catch {
                if (error as? ChangeRefused)?.code == "channel-denied" { old.insert(id) }
                problem = error.localizedDescription
            }
        }
    }

    // MARK: It is open there

    @ViewBuilder private func opened(_ c: Computer, _ how: FleetSetup.Shown) -> some View {
        Section {
            if how == .window {
                heading(Text("It’s open on \(c.name)"), Text("Go to it and carry on there."))
            } else {
                heading(Text("\(c.name) got a notification"),
                        Text("Someone may be using it, so it asks first. Click the notification there to open Fleet setup."))
            }
            problemLine
        }
        Section {
            Button("Done") { dismiss() }
            Button("Open it again") { open(c.id) }.disabled(opening != nil).accessibilityIdentifier("fleetSetup.again")
            Button("Pick another computer") { shown = nil; problem = nil }
        }
    }

    // MARK: No computer yet

    @ViewBuilder private var install: some View {
        Section {
            heading(Text("First, a computer"), Text("Fleet runs on your computers. Your phone sends them work."))
                .accessibilityIdentifier("fleetSetup.none")
        }
        Section {
            Label("Install Nekko Agent on a Mac, Windows PC or Linux PC.", systemImage: "1.circle")
            Label("Sign in there with the same account, or pair it with this phone.", systemImage: "2.circle")
            Label("Open Fleet there and choose Set up.", systemImage: "3.circle")
            HStack(spacing: 10) {
                ProgressView()
                Text("Looking for a computer").font(.footnote).foregroundStyle(palette.inkSoft)
            }
        }
        Section {
            ShareLink(item: URL(string: "https://nekkoagent.com/")!) { Label("Share the download link", systemImage: "square.and.arrow.up") }
            NavigationLink(value: Route.pair) { Label("Pair a computer", systemImage: "qrcode") }
            if !store.computers.isEmpty { Button("Pick another computer") { elsewhere = false } }
        }
    }

    // MARK: Parts

    private func heading(_ title: Text, _ text: Text) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            title.font(.title2.weight(.semibold)).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
            text.font(.body).foregroundStyle(palette.inkSoft)
        }
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }

    @ViewBuilder private var problemLine: some View {
        if let problem {
            Text(problem).font(.footnote).foregroundStyle(palette.danger).listRowBackground(Color.clear)
                .accessibilityIdentifier("fleetSetup.problem")
        }
    }
}
