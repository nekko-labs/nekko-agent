package com.nekko.android

import com.nekko.android.ui.chat.liveAppend
import com.nekko.android.ui.chat.fadeStart
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LiveChatMotionTest {
    @Test fun arrivalRequiresAnObservedAppend() {
        assertEquals("", liveAppend(null, "loaded history", true))
        assertEquals("", liveAppend("same", "same", true))
        assertEquals("", liveAppend("draft", "revised", true))
        assertEquals("", liveAppend("longer", "long", true))
        assertEquals("first", liveAppend("", "first", true))
        assertEquals(" again", liveAppend("again", "again again", true))
    }

    @Test fun disabledMotionBypassesTheFadeEvenForAnAppend() {
        assertNull(liveAppend("Done", "Done now", false))
    }

    @Test fun onlyNewGlyphsInTheMarkdownRunFade() {
        assertEquals(4, fadeStart("Done", "Done now", "**Done** now", " now"))
        assertEquals(0, fadeStart(null, "new", "**new**", "\n\n**new**"))
        assertNull(fadeStart(null, "history", "history", "\n\nnew"))
        assertNull(fadeStart("**hi", "hi", "**hi**", "**"))
        assertNull(fadeStart("Done", "Done now", "Done now", null))
    }
}
