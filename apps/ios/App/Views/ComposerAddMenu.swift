import SwiftUI
import UIKit

/// The composer's + (nekko-designs/composer-add-menu-design.html): one floating surface of large
/// rows with a second line. What to attach comes first; the chat's mode sits last and opens in place.
/// A row's action runs once the popover has gone, so a picker it opens is never dismissed with it.
struct ComposerAddMenu<Content: View>: View {
    var identifier: String
    /// Where the arrow points: `.top` opens the menu below the + (New chat, high on the screen),
    /// `.bottom` above it (a chat's box at the foot of the screen).
    var arrowEdge: Edge = .bottom
    /// The anchored composer's keyboard-safe coordinate space.
    var spaceAbove: String? = nil
    @ViewBuilder var content: () -> Content
    @State private var open = false
    @State private var pending: (() -> Void)?
    @State private var availableHeight: CGFloat = 360
    @Environment(\.palette) private var palette

    var body: some View {
        let spaceAbove = spaceAbove
        Button {
            // As Messages: the keyboard steps aside, so the menu has the room to open fully.
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            open = true
        } label: {
            // It turns 45 degrees to an x while its menu is open: 200 ms out, 150 back (design v3, box motion).
            ComposerGlyph(name: "plus", size: ComposerGlyph.plus).foregroundStyle(palette.accent)
                .rotationEffect(.degrees(open ? 45 : 0))
                .animation(.easeOut(duration: open ? 0.2 : 0.15), value: open)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(PressScale())
        .accessibilityLabel("Add")
        .accessibilityIdentifier(identifier)
        .onGeometryChange(for: CGFloat.self) { proxy in
            guard let spaceAbove else { return 360 }
            // Leave space for the arrow while the keyboard moves out of the way.
            return min(360, max(44, proxy.frame(in: .named(spaceAbove)).minY - 24))
        } action: { availableHeight = $0 }
        .popover(isPresented: $open, arrowEdge: arrowEdge) {
            AddMenuScroll(maxHeight: availableHeight, content: content)
                .presentationCompactAdaptation(.popover)
                .environment(\.addMenuRun) { action in
                    pending = action
                    open = false
                }
                .onDisappear {
                    let action = pending
                    pending = nil
                    action?()
                }
        }
    }
}

/// Size to the rows when they fit, but keep a single scroll area when a submenu expands.
private struct AddMenuScroll<Content: View>: View {
    let maxHeight: CGFloat
    @ViewBuilder var content: () -> Content
    @State private var contentHeight: CGFloat?

    var body: some View {
        let height = min(contentHeight ?? maxHeight, maxHeight)
        ScrollView {
            VStack(alignment: .leading, spacing: 0, content: content)
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(idealWidth: 300, maxWidth: 300, idealHeight: height, maxHeight: height)
    }
}

extension EnvironmentValues {
    /// Closes the + menu, then runs the row's action.
    @Entry var addMenuRun: (@escaping () -> Void) -> Void = { $0() }
}

/// One row: a symbol, a title and a faint line under it; the selected one in the accent with a check.
struct AddMenuRow: View {
    var title: LocalizedStringKey
    var detail: LocalizedStringKey? = nil
    var symbol: String
    var selected = false
    var identifier: String
    var action: () -> Void
    @Environment(\.addMenuRun) private var run
    @Environment(\.palette) private var palette

    var body: some View {
        Button { run(action) } label: {
            AddMenuLabel(title: title, detail: detail, symbol: symbol, selected: selected) {
                if selected { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(palette.accent) }
            }
        }
        .buttonStyle(AddMenuPress())
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }
}

/// A row that opens in place into more rows: the chevron turns down and they fade in under it.
struct AddMenuSubmenu<Children: View>: View {
    var title: LocalizedStringKey
    var detail: LocalizedStringKey? = nil
    var symbol: String
    var identifier: String
    @ViewBuilder var children: () -> Children
    @State private var open = false
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(reduceMotion ? .easeOut(duration: 0.2) : .smooth(duration: 0.26)) { open.toggle() }
            } label: {
                AddMenuLabel(title: title, detail: detail, symbol: symbol, selected: false) {
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkFaint)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
            }
            .buttonStyle(AddMenuPress())
            .accessibilityValue(open ? Text("Expanded") : Text("Collapsed"))
            .accessibilityIdentifier(identifier)
            if open {
                VStack(alignment: .leading, spacing: 0, content: children)
                    .padding(.leading, 14)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: -6)))
            }
        }
    }
}

/// The faint rule between kinds of rows.
struct AddMenuRule: View {
    var body: some View {
        Rectangle().fill(.primary.opacity(0.08)).frame(height: 1).padding(.horizontal, 12).padding(.vertical, 6)
    }
}

private struct AddMenuLabel<Trailing: View>: View {
    var title: LocalizedStringKey
    var detail: LocalizedStringKey?
    var symbol: String
    var selected: Bool
    @ViewBuilder var trailing: () -> Trailing
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: symbol).font(.title3).foregroundStyle(palette.ink).frame(width: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.body.weight(.medium)).foregroundStyle(selected ? palette.accent : palette.ink)
                if let detail { Text(detail).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(2) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .layoutPriority(1)
            Spacer(minLength: 8)
            trailing()
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(minHeight: 56)
        .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

private struct AddMenuPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(.primary.opacity(configuration.isPressed ? 0.07 : 0), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
