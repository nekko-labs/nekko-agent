package com.nekko.android

import com.nekko.android.ui.components.nextUpSwipeMatches
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NextUpGestureTest {
    @Test fun qualifiesOnlyADeliberateSwipeInTheRequestedDirection() {
        assertTrue(nextUpSwipeMatches(-48f, 4f, opening = true, minimum = 48f))
        assertTrue(nextUpSwipeMatches(72f, -12f, opening = false, minimum = 48f))
        assertFalse(nextUpSwipeMatches(-47f, 0f, opening = true, minimum = 48f))
        assertFalse(nextUpSwipeMatches(90f, 2f, opening = true, minimum = 48f))
        assertFalse(nextUpSwipeMatches(-90f, 2f, opening = false, minimum = 48f))
        assertFalse(nextUpSwipeMatches(-90f, 60f, opening = true, minimum = 48f))
        assertFalse(nextUpSwipeMatches(0f, -150f, opening = false, minimum = 48f))
    }
}
