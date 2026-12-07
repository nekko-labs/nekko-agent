package com.nekko.android

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.nekko.android.ui.components.RowsSkeleton
import com.nekko.android.ui.components.TranscriptSkeleton
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The chat and chat-list loading skeletons: each announces itself once, and frames through one cycle are saved as evidence. */
@RunWith(AndroidJUnit4::class)
class LoadingSkeletonTest {
    @get:Rule val compose = createComposeRule()

    @Test fun skeletonsTypeInAndAnnounceThemselves() {
        val context = ApplicationProvider.getApplicationContext<NekkoApp>()
        // Tests pause infinite animations, so the frames are set by hand: one every 200ms through a 3.2s cycle.
        val clock = mutableStateOf<Double?>(0.0)
        compose.setContent {
            NekkoTheme(dark = true) {
                Column(Modifier.fillMaxSize().background(Nekko.palette.paper).padding(16.dp)) {
                    RowsSkeleton(rows = 4, clockOverride = clock)
                    Spacer(Modifier.height(32.dp))
                    TranscriptSkeleton(clockOverride = clock)
                }
            }
        }
        compose.onNodeWithContentDescription(context.getString(R.string.chats_chat_loading)).assertExists()
        compose.onNodeWithContentDescription(context.getString(R.string.chats_loading)).assertExists()
        val dir = File(context.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        repeat(17) { i ->
            clock.value = 0.4 + i * 0.2
            compose.mainClock.advanceTimeBy(300)
            compose.waitForIdle()
            val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
            File(dir, "skeleton-%02d.png".format(i)).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}
