package com.nekko.android.voice

import org.junit.Assert.assertEquals
import org.junit.Test

class SpokenCaptionTest {
    @Test fun `one sentence at a time, split where the voice is`() {
        val reply = "Two are ready. Start with Android."
        assertEquals("Two are" to " ready. ", SpokenCaption.at(7, reply))
        assertEquals("" to "Start with Android.", SpokenCaption.at(15, reply))
        assertEquals("Start with Android." to "", SpokenCaption.at(reply.length, reply))
        assertEquals("" to "", SpokenCaption.at(3, ""))
    }

    @Test fun `a long sentence breaks between words, and text without spaces anywhere`() {
        val long = "word ".repeat(40).trim()
        assertEquals(75, SpokenCaption.at(0, long).second.length)
        assertEquals(76, SpokenCaption.at(0, "あ".repeat(200)).second.length)
        assertEquals("" to "はい。", SpokenCaption.at(0, "はい。そうです。"))
    }
}
