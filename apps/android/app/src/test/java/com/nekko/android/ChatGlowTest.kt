package com.nekko.android

import com.nekko.android.ui.chat.GlowShares
import com.nekko.android.ui.chat.GlowSize
import com.nekko.android.ui.chat.TideMotion
import com.nekko.android.ui.chat.tideRuns
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The chat's glow (design v3): only the end whose turn it is moves, nothing moves at rest, and it stays faint. */
class ChatGlowTest {
    @Test fun onlyTheTurnsEndMoves() {
        assertEquals("the agent works: the top breathes", true to false, tideRuns(agentTurn = true, bottomAwake = true, motion = true, powerSave = false))
        assertEquals("a reply just landed: the bottom breathes", false to true, tideRuns(agentTurn = false, bottomAwake = true, motion = true, powerSave = false))
        assertEquals("an idle chat whose glow has settled: nothing moves", false to false, tideRuns(agentTurn = false, bottomAwake = false, motion = true, powerSave = false))
    }

    @Test fun motionOffAndBatterySaverStopIt() {
        assertEquals(false to false, tideRuns(agentTurn = true, bottomAwake = false, motion = false, powerSave = false))
        assertEquals(false to false, tideRuns(agentTurn = false, bottomAwake = true, motion = true, powerSave = true))
    }

    @Test fun theTideStartsAndEndsWhereARestingGlowIs() {
        assertEquals(1f, TideMotion.high(0f), .001f)
        assertEquals("lowest after one breath out", 0f, TideMotion.high(4.8f), .001f)
        assertEquals(1f, TideMotion.high(9.6f), .001f)
        assertEquals("never brighter than at rest", 1f, TideMotion.strength(1f), .001f)
        assertTrue("and it never goes out", TideMotion.strength(0f) > .5f)
    }

    @Test fun theFootReachesPastTheBox() {
        assertEquals("a one-line box keeps the old height", 380f, GlowSize.height(1000f, 130f, 40f, top = false), .01f)
        assertTrue("a tall draft or the keyboard pushes it up", GlowSize.height(1000f, 500f, 40f, top = false) > 540f)
        assertEquals("never past the screen", 1000f, GlowSize.height(1000f, 900f, 40f, top = false), .01f)
    }

    @Test fun glowAndTideStayWithinTheOldWash() {
        // The iPhone's wash it replaces held 0.16 (dark) and 0.14 (light) at the top, the share its contrast tests allow.
        assertTrue(GlowShares.strongest(dark = true) <= .16f)
        assertTrue(GlowShares.strongest(dark = false) <= .14f)
        assertTrue("and it shows", GlowShares.strongest(dark = false) > .1f)
    }
}
