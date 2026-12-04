package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatEnvironment
import com.nekko.android.ui.chat.FolderPickerSheet
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.WorkspaceFolder
import kotlinx.serialization.json.Json
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * #2415: an agent's "Choose the folder…" on Android, the real [FolderPickerSheet] over a synthetic
 * computer (no relay): its saved folders, one already in the chat and a managed checkout left out,
 * then *Another folder…* with a typed path. Saves `evidence/folder-picker-<name>.png`.
 */
class FolderPickerEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val saved = """[
        {"id":"w1","name":"billing-app","path":"/Users/alex/code/billing-app"},
        {"id":"w2","name":"docs","path":"/Users/alex/code/docs"},
        {"id":"w3","name":"design-system","path":"/Users/alex/code/design-system"},
        {"id":"w4","name":"api-gateway","path":"/Users/alex/work/api-gateway"},
        {"id":"w5","name":"calm-teal","path":"/Users/alex/code/billing-app/.git/nekko-worktrees/calm-teal"},
        {"id":"w6","name":"infra","path":"/Users/alex/work/infra"}
    ]"""

    private fun env() = ChatEnvironment(
        "s1",
        read = { channel, _ ->
            Json.parseToJsonElement(
                when (channel) {
                    Channels.WORKSPACE_LIST -> saved
                    Channels.SESSION_GET -> """{"id":"s1","workspaceId":"w1","supportingWorkspaceIds":["w2"],"messages":[]}"""
                    else -> "null"
                },
            )
        },
        change = { _, _ -> Json.parseToJsonElement("null") },
        folders = { emptyList<WorkspaceFolder>() },
        onFolders = {},
    )

    private fun show(dark: Boolean) {
        compose.setContent {
            NekkoTheme(dark = dark) {
                Box(Modifier.fillMaxSize().background(Nekko.palette.paper)) {
                    FolderPickerSheet(env(), onDismiss = {}, onAdded = {})
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTagExists("chat.folders.list") }
    }

    private fun androidx.compose.ui.test.junit4.AndroidComposeTestRule<*, *>.onAllNodesWithTagExists(tag: String) =
        onAllNodes(androidx.compose.ui.test.hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty()

    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(800) // the sheet's slide-in
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        val dir = File(compose.activity.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "folder-picker-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun savedFoldersLight() { show(dark = false); shot("light") }

    @Test fun savedFoldersDark() { show(dark = true); shot("dark") }

    @Test fun typedPath() {
        show(dark = false)
        compose.onNodeWithTag("chat.folders.other").performClick()
        compose.onNodeWithTag("chat.folders.path").performTextInput("/Users/alex/side-project")
        shot("typed-path")
    }
}
