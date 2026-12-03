package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.ui.screens.ChatStatusIcon
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.android.ui.theme.THEME_PRESETS
import com.nekko.protocol.Activity
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The base Dark look's neutrals, the state glyphs and the state words (#2405); no computer or network. */
@RunWith(AndroidJUnit4::class)
class DuskTokensEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun duskStateTokensEvidence() {
        compose.setContent {
            NekkoTheme(dark = true, preset = THEME_PRESETS.first { it.id == "dark" }) {
                val p = Nekko.palette
                Column(Modifier.fillMaxSize().background(p.paper).padding(20.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                    Text("Dark", color = p.ink)
                    Column(Modifier.background(p.surface2).padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        for ((label, activity, watch) in listOf(
                            Triple("Working", Activity.RUNNING, 0L),
                            Triple("Needs you", Activity.NEEDS_YOU, 0L),
                            Triple("Watching", null, 1L),
                            Triple("Done", null, 0L),
                        )) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                ChatStatusIcon(activity, false, watch)
                                Text(label, color = p.inkSoft)
                            }
                        }
                    }
                    Text("Connected", color = p.success)
                    Text("Expiring soon", color = p.warning)
                    Text("Could not reach the computer", color = p.danger)
                    Text("Faint detail", color = p.inkFaint)
                }
            }
        }
        compose.waitForIdle()
        Thread.sleep(700)
        compose.waitForIdle()
        var shot: Bitmap? = null
        for (attempt in 0 until 10) {
            shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (shot != null) break
            Thread.sleep(300)
        }
        val bitmap = shot ?: error("No screenshot")
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "dusk-tokens.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
