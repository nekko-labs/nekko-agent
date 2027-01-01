package com.nekko.android.ui.theme

/**
 * The themes on Customize's strip, in the iPhone's order. A family is one tile whose versions the
 * light and dark switch chooses between; the rest are one look each. Every other theme is in All themes.
 */
object ThemeStrip {
    /** One tile: [name] as shown, [light] and [dark] the version for each mode (the same when there is one). */
    data class Tile(val name: String, val light: ThemePreset, val dark: ThemePreset) {
        val hasBoth: Boolean get() = light != dark
        fun version(dark: Boolean) = if (dark) this.dark else light
        operator fun contains(choice: ThemeChoice) = choice.id == light.id || choice.id == dark.id
    }

    val tiles: List<Tile> = listOf("x-plum", "nebula", "terminal", "nord", "ember", "x-forest", "x-blueberry", "autumn", "winter").map { id ->
        val one = ThemePreset.find(id)
        if (one != null) Tile(one.label, one, one) else pair(id)!!
    }

    /** The light and dark versions [choice] is one of, whichever family; null when its theme has one look. */
    fun pairOf(choice: ThemeChoice): Tile? =
        ThemePreset.find(choice.id)?.takeIf { it.family != null }?.let { pair(it.id.substringBeforeLast('-')) }

    private fun pair(base: String): Tile? {
        val light = ThemePreset.find("$base-white") ?: return null
        val dark = ThemePreset.find("$base-dark") ?: return null
        return Tile(light.family ?: light.label, light, dark)
    }

    /** Not on the strip: the All themes row then says its name. */
    fun isElsewhere(choice: ThemeChoice) = choice != ThemeChoice.SYSTEM && tiles.none { choice in it }
}
