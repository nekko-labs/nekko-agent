package com.nekko.android

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.nekko.android.ui.chat.PickerEffort
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Effort
import org.junit.Rule
import org.junit.Test

class PickerEffortTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun changingModelReplacesStopsAndPendingSaveDisablesChoices() {
        val model = mutableStateOf("claude-opus-4-7")
        val effort = mutableStateOf(Effort.LOW)
        val saving = mutableStateOf(false)
        compose.setContent {
            NekkoTheme(dark = false) {
                Column {
                    PickerEffort(model.value, Effort.effective(effort.value, model.value), enabled = !saving.value) {
                        effort.value = it
                    }
                }
            }
        }
        compose.onNodeWithTag("modelEffort.max").performClick().assertIsSelected()
        compose.runOnIdle { model.value = "qwen3"; saving.value = true }
        compose.onNodeWithTag("modelEffort.max").assertDoesNotExist()
        compose.onNodeWithTag("modelEffort.high").assertIsSelected().assertIsNotEnabled()
    }
}
