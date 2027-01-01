package com.nekko.android

import com.nekko.android.beyond.AutomationsState
import com.nekko.android.ui.screens.AutomationWelcome
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AutomationWelcomeTest {
    @Test fun `an empty computer gets the welcome, unless it has to be updated first`() {
        val empty = AutomationsState(loaded = true)
        assertTrue(AutomationWelcome.isAvailable(empty, older = false))
        assertFalse(AutomationWelcome.isAvailable(empty, older = true))
    }
}
