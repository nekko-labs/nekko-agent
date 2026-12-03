package com.nekko.android

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import java.time.LocalDate
import java.time.Month

/**
 * The seasonal themes' limited launcher icons (the iPhone's SeasonalIcon). Spooky (#2118): a fall
 * night behind the cat, from October 1 through Halloween. Winter (#2411): a snowy night under the
 * aurora, from December 1 through the end of February. Outside its season, or on any other theme,
 * the app keeps its usual icon. The icons are activity aliases of MainActivity; exactly one is enabled.
 */
object SeasonalIcon {
    private const val DEFAULT = "com.nekko.android.LauncherDefault"
    const val SPOOKY = "com.nekko.android.LauncherSpooky"
    const val WINTER = "com.nekko.android.LauncherWinter"
    private val ALL = listOf(DEFAULT, SPOOKY, WINTER)

    /** The alias that should show for a theme preset id on a day; null is the usual icon. */
    fun wanted(preset: String?, date: LocalDate = LocalDate.now()): String? = when (preset) {
        "autumn" -> SPOOKY.takeIf { date.month == Month.OCTOBER }
        "winter" -> WINTER.takeIf { date.month in setOf(Month.DECEMBER, Month.JANUARY, Month.FEBRUARY) }
        else -> null
    }

    /** Switch only when it changes: some launchers move or re-add the icon each time. */
    fun sync(context: Context, preset: String?, date: LocalDate = LocalDate.now()) {
        val pm = context.packageManager
        val pkg = context.packageName
        val want = wanted(preset, date) ?: DEFAULT
        val on = ComponentName(pkg, want)
        val off = ALL.filter { it != want }.map { ComponentName(pkg, it) }
        if (enabled(pm, on) && off.none { enabled(pm, it) }) return
        // The wanted one first, so the app always has a launcher entry.
        pm.setComponentEnabledSetting(on, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
        for (c in off) pm.setComponentEnabledSetting(c, PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP)
    }

    /** The manifest's default: the usual icon enabled, the seasonal ones not. */
    private fun enabled(pm: PackageManager, c: ComponentName): Boolean = when (pm.getComponentEnabledSetting(c)) {
        PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
        PackageManager.COMPONENT_ENABLED_STATE_DISABLED -> false
        else -> c.className == DEFAULT
    }
}
