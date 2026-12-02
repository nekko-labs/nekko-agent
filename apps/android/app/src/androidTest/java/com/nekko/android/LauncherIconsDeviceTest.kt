package com.nekko.android

import android.content.ComponentName
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.Build
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.time.LocalDate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/**
 * #2118, #2411: the launcher icon in light and dark mode, the Spooky theme's October icon and the
 * Winter theme's December to February icon. The icons are drawn as the launcher gets them
 * (adaptive, masked) side by side into one picture under `evidence/`; [SeasonalIcon.sync]
 * switches the enabled alias and back.
 */
@RunWith(AndroidJUnit4::class)
class LauncherIconsDeviceTest {
    private val app get() = ApplicationProvider.getApplicationContext<NekkoApp>()
    private val pm get() = app.packageManager
    private val default get() = ComponentName(app.packageName, "com.nekko.android.LauncherDefault")
    private val spooky get() = ComponentName(app.packageName, SeasonalIcon.SPOOKY)
    private val winter get() = ComponentName(app.packageName, SeasonalIcon.WINTER)
    private fun on(c: ComponentName, manifest: Boolean) = when (pm.getComponentEnabledSetting(c)) {
        PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
        PackageManager.COMPONENT_ENABLED_STATE_DISABLED -> false
        else -> manifest
    }

    @After fun back() = SeasonalIcon.sync(app, preset = null)

    @Test fun lightDarkAndSeasonalIcons() {
        val size = 288
        val out = Bitmap.createBitmap(size * 4 + 100, size + 40, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out).apply { drawColor(Color.rgb(0x88, 0x88, 0x88)) }
        fun draw(i: Int, night: Boolean, res: Int) {
            val config = Configuration(app.resources.configuration).apply {
                uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or (if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
            }
            val icon = app.createConfigurationContext(config).getDrawable(res)!!
            val x = 20 + i * (size + 20)
            icon.setBounds(x, 20, x + size, 20 + size)
            icon.draw(canvas)
        }
        draw(0, night = false, R.mipmap.ic_launcher)
        draw(1, night = true, R.mipmap.ic_launcher)
        draw(2, night = false, R.mipmap.ic_launcher_spooky)
        draw(3, night = false, R.mipmap.ic_launcher_winter)
        val device = InstrumentationRegistry.getArguments().getString("nekkoDevice") ?: Build.MODEL.replace(' ', '_')
        val dir = File(app.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "launcher-icons-$device.png").outputStream().use { out.compress(Bitmap.CompressFormat.PNG, 100, it) }

        fun shown() = Triple(on(default, true), on(spooky, false), on(winter, false))
        // Out of season, or on another theme: the usual icon.
        SeasonalIcon.sync(app, "autumn", date = LocalDate.of(2026, 11, 17))
        assertEquals(Triple(true, false, false), shown())
        // October on the Spooky theme: the Spooky icon, and only it.
        SeasonalIcon.sync(app, "autumn", date = LocalDate.of(2026, 10, 15))
        assertEquals(Triple(false, true, false), shown())
        // December on the Winter theme: the Winter icon, and only it.
        SeasonalIcon.sync(app, "winter", date = LocalDate.of(2026, 12, 15))
        assertEquals(Triple(false, false, true), shown())
        SeasonalIcon.sync(app, "winter", date = LocalDate.of(2027, 3, 1))
        assertEquals(Triple(true, false, false), shown())
        SeasonalIcon.sync(app, "nebula", date = LocalDate.of(2026, 12, 15))
        assertEquals(Triple(true, false, false), shown())
    }
}
