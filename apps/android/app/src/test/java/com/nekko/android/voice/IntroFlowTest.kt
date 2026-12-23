package com.nekko.android.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class IntroFlowTest {
    private var seen = false
    private val ran = mutableListOf<String>()
    private var shown = 0
    private val waits = mutableListOf<Boolean>()
    private val flow = IntroFlow({ seen }, { waits += it }, { shown++ }, { it() })

    @Test fun `a double tap on first use opens the sheet for talk and start talking talks`() {
        flow.tap { ran += "dictate" }
        assertEquals(0, shown)
        flow.talk { ran += "talk" }
        assertEquals(1, shown)
        assertEquals(listOf(true, false), waits)
        // The wait for a second tap is cancelled, so it can never open the sheet for dictation.
        flow.waited()
        assertEquals(1, shown)
        seen = true
        flow.started()
        assertEquals(listOf("talk"), ran)
    }

    @Test fun `one tap on first use opens the sheet for dictation once the double tap window passes`() {
        flow.tap { ran += "dictate" }
        flow.waited()
        assertEquals(1, shown)
        seen = true
        flow.started()
        assertEquals(listOf("dictate"), ran)
    }

    @Test fun `not now drops what was asked`() {
        flow.talk { ran += "talk" }
        flow.dismissed()
        seen = true
        flow.started()
        assertTrue(ran.isEmpty())
    }

    @Test fun `after first use a tap and a double tap run at once`() {
        seen = true
        flow.tap { ran += "dictate" }
        flow.talk { ran += "talk" }
        assertEquals(listOf("dictate", "talk"), ran)
        assertEquals(0, shown)
        assertFalse(waits.contains(true))
    }
}
