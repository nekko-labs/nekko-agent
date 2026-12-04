import SwiftUI
#if os(iOS)
import UIKit
#endif

/// The brand's fixed colours (spec/brand/colour-palette.md), for what does not follow
/// the theme: the launch screen and opening animation, the app lock cover, the pixel
/// mascot and the Live Activity's cat. Themed surfaces use `Palette` instead.
/// Shared with the widget extension. Keep in step with the launch storyboard's ground,
/// the desktop (splash.ts, Mascot.tsx) and Android (res/values/colors.xml).
enum BrandColor {
    /// The main plum, the app icon's tile: `#190019`.
    static let plum = Color(red: 0x19 / 255, green: 0x00 / 255, blue: 0x19 / 255)
    /// The secondary as a small accent on dark: `#C99BB3` (the dark app icon's cat).
    static let plumLight = Color(red: 0xC9 / 255, green: 0x9B / 255, blue: 0xB3 / 255)
    /// Dark Nekko's accent, `#C084B5`: small accents and filled buttons on a fixed dark
    /// card (the Live Activity), 5.8:1 on its ground and 6.7:1 under its dark text.
    static let accentOnDark = Color(red: 0xC0 / 255, green: 0x84 / 255, blue: 0xB5 / 255)
    /// The cat's line on plum: white, as on the app icon.
    static let mark = Color.white
    /// Nekko, the pixel mascot, in his fixed colours (spec/brand/colour-palette.md):
    /// near-black face `#16161C`, pale line `#F3E8EE`, white eyes, mouth `#854F6C`.
    static let nekkoFace = Color(red: 0x16 / 255, green: 0x16 / 255, blue: 0x1C / 255)
    static let nekkoLine = Color(red: 0xF3 / 255, green: 0xE8 / 255, blue: 0xEE / 255)
    static let nekkoEyes = Color.white
    static let nekkoNose = Color(red: 0x85 / 255, green: 0x4F / 255, blue: 0x6C / 255)

    // Dusk's state and ink tokens (`Palette.make(dark: true)`, docs/design-system.md), for status
    // glyphs on a fixed dark surface that cannot read the theme: the Live Activity card and the watch.
    /// `--ink-faint` in Dusk: quiet marks (a clock, an info check) on the car screen and the watch.
    static let inkFaintOnDark = Color(red: 0x87 / 255, green: 0x89 / 255, blue: 0x9B / 255)
    /// `--neutral`: watching (Zz). A quiet state, never a colour of its own.
    static let neutralOnDark = Color(red: 0x8A / 255, green: 0x8F / 255, blue: 0x98 / 255)
    /// `--success-text` in Dusk: working (the rocket) and done (the check).
    static let successOnDark = Color(red: 0x4E / 255, green: 0xC9 / 255, blue: 0x8A / 255)
    /// `--attention-text` in Dusk: an agent waiting on you (the question mark).
    static let attentionOnDark = Color(red: 0xF5 / 255, green: 0x8A / 255, blue: 0x3A / 255)
    /// `--danger-text` in Dusk: stopped on an error (the cross).
    static let dangerOnDark = Color(red: 0xEF / 255, green: 0x6A / 255, blue: 0x5D / 255)

    #if os(iOS)
    // The basic palette's state tokens in light and dark (`Palette.make`), for the Home
    // Screen widget, which follows the phone's appearance but cannot read the theme.
    /// `--success-text`: the computer is online.
    static let success = adaptive(light: (0x22, 0x6F, 0x49), dark: (0x4E, 0xC9, 0x8A))
    /// `--attention-text`: chats waiting on you.
    static let attention = adaptive(light: (0xA8, 0x4C, 0x0A), dark: (0xF5, 0x8A, 0x3A))

    private static func adaptive(light: (Int, Int, Int), dark: (Int, Int, Int)) -> Color {
        Color(UIColor { traits in
            let (r, g, b) = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: 1)
        })
    }
    #endif
}
