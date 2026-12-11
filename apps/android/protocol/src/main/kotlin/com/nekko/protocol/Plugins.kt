package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** One of the computer's plugins as a phone sees it (`plugins:list`, decision 0179). */
data class PluginInfo(
    val id: String,
    val name: String,
    val version: String,
    val level: Level,
    val enabled: Boolean,
    /** Show the level word next to the name (the desktop does for Mod and Full access). */
    val showsLevel: Boolean,
    val verified: Boolean,
    /** Why Nekko's safety list stopped it; null when it is not blocked. */
    val blockedReason: String?,
) {
    enum class Level(val wire: String) { STYLE("style"), MOD("mod"), FULL("full") }

    val blocked get() = blockedReason != null

    /** A phone turns a plugin off whenever it is on, and on only for Style and Mod, and never when blocked. */
    val canSwitch get() = !blocked && (enabled || level != Level.FULL)

    /** An off Full access plugin is turned on at the computer. */
    val needsComputer get() = !blocked && !enabled && level == Level.FULL

    companion object {
        /** The plugins in the computer's order; rows without an id or a known level are dropped. */
        fun list(e: JsonElement?): List<PluginInfo> = (e as? JsonArray).orEmpty().mapNotNull { one(it) }

        fun one(e: JsonElement?): PluginInfo? {
            val o = e as? JsonObject ?: return null
            val id = o.text("id") ?: return null
            val level = Level.entries.firstOrNull { it.wire == o.text("level") } ?: return null
            val blocked = o["blocked"] as? JsonObject
            return PluginInfo(
                id = id,
                name = o.text("name") ?: id,
                version = o.text("version").orEmpty(),
                level = level,
                enabled = o.flag("enabled"),
                showsLevel = o.flag("showsLevel"),
                verified = o.flag("verified"),
                blockedReason = blocked?.let { it.text("reason") ?: "" },
            )
        }
    }
}

/** A theme a Style plugin brings (`plugins:contributions`); colours are ARGB longs. */
data class PluginTheme(
    /** `<plugin id>:<theme id>`. */
    val id: String,
    val plugin: String,
    val pluginName: String,
    val label: String,
    val dark: Boolean,
    val accent: Long,
    val accent2: Long,
    val paper: Long?,
    val surface: Long?,
    val surface2: Long?,
    val ink: Long?,
    val inkSoft: Long?,
    val inkFaint: Long?,
    val line: Long?,
) {
    /** The same shape the computer sends, so a saved list reads back through [one]. */
    fun toJson(): JsonObject = buildJsonObject {
        fun hex(c: Long) = "#%06x".format(c and 0xFFFFFF)
        put("id", id); put("plugin", plugin); put("pluginName", pluginName); put("label", label)
        put("mode", if (dark) "dark" else "light")
        put("accent", hex(accent)); put("accent2", hex(accent2))
        for ((k, v) in listOf("paper" to paper, "surface" to surface, "surface2" to surface2, "ink" to ink, "inkSoft" to inkSoft, "inkFaint" to inkFaint, "line" to line)) {
            if (v != null) put(k, hex(v))
        }
    }

    companion object {
        /** `#rrggbb` as opaque ARGB; anything else is null. */
        fun colour(s: String?): Long? {
            if (s == null || s.length != 7 || s[0] != '#') return null
            return s.substring(1).toLongOrNull(16)?.let { 0xFF000000L or it }
        }

        fun list(e: JsonElement?): List<PluginTheme> = (e as? JsonArray).orEmpty().mapNotNull { one(it) }

        /** Needs an id, a label, a mode and both accents; the surfaces are optional (the palette's own are kept). */
        fun one(e: JsonElement?): PluginTheme? {
            val o = e as? JsonObject ?: return null
            val id = o.text("id") ?: return null
            val mode = o.text("mode")?.takeIf { it == "light" || it == "dark" } ?: return null
            return PluginTheme(
                id = id,
                plugin = o.text("plugin") ?: id.substringBefore(':'),
                pluginName = o.text("pluginName") ?: o.text("plugin") ?: id.substringBefore(':'),
                label = o.text("label") ?: return null,
                dark = mode == "dark",
                accent = colour(o.text("accent")) ?: return null,
                accent2 = colour(o.text("accent2")) ?: return null,
                paper = colour(o.text("paper")),
                surface = colour(o.text("surface")),
                surface2 = colour(o.text("surface2")),
                ink = colour(o.text("ink")),
                inkSoft = colour(o.text("inkSoft")),
                inkFaint = colour(o.text("inkFaint")),
                line = colour(o.text("line")),
            )
        }
    }
}

private fun JsonObject.text(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
private fun JsonObject.flag(k: String) = (this[k] as? JsonPrimitive)?.booleanOrNull ?: false
