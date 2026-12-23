package com.nekko.android

import com.nekko.android.ui.chat.ReadingLine
import org.junit.Assert.assertEquals
import org.junit.Test

/** The newest line rests a little past the middle, and a card opens under it without moving it (#5613). */
class ReadingLineTest {
    @Test fun theNewestLineRestsPastTheMiddle() {
        assertEquals("box at 700 of 800: the line is at 480", 220f, ReadingLine.tail(700f, 800f, least = 16f), .01f)
    }

    @Test fun aCardThatFitsLeavesTheTextWhereItIs() {
        val before = 700f - ReadingLine.tail(700f, 800f, least = 16f)
        val after = 520f - ReadingLine.tail(520f, 800f, least = 16f)
        assertEquals(before, after, .01f)
    }

    @Test fun aTallerCardOrTheKeyboardMovesItOnlyByTheDifference() {
        assertEquals("the text ends just over the box", 16f, ReadingLine.tail(300f, 800f, least = 16f), .01f)
        assertEquals("not measured yet", 16f, ReadingLine.tail(700f, 0f, least = 16f), .01f)
    }
}
