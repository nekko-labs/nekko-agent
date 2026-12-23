package com.nekko.android

import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import org.junit.Rule
import org.junit.Test

/** Two Claude accounts in the model picker: the pills are wide enough to tap, and the limits follow the account (#5572). */
class PickerAccountsTest {
    @get:Rule val compose = createAndroidComposeRule<AccountsEvidenceActivity>()

    @Test fun switchingAccountMovesThePickAndItsLimits() {
        compose.onNodeWithTag("modelPicker.accounts").assertIsDisplayed().assertWidthIsAtLeast(160.dp)
        compose.onNodeWithContentDescription("Personal · Max").assertIsDisplayed().assertIsSelected()
        compose.onNodeWithTag("modelPicker.limits").assert(hasAnyDescendant(hasText("62%")))

        compose.onNodeWithContentDescription("Acme Inc · Team").assertIsDisplayed().assertIsNotSelected().performClick()
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Acme Inc · Team").assertIsSelected()
        compose.onNodeWithTag("modelPicker.limits").assert(hasAnyDescendant(hasText("16%")))
    }
}
