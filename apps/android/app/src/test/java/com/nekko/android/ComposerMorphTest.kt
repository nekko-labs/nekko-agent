package com.nekko.android

import com.nekko.android.ui.chat.Morph
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ComposerMorphTest {
    private fun settle(from: Morph.Frame): Int {
        var s = from; var n = 0
        while (!Morph.settled(s) && n < 480 * 3) { s = Morph.step(s); n++ }
        return n
    }

    @Test fun openingNeverOvershoots() {
        var s = Morph.rest(0).copy(to = 1)
        repeat(480 * 2) { s = Morph.step(s); assertTrue(s.p <= 1.0005f && s.n <= 1.0005f && s.g <= 1.0005f && s.w <= 1.0005f) }
    }

    @Test fun nekkoArrivesInOrderPawsHeadGreeting() {
        fun first(pick: (Morph.Frame) -> Float): Int {
            var s = Morph.rest(0).copy(to = 1); var i = 0
            while (pick(s) < .5f && i < 2000) { s = Morph.step(s); i++ }
            return i
        }
        assertTrue(first { it.w } < first { it.n })
        assertTrue(first { it.n } < first { it.g })
    }

    @Test fun closingIsFasterThanOpening() {
        val open = settle(Morph.rest(0).copy(to = 1))
        val close = settle(Morph.rest(1).copy(to = 0))
        assertTrue("close $close open $open", close < open)
    }

    @Test fun nekkoDucksBeforeTheBarIsBackDownWhenHeld() {
        val s = Morph.rest(1).copy(held = true, p = .8f)
        var f = s
        repeat(48) { f = Morph.step(f) }
        assertTrue(f.n < .5f && f.g < .5f)
    }

    @Test fun fingerMovesTheComposerOneToOne() {
        assertEquals(1f, Morph.dragProgress(1f, 0f), 0f)
        assertEquals(.5f, Morph.dragProgress(1f, Morph.TRAVEL_DP / 2), 1e-4f)
        assertEquals(0f, Morph.dragProgress(1f, Morph.TRAVEL_DP * 2), 0f)
        assertTrue(Morph.dragProgress(1f, -50f) in 1f..1.03f)
    }

    @Test fun minimizesPastAThirdOrOnAFlick() {
        assertTrue(Morph.minimizes(.5f, 0f))
        assertFalse(Morph.minimizes(.8f, 0f))
        assertTrue(Morph.minimizes(.9f, .5f))
        assertFalse(Morph.minimizes(.5f, -.5f))
    }
}
