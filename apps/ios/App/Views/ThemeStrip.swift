import SwiftUI

/// Customize > Theme: the desktop's themes in one row to swipe through, the computer's own look first.
struct ThemeStrip: View {
    @Binding var selection: String
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.reduceMotion) private var reduceMotion

    struct Item: Identifiable {
        let id: String
        let label: LocalizedStringKey
        /// The version for each mode, for a family that has both.
        var light: String?
        var dark: String?

        func version(dark isDark: Bool) -> String { (isDark ? dark : light) ?? id }
        func holds(_ theme: String) -> Bool { [id, light, dark].contains(theme) }
        var hasBoth: Bool { light != nil && dark != nil }
    }

    static let items: [Item] = [
        Item(id: Prefs.matchComputer, label: "Computer"),
        Item(id: "nekko", label: "Nekko", light: "x-plum-white", dark: "x-plum-dark"),
        Item(id: "nebula", label: "Nebula"), Item(id: "terminal", label: "Terminal"),
        Item(id: "nord", label: "Nord"), Item(id: "ember", label: "Ember"),
        Item(id: "forest", label: "Forest", light: "x-forest-white", dark: "x-forest-dark"),
        Item(id: "blueberry", label: "Blueberry", light: "x-blueberry-white", dark: "x-blueberry-dark"),
        Item(id: "autumn", label: "Spooky"), Item(id: "winter", label: "Winter"),
    ]

    static func item(_ theme: String) -> Item? { items.first { $0.holds(theme) } }

    var body: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                HStack(spacing: 4) {
                    ForEach(Self.items) { item in
                        let on = item.holds(selection)
                        Button {
                            selection = item.version(dark: scheme == .dark)
                            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.26)) { reader.scrollTo(item.id, anchor: .center) }
                        } label: { label(item, on: on) }
                            .buttonStyle(PressScale())
                            .accessibilityAddTraits(on ? .isSelected : [])
                            .accessibilityIdentifier("customize.theme.\(item.id)")
                            .id(item.id)
                    }
                }
                .padding(.horizontal, 12)
            }
            .scrollIndicators(.hidden)
            .onAppear { if let item = Self.item(selection) { reader.scrollTo(item.id, anchor: .center) } }
        }
        .padding(.horizontal, -20)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Theme")
    }

    private func label(_ item: Item, on: Bool) -> some View {
        let id = item.version(dark: scheme == .dark)
        return VStack(spacing: 8) {
            if let icon = ThemePicker.icon(id) {
                Image(icon).renderingMode(.template).resizable().scaledToFit()
                    .frame(width: 40, height: 40)
                    .foregroundStyle(tint(id) ?? (on ? palette.accent : palette.inkSoft))
            }
            Text(item.label).font(.footnote.weight(on ? .semibold : .regular)).foregroundStyle(on ? palette.accent : palette.inkSoft)
                .lineLimit(1)
            // What is on, beyond its colour.
            Capsule().fill(on ? palette.accent : .clear).frame(width: 16, height: 3)
        }
        // Room between names that large text makes wider than their tile.
        .padding(.horizontal, 6)
        .frame(minWidth: 80)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }

    private func tint(_ id: String) -> Color? {
        guard id != Prefs.matchComputer else { return nil }
        return ThemeIcons.tint(ThemePreset.find(id), on: scheme == .dark ? 0x0B0C14 : 0xFBFBFD).map { Color(hex: $0) }
    }
}

/// The light and dark switch, a sun and a moon.
struct ThemeModeSwitch: View {
    @Binding var dark: Bool
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion

    var body: some View {
        Button { dark.toggle() } label: {
            HStack(spacing: 0) {
                Image(systemName: "sun.max").frame(width: 42)
                Image(systemName: "moon").frame(width: 42)
            }
            .font(.footnote).foregroundStyle(palette.inkSoft)
            // Two icons in a switch of fixed size: past this they no longer fit it.
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .frame(height: 36)
            .background(alignment: dark ? .trailing : .leading) {
                Capsule().fill(palette.surface).frame(width: 38, height: 28).padding(.horizontal, 2)
            }
            .padding(.horizontal, 2)
            .background(palette.surface2, in: Capsule())
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: dark)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityRepresentation { Toggle("Dark mode", isOn: $dark) }
        .accessibilityIdentifier("customize.theme.mode")
    }
}
