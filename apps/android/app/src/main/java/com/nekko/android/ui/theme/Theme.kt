package com.nekko.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * Nekko Agent's palette, the desktop's tokens (docs/design-system.md) so the phone
 * reads as the same product. Dark is Dusk. The state colours are the desktop's
 * `-text` values, which pass 4.5:1 as words, so they serve glyphs and words alike.
 */
@Immutable
data class Palette(
    val paper: Color,
    val surface: Color,
    val surface2: Color,
    val line: Color,
    val ink: Color,
    val inkSoft: Color,
    val inkFaint: Color,
    val accent: Color,
    val accentInk: Color,
    val accentSoft: Color,
    val success: Color,
    val successSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    /** An agent waiting on you. */
    val attention: Color,
    val attentionSoft: Color,
    /** Petrol: notices, tips, "New", and work in flight that has not started yet (connecting, pending). */
    val info: Color,
    val infoSoft: Color,
    /** A quiet state: watching. Never a colour of its own. */
    val neutral: Color,
    val userBubble: Color,
    val userInk: Color,
    val code: Color,
    /** The desktop's context-source colours (`--cat-*`) that have no other token. */
    val catGuideline: Color,
    val catIndex: Color,
    /** The composer's lifted chip (docs/design-system.md): contact shadow, ambient shadow and a faint top highlight. */
    val chipContact: Color,
    val chipAmbient: Color,
    val chipHighlight: Color,
)

val LightPalette = Palette(
    paper = Color(0xFFFBFBFD),
    surface = Color(0xFFFFFFFF),
    surface2 = Color(0xFFF2F2F7),
    line = Color(0xFFE8E8EF),
    ink = Color(0xFF17171D),
    inkSoft = Color(0xFF52525E),
    inkFaint = Color(0xFF6A6A76),
    accent = Color(0xFF5A2352),
    accentInk = Color(0xFFFFFFFF),
    accentSoft = Color(0x215A2352),
    success = Color(0xFF226F49),
    successSoft = Color(0x24226F49),
    danger = Color(0xFFAF392C),
    dangerSoft = Color(0x24AF392C),
    warning = Color(0xFF87580C),
    warningSoft = Color(0x2487580C),
    attention = Color(0xFFA0490A),
    attentionSoft = Color(0x24A0490A),
    info = Color(0xFF1F6680),
    infoSoft = Color(0x241F6680),
    neutral = Color(0xFF8A8F98),
    userBubble = Color(0xFF5A2352),
    userInk = Color(0xFFFFFFFF),
    code = Color(0xFFF2F2F7),
    catGuideline = Color(0xFFA06FBF),
    catIndex = Color(0xFF3F9E97),
    chipContact = Color(0x2E1B1A22),
    chipAmbient = Color(0x241B1A22),
    chipHighlight = Color(0xFFFFFFFF),
)

val DarkPalette = Palette(
    paper = Color(0xFF0B0C14),
    surface = Color(0xFF14151F),
    surface2 = Color(0xFF1D1F2C),
    line = Color(0xFF252735),
    ink = Color(0xFFEAEAF4),
    inkSoft = Color(0xFFA3A4B6),
    inkFaint = Color(0xFF87899B),
    accent = Color(0xFFC084B5),
    accentInk = Color(0xFF0C0C11),
    accentSoft = Color(0x2EC084B5),
    success = Color(0xFF4EC98A),
    successSoft = Color(0x2E4EC98A),
    danger = Color(0xFFEF6A5D),
    dangerSoft = Color(0x2EEF6A5D),
    warning = Color(0xFFE0A44A),
    warningSoft = Color(0x2EE0A44A),
    attention = Color(0xFFF58A3A),
    attentionSoft = Color(0x2EF58A3A),
    info = Color(0xFF6BB8D4),
    infoSoft = Color(0x2E6BB8D4),
    neutral = Color(0xFF8A8F98),
    userBubble = Color(0xFF3A1438),
    userInk = Color(0xFFEAEAF4),
    code = Color(0xFF101016),
    catGuideline = Color(0xFFC08ADB),
    catIndex = Color(0xFF5BC8C0),
    chipContact = Color(0xCC000000),
    chipAmbient = Color(0x99000000),
    chipHighlight = Color(0x33FFFFFF),
)

/**
 * The palette with the computer's accent in place of Nekko's plum: the
 * accent, its soft tint, the text drawn on it (dark or white, whichever reads
 * better) and, in light mode, the user's bubble, as the desktop paints them.
 */
fun Palette.withAccent(argb: Long?, dark: Boolean): Palette {
    if (argb == null) return this
    val a = Color(argb)
    val onAccent = if (contrast(a, Color.White) >= contrast(a, Color(0xFF0C0C11))) Color.White else Color(0xFF0C0C11)
    return copy(
        accent = a,
        accentInk = onAccent,
        accentSoft = a.copy(alpha = if (dark) 0.18f else 0.13f),
        userBubble = if (dark) userBubble else a,
        userInk = if (dark) userInk else onAccent,
    )
}

/**
 * A desktop preset over the palette (the iPhone's `Palette.make`): its accent
 * when the computer sends none (System, Light and Dark keep Nekko's), and, in
 * the mode it was drawn for, its paper, surfaces, ink and line.
 */
fun Palette.withPreset(preset: ThemePreset?, accent: Long?, dark: Boolean): Palette {
    // A basic preset's old shipped violet (a computer from before the plum palette) reads as none.
    val sent = accent?.takeUnless { preset?.isBasic != false && it in ThemePreset.RETIRED_BASIC_ACCENTS }
    var p = withAccent(sent ?: preset?.takeIf { !it.isBasic }?.accent, dark)
    // A preset's surfaces only fit the mode it was drawn for.
    if (preset == null || (preset.mode == ThemePreset.Mode.DARK) != dark) return p
    fun c(v: Long?, old: Color) = v?.let { Color(it) } ?: old
    p = p.copy(
        paper = c(preset.paper, p.paper),
        surface = c(preset.surface, p.surface),
        surface2 = c(preset.surface2, p.surface2),
        ink = c(preset.ink, p.ink),
        inkSoft = c(preset.inkSoft, p.inkSoft),
        inkFaint = c(preset.inkFaint, p.inkFaint),
        line = c(preset.line, p.line),
    )
    return if (dark) p.copy(userInk = c(preset.ink, p.userInk)) else p
}

/** WCAG 2 contrast ratio between two colours (1..21). */
fun contrast(a: Color, b: Color): Float {
    val (x, y) = a.luminance() to b.luminance()
    return (maxOf(x, y) + 0.05f) / (minOf(x, y) + 0.05f)
}

private val LocalPalette = staticCompositionLocalOf { DarkPalette }

object Nekko {
    val palette: Palette
        @Composable @ReadOnlyComposable get() = LocalPalette.current

    val mono = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 18.sp)

    /** The composer's chips (model, computer, folder, asks first): the iPhone's footnote (13 pt medium). */
    val chip = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium)

    /**
     * The new-chat frost's four prism tints (the desktop's `new-chat-colors`, the iPhone's `NewChatBackdrop`), as top, middle and
     * bottom stops of a gradient laid over the page.
     */
    val prisms = listOf(
        listOf(Color(0xFF073B40), Color(0xFF154E50), Color(0xFFB38B3B)),
        listOf(Color(0xFF362B7D), Color(0xFF623982), Color(0xFFAD4F77)),
        listOf(Color(0xFF1E457E), Color(0xFF23697B), Color(0xFF4B9176)),
        listOf(Color(0xFF743958), Color(0xFF975844), Color(0xFFA4894C)),
    )

    /** The question beside Nekko over the open composer, the iPhone's title3 (20 pt semibold). */
    val greeting = TextStyle(fontSize = 20.sp, lineHeight = 25.sp, fontWeight = FontWeight.SemiBold)
}

private val typography = Typography().let { t ->
    t.copy(
        headlineMedium = t.headlineMedium.copy(fontSize = 28.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.4).sp),
        titleMedium = t.titleMedium.copy(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
        bodyLarge = t.bodyLarge.copy(fontSize = 16.sp, lineHeight = 23.sp),
        bodyMedium = t.bodyMedium.copy(fontSize = 14.sp, lineHeight = 19.sp),
        bodySmall = t.bodySmall.copy(fontSize = 12.sp, lineHeight = 16.sp),
    )
}

/** Material 3 with the Nekko palette; dynamic color is deliberately off. */
@Composable
fun NekkoTheme(dark: Boolean = isSystemInDarkTheme(), accent: Long? = null, preset: ThemePreset? = null, content: @Composable () -> Unit) {
    val p = (if (dark) DarkPalette else LightPalette).withPreset(preset, accent, dark)
    val scheme = if (dark) {
        darkColorScheme(
            primary = p.accent, onPrimary = p.accentInk, primaryContainer = p.accentSoft, onPrimaryContainer = p.ink,
            secondary = p.accent, onSecondary = p.accentInk, secondaryContainer = p.surface2, onSecondaryContainer = p.ink,
            background = p.paper, onBackground = p.ink, surface = p.paper, onSurface = p.ink,
            surfaceVariant = p.surface2, onSurfaceVariant = p.inkSoft, surfaceContainer = p.surface,
            surfaceContainerLow = p.surface, surfaceContainerHigh = p.surface2, surfaceContainerHighest = p.surface2,
            surfaceContainerLowest = p.paper,
            outline = p.inkFaint, outlineVariant = p.line, error = p.danger, onError = p.accentInk,
            errorContainer = p.dangerSoft, onErrorContainer = p.danger,
        )
    } else {
        lightColorScheme(
            primary = p.accent, onPrimary = p.accentInk, primaryContainer = p.accentSoft, onPrimaryContainer = p.ink,
            secondary = p.accent, onSecondary = p.accentInk, secondaryContainer = p.surface2, onSecondaryContainer = p.ink,
            background = p.paper, onBackground = p.ink, surface = p.paper, onSurface = p.ink,
            surfaceVariant = p.surface2, onSurfaceVariant = p.inkSoft, surfaceContainer = p.surface,
            surfaceContainerLow = p.surface, surfaceContainerHigh = p.surface2, surfaceContainerHighest = p.surface2,
            surfaceContainerLowest = p.surface,
            outline = p.inkFaint, outlineVariant = p.line, error = p.danger, onError = p.accentInk,
            errorContainer = p.dangerSoft, onErrorContainer = p.danger,
        )
    }
    val decoration = SeasonalDecoration.from(preset)
    CompositionLocalProvider(LocalPalette provides p, LocalSeasonalDecoration provides decoration) {
        MaterialTheme(colorScheme = scheme, typography = typography) {
            Box {
                content()
                if (decoration == SeasonalDecoration.WINTER) WinterSnow(Modifier.matchParentSize())
            }
        }
    }
}
