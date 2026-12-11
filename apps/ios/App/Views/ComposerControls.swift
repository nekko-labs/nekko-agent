import NekkoKit
import SwiftUI

/// The desktop composer's own line icons (ComposerIcons in the asset catalog), tinted from the theme (#2448).
struct ComposerGlyph: View {
    let name: String
    var size: CGFloat = 20

    var body: some View {
        Image("composer-\(name)").renderingMode(.template).resizable().scaledToFit()
            .frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// What a new chat is: the desktop's create menu rows (CreateMenu.tsx). A video chat is a chat whose
/// `chatType` is `video`; a photo chat is an image chat.
enum NewChatKind: String, Equatable {
    case agent, photo, video

    var title: LocalizedStringKey {
        switch self {
        case .agent: "Agent"
        case .photo: "Photo"
        case .video: "Video"
        }
    }

    /// The + menu's second line under each kind.
    var detail: LocalizedStringKey {
        switch self {
        case .agent: "Works on your computer"
        case .photo: "Makes an image from words"
        case .video: "A short video from a story"
        }
    }

    var symbol: String {
        switch self {
        case .agent: "bubble.left"
        case .photo: "photo"
        case .video: "video"
        }
    }
}

/// The desktop composer's panel: a continuous radius-18 rounded rectangle with a soft diffuse shadow
/// instead of a hard edge. `.glass` is the new chat's clean start (translucent over a blur); `.solid`
/// is the box inside a chat. Reduce Transparency makes the glass solid.
struct ComposerPanel: ViewModifier {
    enum Style { case glass, solid }
    var style: Style
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    static let radius: CGFloat = 18
    var radius: CGFloat = ComposerPanel.radius

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        let dark = scheme == .dark
        let glass = style == .glass && !reduceTransparency
        // The desktop's two layers: a wide soft one (the accent's glow for the clean start, ink in a
        // chat), then a tight one that grounds the edge. SwiftUI has no negative spread, so the wide
        // layer is a little fainter than the desktop's.
        let wide: Color = style == .glass
            ? palette.accent.opacity(dark ? 0.32 : 0.26)
            : Color.black.opacity(dark ? 0.5 : 0.10)
        let tight: Color = Color.black.opacity(style == .glass ? (dark ? 0.30 : 0.10) : (dark ? 0.30 : 0.05))
        content.background {
            ZStack {
                // Only the panel casts the shadow (never the text and buttons on it), and it is cut away
                // under the panel so the glass shows what is behind it, not its own shadow.
                shape.fill(Color.black)
                    .shadow(color: wide, radius: style == .glass ? 25 : 8, y: style == .glass ? 18 : 8)
                    .shadow(color: tight, radius: 2, y: 2)
                    .mask {
                        ZStack {
                            Rectangle().padding(-80)
                            shape.blendMode(.destinationOut)
                        }
                        .compositingGroup()
                    }
                    .allowsHitTesting(false)
                if glass {
                    shape.fill(.ultraThinMaterial)
                    shape.fill(palette.surface.opacity(dark ? 0.58 : 0.62))
                } else {
                    shape.fill(palette.surface)
                }
            }
        }
    }
}

/// The only rule inside the panel: separates sending a message from its workspace settings.
struct ComposerRowSeparator: View {
    @Environment(\.palette) private var palette
    @Environment(\.displayScale) private var scale

    var body: some View {
        Rectangle().fill(palette.line).frame(height: 1 / scale).accessibilityHidden(true)
    }
}

/// A bar item as a lifted chip (docs/design-system.md, Composer bar items): a 32pt pill with no outline and
/// no fill, raised off the panel by a contact shadow, an ambient shadow and a faint top highlight, behind a
/// 44pt touch target. `open` is its pressed state (its menu or sheet is showing): an accent ring and wash.
struct LiftedChip: ViewModifier {
    var open = false
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme

    static let height: CGFloat = 32

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 10).frame(height: Self.height)
            .background { chip }
            .frame(minHeight: 44).contentShape(Rectangle())
    }

    @ViewBuilder private var chip: some View {
        if open {
            ZStack {
                Capsule().fill(palette.accent.opacity(scheme == .dark ? 0.18 : 0.13))
                Capsule().strokeBorder(palette.accent, lineWidth: 1)
            }
        } else {
            ZStack {
                // Only the chip's shadow shows, cut away under it, so it has no fill of its own.
                Capsule().fill(Color.black)
                    .shadow(color: palette.chipContact, radius: 0.5, y: 1)
                    .shadow(color: palette.chipAmbient, radius: 4, y: 3)
                    .mask {
                        ZStack {
                            Rectangle().padding(-40)
                            Capsule().blendMode(.destinationOut)
                        }
                        .compositingGroup()
                    }
                // The 1pt highlight along the top edge, inside it.
                Capsule().fill(palette.chipHighlight)
                    .mask {
                        Capsule().overlay { Capsule().offset(y: 1).blendMode(.destinationOut) }
                            .compositingGroup()
                    }
            }
            .allowsHitTesting(false)
        }
    }
}

/// The down caret that says a lifted chip opens something.
struct ChipCaret: View {
    @Environment(\.palette) private var palette
    var body: some View {
        Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold)).foregroundStyle(palette.inkFaint)
            .accessibilityHidden(true)
    }
}

extension View {
    func composerPanel(_ style: ComposerPanel.Style, radius: CGFloat = ComposerPanel.radius) -> some View { modifier(ComposerPanel(style: style, radius: radius)) }
    func liftedChip(open: Bool = false) -> some View { modifier(LiftedChip(open: open)) }
}

/// The active chat’s folder in the workspace row. A phone can't
/// change a chat's folder, so the menu opens its files instead.
struct ComposerFolderMenu: View {
    let chat: ChatModel
    var openFiles: () -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette

    var body: some View {
        if let id = chat.session?.workspaceId {
            let name = store.workspaces.first { $0.id == id }?.name ?? String(localized: "Saved folder")
            Menu {
                Section(name) {
                    Button(action: openFiles) { Label("Files", systemImage: "folder") }
                        .disabled(chat.savedAt != nil)
                }
            } label: {
                HStack(spacing: 6) {
                    ComposerGlyph(name: "folder", size: 16).foregroundStyle(palette.inkSoft)
                    Text(name).font(.footnote.weight(.medium)).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                    ChipCaret()
                }
                .liftedChip()
            }
            .accessibilityLabel("Folder")
            .accessibilityValue(name)
            .accessibilityIdentifier("composer.folder")
        }
    }
}
