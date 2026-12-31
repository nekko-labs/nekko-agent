package com.nekko.android

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.nekko.android.ui.components.ProfileMark
import com.nekko.android.ui.settings.QuietLinkRow
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.ProfileLook
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The profile's mark on the Settings row, and every cat, on the dark theme. The shot goes to `evidence/`. */
@RunWith(AndroidJUnit4::class)
class ProfileMarkDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun everyCatIsDrawnInTheProfilesColour() {
        val blue = 0x4B98E0
        val cats = listOf("mochi", "yuzu", "sumi", "miso", "hana", "pixel", "taro", "goma", "biscuit", "yuki", "tora", "luna")
        fun look(id: String) = ProfileLook("Work", blue, ProfileLook.Icon.Cat(id))
        compose.setContent {
            NekkoTheme(dark = true) {
                Column(Modifier.width(380.dp).background(Nekko.palette.paper).padding(16.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                    QuietLinkRow("Nekko Cloud", Icons.Outlined.Cloud, "alex@example.com", mark = { ProfileMark(look("pixel")) }) {}
                    cats.chunked(4).forEach { row ->
                        Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) { row.forEach { ProfileMark(look(it), size = 64.dp) } }
                    }
                }
            }
        }
        compose.waitForIdle()
        val shot = compose.onRoot().captureToImage().asAndroidBitmap()
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "profile-mark.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        val pixels = IntArray(shot.width * shot.height).also { shot.getPixels(it, 0, shot.width, 0, 0, shot.width, shot.height) }
        assertTrue("the cats wear the profile's colour", pixels.count { it and 0xFFFFFF == blue } > 1000)
    }
}
