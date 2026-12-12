package com.nekko.android.ui.theme

import com.nekko.protocol.PluginTheme

/**
 * The themes the computer's Style plugins bring, as the phone last read them
 * (kept in [com.nekko.android.data.ThemePrefs] so a chosen one draws offline
 * and at launch). [ThemePreset.find] looks here after the built-in catalog.
 */
object PluginThemes {
    @Volatile private var presets: List<ThemePreset> = emptyList()

    fun set(themes: List<PluginTheme>) {
        presets = themes.map(::preset)
    }

    fun find(id: String?): ThemePreset? = presets.firstOrNull { it.id == id }

    fun preset(t: PluginTheme) = ThemePreset(
        id = t.id,
        label = t.label,
        mode = if (t.dark) ThemePreset.Mode.DARK else ThemePreset.Mode.LIGHT,
        accent = t.accent,
        accent2 = t.accent2,
        family = null,
        paper = t.paper,
        surface = t.surface,
        surface2 = t.surface2,
        ink = t.ink,
        inkSoft = t.inkSoft,
        inkFaint = t.inkFaint,
        line = t.line,
    )
}
