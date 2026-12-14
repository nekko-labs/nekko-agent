package com.nekko.android

import com.nekko.android.ui.components.chatSwipeStage
import org.junit.Assert.assertEquals
import org.junit.Test

class ChatSwipeStageTest {
    @Test fun theFirstStageIsTheMenuAndTheSecondThePin() {
        assertEquals(listOf(0, 0, 1, 1, 2), listOf(0f, 47f, 48f, 135f, 136f).map { chatSwipeStage(it) })
    }

    @Test fun aFlickOpensTheMenuAndNeverPins() {
        assertEquals(1, chatSwipeStage(20f, velocity = 4000f))
        assertEquals(0, chatSwipeStage(5f, velocity = 4000f))
        assertEquals(0, chatSwipeStage(20f, velocity = 100f))
    }
}
