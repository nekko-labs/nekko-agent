package com.nekko.android

import android.graphics.Bitmap
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.connection.Notices
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.ui.settings.ConnectionSection
import com.nekko.android.ui.settings.SettingsDeps
import com.nekko.android.ui.theme.NekkoTheme
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Settings → Connection → Notify me about, with the CI runners switch (#3516), the iPhone's
 * RunnerNotifyEvidenceTests. Compiles on a revision without the switch, for the before picture.
 * Screenshot `evidence/runner-notify-<device>.png`.
 */
@RunWith(AndroidJUnit4::class)
class RunnerNotifyEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app get() = ApplicationProvider.getApplicationContext<NekkoApp>()

    @Test fun notifyMeAboutListsCIRunners() {
        val prefs = PhonePrefs(object : PrefStore {
            val map = HashMap<String, String>()
            override fun getString(name: String) = map[name]
            override fun putString(name: String, value: String?) { if (value == null) map.remove(name) else map[name] = value }
        })
        Notices.migrate(prefs)
        val deps = SettingsDeps(app.computers, app.themePrefs, prefs, open = {})
        compose.setContent { NekkoTheme(dark = false) { Column(Modifier.verticalScroll(rememberScrollState())) { ConnectionSection(deps) } } }
        compose.onNodeWithTag("settings.testNotification").performScrollTo()
        compose.waitForIdle()
        Thread.sleep(700)
        val shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: error("no screenshot")
        val dir = File(app.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "runner-notify-${Build.MODEL.replace(' ', '_')}.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
