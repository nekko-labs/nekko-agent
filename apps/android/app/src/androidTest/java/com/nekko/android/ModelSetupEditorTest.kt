package com.nekko.android

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import com.nekko.android.ui.chat.ModelSetupEditor
import com.nekko.android.ui.theme.NekkoTheme
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class ModelSetupEditorTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun enginePreviewRequiresResolvingPendingSlotsAndRemovedDraft() {
        val calls = mutableListOf<Map<String, String>?>()
        compose.setContent {
            NekkoTheme(dark = false) {
                ModelSetupEditor("computer", "model", { _, _, changes ->
                    calls.add(changes)
                    val engine = changes?.get("previewEngine") ?: changes?.get("engine") ?: "llama"
                    val extra = when (engine) {
                        "llama" -> "," + """{"key":"parallelSlots","value":"2","min":1,"max":8}"""
                        "flyx" -> "," + """{"key":"draftModelId","value":"","choices":{"none":"None"},"requiresResolution":true}"""
                        else -> ""
                    }
                    Json.parseToJsonElement("""{"supportsEnginePreview":true,"fields":[
                        {"key":"engine","value":"$engine","choices":{"llama":"llama.cpp","flyx":"flyx"}}
                        $extra] }""")
                }) {}
            }
        }
        val slots = compose.onNodeWithTag("setup.parallelSlots")
        slots.performSemanticsAction(SemanticsActions.SetProgress) { it(3f) }
        compose.onNodeWithTag("setup.engine").performClick()
        compose.onNodeWithText("flyx").performClick()
        slots.assertDoesNotExist()
        val save = compose.onNodeWithTag("setup.save")
        save.assertIsNotEnabled()
        compose.onNodeWithText("Discard incompatible edits").performClick()
        save.assertIsNotEnabled()
        compose.onNodeWithTag("setup.draftModelId").performClick()
        compose.onNodeWithText("None").performClick()
        save.assertIsEnabled().performClick()
        compose.runOnIdle {
            assertEquals(listOf(null, mapOf("previewEngine" to "flyx"), mapOf("engine" to "flyx", "draftModelId" to "none")), calls)
        }
    }
}
