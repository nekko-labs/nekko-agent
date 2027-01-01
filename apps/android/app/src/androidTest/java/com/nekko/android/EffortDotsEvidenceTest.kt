package com.nekko.android

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import com.nekko.android.ui.chat.PickerEffort
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Effort
import com.nekko.protocol.ModelEffort
import org.junit.Rule
import org.junit.Test
import java.io.File

/** The effort slider at its lowest, a middle and its highest level: a dot marks every other level (#5615). */
class EffortDotsEvidenceTest {
    @get:Rule val compose = createComposeRule()

    private fun shot(name: String, dark: Boolean) {
        val levels = listOf(Effort.LOW, Effort.NORMAL, Effort.HIGH, Effort.MAX)
        compose.setContent {
            NekkoTheme(dark = dark) {
                Column(Modifier.fillMaxWidth().background(Nekko.palette.paper).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    listOf(Effort.LOW, Effort.HIGH, Effort.MAX).forEach { PickerEffort("alias", it, modelEffort = ModelEffort.of(levels)) { } }
                }
            }
        }
        compose.waitForIdle()
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "$name.png").outputStream().use { compose.onRoot().captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun light() = shot("android-effort-light", dark = false)
    @Test fun dark() = shot("android-effort-dark", dark = true)
}
