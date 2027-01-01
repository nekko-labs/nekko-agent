package com.nekko.android

import android.graphics.Bitmap
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.ui.chat.Composer
import com.nekko.android.ui.chat.MicUi
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.android.voice.Engine
import com.nekko.android.voice.MicState
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * The chat's message box in the states the unified design draws (phone-unified-chat-design-v3.html): empty,
 * a long message, working with nothing to queue, and dictating. It uses only the Composer API that main has
 * too, so the same file captures the before shots on the base commit.
 */
@RunWith(AndroidJUnit4::class)
class UnifiedBoxEvidenceTest {
    @get:Rule val compose = createComposeRule()

    private val label = InstrumentationRegistry.getArguments().getString("nekkoRevision") ?: "after"

    private fun box(name: String, text: String? = null, running: Boolean = false, mic: MicState = MicState.Idle) {
        compose.setContent {
            NekkoTheme(dark = false) {
                Box(Modifier.fillMaxSize().background(Nekko.palette.paper), contentAlignment = Alignment.BottomCenter) {
                    Composer(
                        running = running, blocked = null, queued = emptyList(), onSend = { _, _, _ -> }, onStop = {},
                        initialText = text,
                        mic = MicUi(mic, null, "Studio Mac") { },
                        onVoiceConversation = {},
                        footer = { Text("Ask first  ·  Opus 4.7 · High", color = Nekko.palette.inkSoft, modifier = Modifier.fillMaxWidth().padding(12.dp)) },
                    )
                }
            }
        }
        compose.waitForIdle()
        Thread.sleep(500)
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "unified-$name-$label-${Build.MODEL.replace(' ', '_')}.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun empty() = box("empty")
    @Test fun long() = box("long", text = "Rename the settings screen to Preferences, keep the old route working, and add a redirect test for it")
    @Test fun working() = box("working", running = true)
    @Test fun dictating() = box("dictating", mic = MicState.Recording(Engine.PHONE, 0, 0.6f, continuous = true))
}
