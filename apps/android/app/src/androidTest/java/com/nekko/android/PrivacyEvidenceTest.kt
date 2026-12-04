package com.nekko.android

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.ui.chat.Composer
import com.nekko.android.ui.chat.RunOptionRow
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.PrivacyMark
import com.nekko.protocol.RunOption
import java.io.File
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * #2600: Incognito on reads as a warning in Run settings, and Privacy Shield marks the
 * values it will replace in the draft (decision 0141). The screenshot goes to the
 * app's external files (`evidence/`).
 */
@RunWith(AndroidJUnit4::class)
class PrivacyEvidenceTest {
    @get:Rule val compose = createComposeRule()

    private val theme = InstrumentationRegistry.getArguments().getString("nekkoTheme") ?: "dark"

    @Test
    fun incognitoWarnsAndTheDraftShowsItsShieldMarks() {
        val marks = listOf(
            PrivacyMark("jane@acme.com", "[PII_EMAIL_1]", "email"),
            PrivacyMark("+1 555 0100", "[PII_PHONE_1]", "phone"),
        )
        compose.setContent {
            NekkoTheme(dark = theme == "dark") {
                Column(Modifier.width(380.dp).background(Nekko.palette.paper).padding(12.dp)) {
                    for (key in listOf("offline", "incognito")) {
                        RunOptionRow(RunOption.all.first { it.key == key }, JsonPrimitive(key == "incognito")) {}
                    }
                    Composer(
                        running = false,
                        blocked = null,
                        queued = emptyList(),
                        onSend = { _, _, _ -> },
                        onStop = {},
                        initialText = "Email jane@acme.com the invoice and call +1 555 0100 tomorrow",
                        privacyMarks = marks,
                    )
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("composer.privacyMarks").assertIsDisplayed()
        compose.onNodeWithTag("run.incognito").assertIsDisplayed()
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "$theme-privacy-incognito-and-marks.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
