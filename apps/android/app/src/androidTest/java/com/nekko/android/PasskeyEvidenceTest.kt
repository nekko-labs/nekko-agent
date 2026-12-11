package com.nekko.android

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.ui.screens.CloudSignIn
import com.nekko.android.ui.screens.PasskeyListView
import com.nekko.android.ui.screens.PasskeyOfferView
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Passkey
import com.nekko.protocol.PasskeyState
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * #4649: the passkey screens (the offer, the sign-in with its passkey button, the account's list and the Remove
 * confirmation) in Light Nekko and Dusk (`-e nekkoTheme light|dark`). Drawn with fixed state, no network. The
 * shots go to the app's external files (`evidence/`).
 */
@RunWith(AndroidJUnit4::class)
class PasskeyEvidenceTest {
    @get:Rule val compose = createComposeRule()

    private val theme = InstrumentationRegistry.getArguments().getString("nekkoTheme") ?: "dark"
    private val two = PasskeyState(
        listOf(
            Passkey("p1", "Passkey on Android phone", "2026-12-02T09:00:00.000Z", "2026-12-09T20:00:00.000Z", true),
            Passkey("p2", "Work phone", "2026-12-05T09:00:00.000Z", null, false),
        ),
        max = 10, offer = false, reminder = false,
    )

    private fun frame(name: String, content: @Composable () -> Unit) {
        compose.setContent {
            NekkoTheme(dark = theme == "dark") { Column(Modifier.width(380.dp).background(Nekko.palette.paper).fillMaxSize()) { content() } }
        }
        compose.waitForIdle()
        Thread.sleep(500)
        compose.waitForIdle()
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "passkeys-$theme-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun offer() = frame("offer") { PasskeyOfferView(saved = false, working = false, neutral = null, failure = null, onCreate = {}, onNotNow = {}) }

    @Test fun signIn() = frame("sign-in") { CloudSignIn(ApplicationProvider.getApplicationContext<NekkoApp>()) }

    @Test fun list() = frame("list") {
        PasskeyListView(two, false, true, false, null, null, removing = null, reminderVisible = true, {}, {}, {}, {}, {})
    }

    @Test fun reminder() = frame("reminder") {
        PasskeyListView(PasskeyState(emptyList(), 10, offer = false, reminder = true), false, true, false, null, null, removing = null, reminderVisible = true, {}, {}, {}, {}, {})
    }

    @Test fun removeConfirmation() = frame("remove") {
        PasskeyListView(two, false, true, false, null, null, removing = "p2", reminderVisible = true, {}, {}, {}, {}, {})
    }
}
