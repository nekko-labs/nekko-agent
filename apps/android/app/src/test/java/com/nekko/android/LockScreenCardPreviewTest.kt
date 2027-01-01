package com.nekko.android

import com.nekko.android.ui.settings.LiveCardSample
import com.nekko.protocol.LiveHeadline
import com.nekko.protocol.LiveLevel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Settings preview of the Lock Screen card at each level (#2933). */
class LockScreenCardPreviewTest {
    private val now = 1_800_000_000.0

    @Test fun noneHasNoCardOnlyTheRunningCount() {
        assertNull(LiveCardSample.card(LiveLevel.NONE, now))
        // Billing, Login and the watched PR are not finished: the plain notification counts them.
        assertEquals(3, LiveCardSample.running(now))
    }

    @Test fun everyEnabledLevelLeadsWithTheChatThatNeedsYou() {
        for (level in listOf(LiveLevel.MINIMAL, LiveLevel.STANDARD, LiveLevel.DETAILED)) {
            val card = LiveCardSample.card(level, now)!!
            assertEquals(LiveHeadline.Kind.NEEDS_YOU, card.headline(now).kind)
            assertTrue(card.chats.none { "npm test" in it.step })
        }
    }

    @Test fun theSampleIsBuiltAsThePushWouldBeAtThatLevel() {
        val minimal = LiveCardSample.card(LiveLevel.MINIMAL, now)!!
        assertTrue(minimal.chats.all { it.title.isEmpty() && it.step.isEmpty() && it.reply.isEmpty() })
        assertTrue(LiveCardSample.card(LiveLevel.STANDARD, now)!!.chats.all { it.reply.isEmpty() })
        assertTrue(LiveCardSample.card(LiveLevel.DETAILED, now)!!.chats.any { it.reply.isNotEmpty() })
    }
}
