package com.nekko.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.PhotoTray
import com.nekko.android.ui.chat.AttachUi
import com.nekko.android.ui.chat.Composer
import com.nekko.android.ui.chat.PhotoNoteLine
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.ModelInfo
import com.nekko.protocol.PhotoNote
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Draft photos sit inside the message box, with the text, as on the iPhone
 * (#2043). The screenshot goes to the app's external files (`evidence/`).
 */
@RunWith(AndroidJUnit4::class)
class ComposerPhotosTest {
    @get:Rule val compose = createComposeRule()

    private val theme = InstrumentationRegistry.getArguments().getString("nekkoTheme") ?: "dark"

    @Test
    fun photoThumbnailsSitInsideTheMessageBox() {
        val tray = PhotoTray<ImageBitmap>()
        tray.seed(listOf(0xFF854F6C.toInt(), 0xFF3A7CA5.toInt()).mapIndexed { i, c -> "data:image/jpeg;base64,$i" to solid(c) })
        compose.setContent {
            NekkoTheme(dark = theme == "dark") {
                Composer(
                    running = false,
                    blocked = null,
                    queued = emptyList(),
                    onSend = { _, _, _ -> },
                    onStop = {},
                    initialText = "What is in these?",
                    attach = AttachUi(
                        state = tray.state.collectAsState().value,
                        onPickFiles = {},
                        onTakePhoto = null,
                        onRemove = {},
                        take = { emptyList() },
                        restore = {},
                        clearError = {},
                    ),
                    modifier = Modifier.width(360.dp),
                )
            }
        }
        shoot("composer-photos")

        val card = compose.onNodeWithTag("composer.card").getBoundsInRoot()
        for (n in 1..2) {
            val photo = compose.onNodeWithContentDescription("Photo $n").getBoundsInRoot()
            assertTrue("photo $n $photo inside the box $card",
                photo.left >= card.left && photo.right <= card.right && photo.top >= card.top && photo.bottom <= card.bottom)
        }
    }

    /** #6060: the note is under the photos, inside the box, and its button switches to the model that sees. */
    @Test
    fun aModelThatCannotSeeSaysSoUnderThePhotos() {
        val tray = PhotoTray<ImageBitmap>()
        tray.seed(listOf(0xFF854F6C.toInt(), 0xFF3A7CA5.toInt()).mapIndexed { i, c -> "data:image/jpeg;base64,$i" to solid(c) })
        val blind = ModelInfo(id = "qwen", providerId = "local", name = "Qwen3 8B", loaded = false, sizeBytes = 1, details = mapOf("inputModalities" to "text"))
        val sees = ModelInfo(id = "gemma", providerId = "local", name = "Gemma 4 E4B", loaded = true, details = mapOf("inputModalities" to "text,image"))
        val lacksFile = ModelInfo(id = "qwen27", providerId = "local", name = "Qwen3.8 27B", loaded = false, sizeBytes = 1, details = mapOf("inputModalities" to "text", "visionFile" to "missing"))
        var note by mutableStateOf<PhotoNote?>(null)
        var name by mutableStateOf("")
        var used: String? = null
        var chose = false
        compose.setContent {
            NekkoTheme(dark = theme == "dark") {
                Composer(
                    running = false, blocked = null, queued = emptyList(), onSend = { _, _, _ -> }, onStop = {},
                    initialText = "What is in these?",
                    attach = AttachUi(
                        state = tray.state.collectAsState().value, onPickFiles = {}, onTakePhoto = null, onRemove = {},
                        take = { emptyList() }, restore = {}, clearError = {},
                        note = note?.let { n -> { PhotoNoteLine(n, name, onUse = { used = it.id }, onChoose = { chose = true }) } },
                    ),
                    modifier = Modifier.width(360.dp),
                )
            }
        }
        shoot("photo-note-none")
        note = PhotoNote.of(listOf(blind, sees), "qwen", false); name = blind.name
        shoot("photo-note-blind")
        val card = compose.onNodeWithTag("composer.card").getBoundsInRoot()
        val line = compose.onNodeWithTag("composer.photoNote").assertTextEquals("Qwen3 8B can’t see photos.").getBoundsInRoot()
        assertTrue("$line inside $card", line.left >= card.left && line.right <= card.right && line.bottom <= card.bottom)
        compose.onNodeWithTag("composer.photoNote.switch").assertTextEquals("Use Gemma 4 E4B").performClick()
        assertEquals("gemma", used)

        note = PhotoNote.of(listOf(lacksFile), "qwen27", false); name = lacksFile.name
        shoot("photo-note-needs-file")
        compose.onNodeWithTag("composer.photoNote.switch").assertTextEquals("Choose another model").performClick()
        assertTrue(chose)

        note = PhotoNote.of(listOf(lacksFile), "qwen27", true)
        shoot("photo-note-downloads")
        compose.onNodeWithTag("composer.photoNote.switch").assertDoesNotExist()
    }

    private fun shoot(name: String) {
        compose.waitForIdle()
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "$theme-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun solid(color: Int): ImageBitmap =
        Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }.asImageBitmap()
}
