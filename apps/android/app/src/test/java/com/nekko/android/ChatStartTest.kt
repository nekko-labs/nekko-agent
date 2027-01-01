package com.nekko.android

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import com.nekko.android.ui.chat.ChatStart
import com.nekko.android.ui.chat.ChatStarts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** A chat's first message moves from the message box to the top (#5186). */
class ChatStartTest {
    private val box = Rect(16f, 600f, 384f, 760f)

    @Test fun theBubbleStartsWhereItWasTyped() {
        assertEquals(Offset(-184f, 500f), ChatStarts.flight(box, Rect(200f, 100f, 384f, 150f), motion = true))
    }

    @Test fun itFadesInPlaceWithoutMotionOrRoom() {
        val slot = Rect(200f, 100f, 384f, 150f)
        assertNull("Remove animations", ChatStarts.flight(box, slot, motion = false))
        assertNull("never measured", ChatStarts.flight(Rect.Zero, slot, motion = true))
        assertNull("a message as tall as the space", ChatStarts.flight(box, slot.copy(bottom = 640f), motion = true))
    }

    @Test fun onlyItsOwnChatShowsIt() {
        ChatStarts.begin(ChatStart("a", "Hi", emptyList(), box))
        assertNull(ChatStarts.of("b"))
        ChatStarts.end("b")
        assertNotNull(ChatStarts.of("a"))
        ChatStarts.end("a")
        assertNull(ChatStarts.of("a"))
    }
}
