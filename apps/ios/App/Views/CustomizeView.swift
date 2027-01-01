import NekkoKit
import NekkoProtocol
import SwiftUI

/// Experience first; connectors keep their existing phone-owned permission flow.
struct CustomizeView: View {
    @Environment(Prefs.self) private var prefs
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var tab = "Experience"

    var body: some View {
        VStack(spacing: 0) {
            // At the largest text sizes the names don't fit side by side: the row scrolls, no name breaks.
            ViewThatFits(in: .horizontal) {
                tabs
                ScrollView(.horizontal) { tabs }.scrollIndicators(.hidden)
            }
            .padding(.vertical, 12)
            switch tab {
            case "Connectors": ConnectorsView()
            case "Skills": CustomizeSkillsView()
            default: experience
            }
        }
        .appBackground()
        .navigationTitle("Customize")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var tabs: some View {
        HStack(spacing: 8) {
            ForEach(["Experience", "Connectors", "Skills"], id: \.self) { name in
                Button { tab = name } label: {
                    Text(name).font(.subheadline.weight(.medium)).lineLimit(1).fixedSize()
                        .foregroundStyle(tab == name ? palette.ink : palette.inkSoft)
                        .padding(.horizontal, 14).frame(minHeight: 44)
                        .background(tab == name ? palette.surface2 : .clear, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(tab == name ? .isSelected : [])
                .accessibilityIdentifier("customize.\(name)")
            }
        }
        .padding(.horizontal, 12)
    }

    private var experience: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 40) {
                theme
                section("Tone", help: "How replies sound. What Nekko can do stays the same.") { TonePager() }
                section("How agents work") {
                    row("Agent behavior and permissions", .settings)
                    if !store.computers.isEmpty { row("Monitors", .monitors) }
                }
                section("What shows") {
                    ExperienceModePicker().padding(.top, 8)
                    row("Visible controls and monitors", .simpleMode).padding(.top, 8)
                }
                section("Working steps", help: "See each step of a reply, or one line you can open.") {
                    WorkingStepsExample(choice: Binding(get: { prefs.workingSteps }, set: { prefs.workingSteps = $0 })).padding(.top, 8)
                }
            }
            .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 48)
        }
        .accessibilityIdentifier("customize.experience")
    }

    private var theme: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                heading("Theme")
                Spacer()
                // Only a theme drawn for both has a mode to choose; the others are what they are.
                if let item = ThemeStrip.item(prefs.theme), item.hasBoth {
                    ThemeModeSwitch(dark: Binding(get: { prefs.theme == item.dark }, set: { prefs.theme = item.version(dark: $0) }))
                        .transition(.opacity)
                }
            }
            .frame(minHeight: 44)
            ThemeStrip(selection: Binding(get: { prefs.theme }, set: { prefs.theme = $0 }))
            NavigationLink { ThemeList(selection: Binding(get: { prefs.theme }, set: { prefs.theme = $0 })) } label: {
                // A theme from the full list isn't in the strip, so its name stands here.
                RowLabel(title: "All themes", value: ThemeStrip.item(prefs.theme) == nil ? ThemePicker.name(prefs.theme) : nil)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("customize.allThemes")
            row("Text size and accessibility", .accessibility)
        }
        .animation(.easeOut(duration: 0.2), value: prefs.theme)
    }

    private func heading(_ title: LocalizedStringKey) -> some View {
        Text(title).font(.title3.weight(.semibold)).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
    }

    private func section<Content: View>(_ title: LocalizedStringKey, help: LocalizedStringKey? = nil, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            heading(title).frame(minHeight: 44)
            if let help { Text(help).font(.footnote).foregroundStyle(palette.inkFaint) }
            content()
        }
    }

    private func row(_ title: LocalizedStringKey, _ route: Route) -> some View {
        NavigationLink(value: route) { RowLabel(title: title) }.buttonStyle(.plain)
    }
}

/// A row that opens another page: its name, what is set there now, and a chevron.
private struct RowLabel: View {
    let title: LocalizedStringKey
    var value: String?
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 12) {
            Text(title).foregroundStyle(palette.ink)
            Spacer()
            if let value { Text(value).foregroundStyle(palette.inkSoft) }
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkFaint).accessibilityHidden(true)
        }
        .frame(minHeight: 48)
        .contentShape(Rectangle())
    }
}

struct ExperienceModePicker: View {
    @Environment(Prefs.self) private var prefs
    var body: some View {
        Picker("What shows", selection: Binding(get: { prefs.expertMode }, set: { prefs.expertMode = $0 })) {
            Text("Simple").tag(false)
            Text("Advanced").tag(true)
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier("mode.switch")
    }
}

private struct CustomizeSkillsView: View {
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var skills: [SkillSummary] = []
    @State private var error: String?
    @State private var loading = false

    var body: some View {
        List {
            Section {
                Text("Skills").font(.title2.weight(.semibold))
                Text("Reusable ways to work, from your connected computer. Use /name in a chat to run a skill.")
                    .foregroundStyle(palette.inkSoft)
            }
            if loading { ProgressView() }
            if let error { Text(error).foregroundStyle(palette.warning) }
            if !loading && error == nil && skills.isEmpty {
                Text("No skills available. Install skills in Customize on your computer.").foregroundStyle(palette.inkSoft)
            }
            ForEach(skills) { skill in
                HStack(alignment: .top, spacing: 14) {
                    Image(systemName: "wand.and.stars").frame(width: 44, height: 44).background(palette.surface2, in: Circle())
                    VStack(alignment: .leading, spacing: 4) {
                        Text(skill.name).font(.headline)
                        Text(skill.description).font(.subheadline).foregroundStyle(palette.inkSoft)
                    }
                }
                .padding(.vertical, 8)
            }
        }
        .listStyle(.plain)
        .task(id: store.activeId) { await load() }
        .pawRefreshable { await load() }
    }

    @MainActor private func load() async {
        loading = true; error = nil; skills = []
        defer { loading = false }
        let computer = store.activeId
        do {
            let remote = try store.remote()
            let value = try await remote.call("skills:runnable")
            guard !Task.isCancelled, computer == store.activeId else { return }
            skills = SkillSummary.list(value)
        } catch { self.error = "Connect your computer to see its skills." }
    }
}
