import NekkoProtocol
import SwiftUI
import UIKit

/// A desktop theme preset (`ThemePreset`, packages/shared/src/themes.ts); the
/// catalog itself is `ThemePresets.swift`, written from the desktop's.
struct ThemePreset: Identifiable {
    enum Mode { case system, light, dark }
    let id, label: String
    let mode: Mode
    let accent, accent2: Int
    /// The experimental family this is a version of; `label` then names the version.
    let family: String?
    let paper, surface, surface2, ink, inkSoft, inkFaint, line: Int?

    /// A desktop preset, or one of the computer's plugin themes (cached on this iPhone).
    @MainActor static func find(_ id: String?) -> ThemePreset? {
        all.first { $0.id == id } ?? PluginThemes.shared.presets.first { $0.id == id }
    }
    /// System, Light and Dark keep the phone's own palette (its accents are tuned for contrast).
    var isBasic: Bool { ["system", "light", "dark"].contains(id) }
    /// The violet System, Light and Dark shipped before the plum palette; desktops still save them.
    static let retiredBasicAccents: Set<Int> = [0x6D5EFC, 0x8B7DFF]
    var isSpooky: Bool { id == "autumn" }
}

/// The themes of the computer's Style plugins that are on (decision 0179), kept in UserDefaults so a
/// chosen one still draws offline. Replaced each time a computer sends them; a theme that is gone
/// from the list stops resolving, and the app draws its default look instead.
@MainActor
@Observable
final class PluginThemes {
    static let shared = PluginThemes(defaults: .standard)
    private static let key = "pluginThemes"

    private(set) var presets: [ThemePreset]
    private let d: UserDefaults

    init(defaults: UserDefaults) {
        d = defaults
        let cached = defaults.string(forKey: Self.key).flatMap { try? JSONValue.parse($0) }
        presets = PluginTheme.list(cached).map(Self.preset)
    }

    func set(_ themes: [PluginTheme]) {
        let next = themes.map(Self.preset)
        presets = next
        d.set(JSONValue.array(themes.map { $0.json() }).serialized(), forKey: Self.key)
    }

    /// The plugin's name is the family, so the list reads "Dusk · Night".
    static func preset(_ t: PluginTheme) -> ThemePreset {
        func i(_ c: UInt32?) -> Int? { c.map(Int.init) }
        return ThemePreset(id: t.id, label: t.label, mode: t.mode == .dark ? .dark : .light, accent: Int(t.accent), accent2: Int(t.accent2),
                           family: t.pluginName, paper: i(t.paper), surface: i(t.surface), surface2: i(t.surface2),
                           ink: i(t.ink), inkSoft: i(t.inkSoft), inkFaint: i(t.inkFaint), line: i(t.line))
    }
}

/// Nekko Agent's palette (same values as Android's `Theme.kt` and the desktop),
/// with the computer's accent when it sends one, and a preset's surfaces and ink.
struct Palette {
    var paper, surface, surface2, line, ink, inkSoft, inkFaint, accent, onAccent: Color
    /// State colours (docs/design-system.md): the desktop's `-text` values, which pass 4.5:1 as
    /// words and so serve the phone's glyphs and words alike. `attention` is an agent waiting on
    /// you, `info` is Petrol (notices, tips, "New", in flight but not yet working), `neutral` is
    /// a quiet state (watching).
    var success, danger, warning, attention, info, neutral: Color
    var userBubble, userInk, code: Color
    /// The desktop's `--cat-guideline` and `--cat-index`, for the context breakdown's sources.
    var catGuideline, catIndex: Color
    /// The composer's lifted chip (docs/design-system.md): a 1pt contact shadow, a soft ambient shadow
    /// and a faint top highlight that lift a bar item off the panel. Same values as Android's `Palette`.
    var chipContact, chipAmbient, chipHighlight: Color

    static func make(dark: Bool, accent: UInt32?, preset: ThemePreset? = nil) -> Palette {
        let base = dark ? 0xC084B5 : 0x5A2352
        // A basic preset's old shipped violet (a computer from before the plum palette) reads as none.
        let sent = accent.map { Int($0) }.flatMap { preset?.isBasic != false && ThemePreset.retiredBasicAccents.contains($0) ? nil : $0 }
        let tinted = sent ?? preset.flatMap { $0.isBasic ? nil : $0.accent }
        let a = tinted ?? base
        // Whichever of white or near-black reads better on the accent (WCAG contrast).
        let onAccent = contrast(a, 0xFFFFFF) >= contrast(a, 0x0C0C11) ? Color.white : Color(hex: 0x0C0C11)
        var p: Palette
        if dark {
            // Dusk, the desktop's dark neutrals.
            p = Palette(paper: Color(hex: 0x0B0C14), surface: Color(hex: 0x14151F), surface2: Color(hex: 0x1D1F2C),
                        line: Color(hex: 0x252735), ink: Color(hex: 0xEAEAF4), inkSoft: Color(hex: 0xA3A4B6),
                        inkFaint: Color(hex: 0x87899B), accent: Color(hex: a), onAccent: onAccent,
                        success: Color(hex: 0x4EC98A), danger: Color(hex: 0xEF6A5D), warning: Color(hex: 0xE0A44A),
                        attention: Color(hex: 0xF58A3A), info: Color(hex: 0x6BB8D4), neutral: Color(hex: 0x8A8F98),
                        userBubble: tinted == nil ? Color(hex: 0x3A1438) : Color(hex: a).opacity(0.28),
                        userInk: Color(hex: 0xEAEAF4), code: Color(hex: 0x101016),
                        catGuideline: Color(hex: 0xC08ADB), catIndex: Color(hex: 0x5BC8C0),
                        chipContact: Color.black.opacity(0.80), chipAmbient: Color.black.opacity(0.60), chipHighlight: Color.white.opacity(0.20))
        } else {
            p = Palette(paper: Color(hex: 0xFBFBFD), surface: .white, surface2: Color(hex: 0xF2F2F7),
                        line: Color(hex: 0xE8E8EF), ink: Color(hex: 0x17171D), inkSoft: Color(hex: 0x52525E),
                        inkFaint: Color(hex: 0x5E5E6A), accent: Color(hex: a), onAccent: onAccent,
                        success: Color(hex: 0x226F49), danger: Color(hex: 0xAF392C), warning: Color(hex: 0x87580C),
                        attention: Color(hex: 0xA0490A), info: Color(hex: 0x1F6680), neutral: Color(hex: 0x8A8F98),
                        userBubble: Color(hex: a), userInk: onAccent, code: Color(hex: 0xF2F2F7),
                        catGuideline: Color(hex: 0xA06FBF), catIndex: Color(hex: 0x3F9E97),
                        chipContact: Color(hex: 0x1B1A22).opacity(0.18), chipAmbient: Color(hex: 0x1B1A22).opacity(0.14), chipHighlight: .white)
        }
        // A preset's surfaces only fit the mode it was drawn for.
        guard let preset, (preset.mode == .dark) == dark else { return p }
        func set(_ k: WritableKeyPath<Palette, Color>, _ v: Int?) { if let v { p[keyPath: k] = Color(hex: v) } }
        set(\.paper, preset.paper)
        set(\.surface, preset.surface)
        set(\.surface2, preset.surface2)
        set(\.ink, preset.ink)
        set(\.inkSoft, preset.inkSoft)
        set(\.inkFaint, preset.inkFaint)
        set(\.line, preset.line)
        if dark { set(\.userInk, preset.ink) }
        return p
    }

    /// WCAG 2 contrast ratio between two sRGB colours (1...21).
    static func contrast(_ a: Int, _ b: Int) -> Double {
        let (x, y) = (luminance(a), luminance(b))
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    static func luminance(_ rgb: Int) -> Double {
        func ch(_ v: Int) -> Double {
            let c = Double(v) / 255
            return c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * ch(rgb >> 16 & 0xff) + 0.7152 * ch(rgb >> 8 & 0xff) + 0.0722 * ch(rgb & 0xff)
    }
}

extension Color {
    init(hex: Int) {
        self.init(.sRGB, red: Double(hex >> 16 & 0xff) / 255, green: Double(hex >> 8 & 0xff) / 255, blue: Double(hex & 0xff) / 255)
    }
}

/// The app's ground: the theme's paper washed with its accent, strongest at the top, so
/// every theme has its own colour (the default is Nekko plum). Lists and forms sit on it
/// as the desktop's panels sit on its paper.
struct AppBackdrop: View {
    /// The accent's share at the top: faint ink and coloured text keep 4.5:1 on it (`PaletteTests`).
    static let lightWash = 0.14, darkWash = 0.16
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let dark = scheme == .dark
        LinearGradient(colors: [palette.accent.opacity(dark ? Self.darkWash : Self.lightWash), palette.accent.opacity(dark ? 0.05 : 0.04)],
                       startPoint: .top, endPoint: .bottom)
            .background(palette.paper)
            .ignoresSafeArea()
            .accessibilityHidden(true)
    }
}

extension View {
    /// A screen on the app's coloured ground (`AppBackdrop`), its list or form background hidden.
    func appBackground() -> some View {
        scrollContentBackground(.hidden).background { AppBackdrop() }
    }
}

private struct PaletteKey: EnvironmentKey {
    static let defaultValue = Palette.make(dark: false, accent: nil)
}

extension EnvironmentValues {
    var palette: Palette {
        get { self[PaletteKey.self] }
        set { self[PaletteKey.self] = newValue }
    }
}

/// The theme's accent as UIKit's tint on every window of the scene. SwiftUI's `.tint` does
/// not reach what UIKit draws (popovers, menus, alerts, the keyboard's toolbar,
/// `UIColor.tintColor` in text views), which otherwise fell back to the system blue.
private struct WindowTint: UIViewRepresentable {
    let color: Color

    func makeUIView(context: Context) -> Probe {
        let view = Probe()
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        return view
    }

    func updateUIView(_ view: Probe, context: Context) { view.tint = UIColor(color) }

    final class Probe: UIView {
        var tint: UIColor? { didSet { apply() } }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            apply()
        }

        private func apply() {
            guard let tint, let scene = window?.windowScene else { return }
            for window in scene.windows where window.tintColor != tint { window.tintColor = tint }
        }
    }
}

/// Resolves the app's color scheme and palette from the phone's choice and the computer's look.
struct Themed: ViewModifier {
    let choice: String
    let appearance: Appearance?
    var reduceMotion: ReduceMotionChoice = .system
    @Environment(\.colorScheme) private var system
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion

    func body(content: Content) -> some View {
        let scheme = resolved
        let palette = Palette.make(dark: (scheme ?? system) == .dark, accent: choice == Prefs.matchComputer ? appearance?.accent : nil, preset: preset)
        content
            .overlay {
                if SeasonalDecoration(preset: preset) == .winter { WinterSnow().environment(\.palette, palette) }
            }
            .environment(\.seasonalDecoration, SeasonalDecoration(preset: preset))
            .environment(\.palette, palette)
            .environment(\.reduceMotion, ReduceMotion.resolve(reduceMotion, system: systemReduceMotion))
            .preferredColorScheme(scheme)
            .tint(palette.accent)
            .background { WindowTint(color: palette.accent) }
    }

    private var preset: ThemePreset? { Prefs.preset(choice, computer: appearance) }

    private var resolved: ColorScheme? {
        if choice == Prefs.matchComputer {
            switch appearance?.theme {
            case .light?: return .light
            case .dark?: return .dark
            default: return nil
            }
        }
        switch preset?.mode {
        case .light?: return .light
        case .dark?: return .dark
        default: return nil
        }
    }
}
