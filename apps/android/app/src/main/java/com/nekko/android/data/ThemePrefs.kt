package com.nekko.android.data

import android.content.Context
import androidx.core.content.edit
import com.nekko.android.ui.theme.PluginThemes
import com.nekko.android.ui.theme.ThemeChoice
import com.nekko.protocol.PluginTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray

/** The phone's own appearance choice. Not secret, so plain preferences (excluded from backup like the rest). */
class ThemePrefs(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    // The computer's plugin themes as last read, before the choice so a chosen one resolves at launch.
    private val _pluginThemes = MutableStateFlow(
        PluginTheme.list(runCatching { Json.parseToJsonElement(prefs.getString(PLUGIN_KEY, null) ?: "[]") }.getOrNull()),
    ).also { PluginThemes.set(it.value) }
    val pluginThemes: StateFlow<List<PluginTheme>> = _pluginThemes.asStateFlow()

    private val _choice = MutableStateFlow(ThemeChoice.from(prefs.getString(KEY, null)))
    val choice: StateFlow<ThemeChoice> = _choice.asStateFlow()

    fun set(choice: ThemeChoice) {
        prefs.edit { putString(KEY, choice.id) }
        _choice.value = choice
    }

    /**
     * The themes the computer's plugins bring now (only after a successful read; offline keeps the last).
     * A chosen theme that is gone draws as Match this phone, and comes back if the plugin does.
     */
    fun setPluginThemes(themes: List<PluginTheme>) {
        if (themes == _pluginThemes.value) return
        prefs.edit { putString(PLUGIN_KEY, JsonArray(themes.map { it.toJson() }).toString()) }
        PluginThemes.set(themes)
        _pluginThemes.value = themes
        _choice.value = ThemeChoice.from(prefs.getString(KEY, null))
    }

    private companion object {
        const val PREFS = "nekko_ui"
        const val KEY = "theme"
        const val PLUGIN_KEY = "plugin_themes"
    }
}
