package com.nekko.android.voice

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PendingTalkTest {
    @Test fun `is taken once by the chat it was asked for`() {
        PendingTalk.request("a", now = 0)
        assertFalse(PendingTalk.take("b", now = 1))
        assertTrue(PendingTalk.take("a", now = 1))
        assertFalse(PendingTalk.take("a", now = 2))
    }

    @Test fun `goes stale and is cleared by the background or a lock`() {
        PendingTalk.request("a", now = 0)
        assertFalse(PendingTalk.take("a", now = PendingTalk.WINDOW_MS + 1))
        PendingTalk.request("a", now = 0)
        PendingTalk.clear()
        assertFalse(PendingTalk.take("a", now = 1))
    }
}
