package com.nekko.android

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.nekko.android.ui.chat.PickerEffort
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Effort
import com.nekko.protocol.ModelEffort
import org.junit.Rule
import org.junit.Test

class PickerEffortTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun changingPublishedChoicesReplacesStopsAndPendingSaveDisablesThem() {
        val effort = mutableStateOf(Effort.LOW)
        val saving = mutableStateOf(false)
        val metadata = mutableStateOf(ModelEffort.of(listOf(Effort.LOW, Effort.NORMAL, Effort.MAX)))
        compose.setContent {
            NekkoTheme(dark = false) {
                PickerEffort("alias", effort.value, enabled = !saving.value, modelEffort = metadata.value) {
                    effort.value = it
                }
            }
        }
        compose.onNodeWithTag("modelEffort.normal").assertDoesNotExist()
        compose.onNodeWithTag("modelEffort.max").performClick().assertIsSelected()
        compose.runOnIdle {
            metadata.value = ModelEffort.of(listOf(Effort.HIGH), default = Effort.HIGH)
            effort.value = Effort.HIGH
            saving.value = true
        }
        compose.onNodeWithTag("modelEffort.max").assertDoesNotExist()
        compose.onNodeWithTag("modelEffort.high").assertIsSelected().assertIsNotEnabled()
    }

    @Test fun missingPublishedCapabilityHidesChoices() {
        compose.setContent {
            NekkoTheme(dark = false) {
                PickerEffort("claude-opus-4-7", Effort.LOW, modelEffort = null) { }
            }
        }
        Effort.entries.forEach { effort ->
            compose.onNodeWithTag("modelEffort.${effort.wire}").assertDoesNotExist()
        }
    }
}
