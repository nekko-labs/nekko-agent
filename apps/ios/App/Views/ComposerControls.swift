import NekkoKit
import SwiftUI

/// The desktop composer's own line icons (ComposerIcons in the asset catalog), tinted from the theme (#2448).
struct ComposerGlyph: View {
    let name: String
    var size: CGFloat = 20

    /// The composer's +, larger than its neighbours and in the accent.
    static let plus: CGFloat = 28

    var body: some View {
        Image("composer-\(name)").renderingMode(.template).resizable().scaledToFit()
            .frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// What a new chat is: the desktop's create menu rows (CreateMenu.tsx). A video chat is a chat whose
/// `chatType` is `video`; a photo chat is an image chat; a voice chat has `chatType` `voice`.
enum NewChatKind: String, Equatable, CaseIterable {
    case agent, photo, video, voice

    var title: LocalizedStringKey {
        switch self {
        case .agent: "Chat"
        case .photo: "Photo"
        case .video: "Video"
        case .voice: "Voice"
        }
    }

    /// The + menu's second line under each kind.
    var detail: LocalizedStringKey {
        switch self {
        case .agent: "Works on your computer"
        case .photo: "Makes an image from words"
        case .video: "A short video from a story"
        case .voice: "Narrate, voice over and more"
        }
    }

    /// The wire's name for it (`Session.chatType`).
    var chatType: String {
        switch self {
        case .agent: "multimodal"
        case .photo: "image"
        case .video: "video"
        case .voice: "voice"
        }
    }

    init(chatType: String?) { self = [NewChatKind.photo, .video, .voice].first { $0.chatType == chatType } ?? .agent }

    var symbol: String {
        switch self {
        case .agent: "bubble.left"
        case .photo: "photo"
        case .video: "video"
        case .voice: "waveform"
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
    /// How far past the panel its shadow may show: more than three times the wide layer's 25 pt blur and its 18 pt drop.
    static let shadowReach: CGFloat = 160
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
                // under the panel so the glass shows what is behind it, not its own shadow. The two layers are
                // side by side: chained, the tight one would shadow the wide glow too and dim it all around.
                // The mask reaches well past the widest blur, so the glow never ends on a straight edge.
                ZStack {
                    shape.fill(Color.black).shadow(color: wide, radius: style == .glass ? 25 : 8, y: style == .glass ? 18 : 8)
                    shape.fill(Color.black).shadow(color: tight, radius: 2, y: 2)
                }
                    .mask {
                        ZStack {
                            Rectangle().padding(-Self.shadowReach)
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

/// The mode chip beside +, as the desktop's `ChatModePicker`: Chat, Photo, Video or Voice.
/// What a chat is, not how it is set up: that is its configuration.
struct ComposerModeChip: View {
    let kind: NewChatKind
    /// `chat` or `newChat`, the start of its accessibility ids.
    let scope: String
    var choose: (NewChatKind) -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        Menu {
            ForEach(NewChatKind.allCases, id: \.self) { k in
                Toggle(isOn: Binding(get: { k == kind }, set: { _ in if k != kind { choose(k) } })) {
                    Text(k.title)
                    Text(k.detail)
                    Image(systemName: k.symbol)
                }
                .accessibilityIdentifier("\(scope).kind.\(k.rawValue)")
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: kind.symbol).font(.system(size: 13, weight: .medium)).foregroundStyle(palette.accent)
                Text(kind.title).foregroundStyle(palette.ink).lineLimit(1).fixedSize()
                ChipCaret()
            }
            .font(.footnote.weight(.medium))
            .liftedChip()
        }
        .menuOrder(.fixed)
        .accessibilityLabel("Mode")
        .accessibilityValue(Text(kind.title))
        .accessibilityIdentifier("\(scope).mode")
    }
}

/// The row under the box, on a shelf a tone below it (the desktop's `.composer-drawer`): narrower than the
/// box and starting at its bottom edge. A solid box hides the part tucked behind it; a glass one would show
/// it through, so there the shelf starts right at the edge.
struct ComposerDrawer: ViewModifier {
    var style: ComposerPanel.Style = .solid

    static let inset: CGFloat = 12
    private var tuck: CGFloat { style == .solid ? ComposerPanel.radius : 0 }

    func body(content: Content) -> some View {
        content
            .environment(\.inComposerDrawer, true)
            .padding(.top, tuck)
            .background { ComposerDrawerGround(style: style) }
            .padding(.horizontal, Self.inset)
            .padding(.top, -tuck)
    }
}

/// Chips on the shelf: whole names in a line that scrolls when they don't fit, fading out at its end.
struct ComposerChipRow<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView(.horizontal) { HStack(spacing: 6) { content }.padding(.trailing, 12) }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .mask {
                HStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 12)
                }
            }
    }
}

/// The shelf itself, which New chat's morph lays out on its own.
struct ComposerDrawerGround: View {
    var style: ComposerPanel.Style = .solid
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
        let shape = UnevenRoundedRectangle(bottomLeadingRadius: ComposerPanel.radius, bottomTrailingRadius: ComposerPanel.radius, style: .continuous)
        ZStack {
            if style == .glass && !reduceTransparency {
                shape.fill(.ultraThinMaterial)
                fill(shape).opacity(0.55)
            } else {
                fill(shape)
            }
            shape.stroke(palette.line, lineWidth: 1)
        }
    }

    @ViewBuilder private func fill(_ shape: UnevenRoundedRectangle) -> some View {
        if scheme == .dark {
            shape.fill(palette.paper)
            shape.fill(palette.surface.opacity(0.55))
        } else {
            shape.fill(palette.surface2)
        }
    }
}

private struct InComposerDrawer: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// A chip on the shelf takes the box's own surface in light themes, so it stands off the shelf.
    var inComposerDrawer: Bool {
        get { self[InComposerDrawer.self] }
        set { self[InComposerDrawer.self] = newValue }
    }
}

/// A bar item as a chip (docs/design-system.md, Composer bar items): a 32pt tonal pill with no outline,
/// set on the panel by a soft 1pt contact shadow, behind a 44pt touch target. `open` is its pressed state
/// (its menu or sheet is showing): an accent ring and wash.
struct LiftedChip: ViewModifier {
    var open = false
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.inComposerDrawer) private var inDrawer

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
            Capsule().fill(inDrawer && scheme == .light ? palette.surface : palette.surface2.opacity(0.6))
                .shadow(color: palette.chipContact, radius: 1, y: 1)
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
    func composerDrawer(_ style: ComposerPanel.Style = .solid) -> some View { modifier(ComposerDrawer(style: style)) }
}
