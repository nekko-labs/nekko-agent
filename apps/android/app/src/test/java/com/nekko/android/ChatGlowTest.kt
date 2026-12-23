package com.nekko.android

import com.nekko.android.ui.chat.GlowShares
import com.nekko.android.ui.chat.GlowSize
import com.nekko.android.ui.chat.smokeRuns
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The chat's glow (design v3): only the end whose turn it is moves, nothing moves at rest, and it stays faint. */
class ChatGlowTest {
    @Test fun onlyTheTurnsEndMoves() {
        assertEquals("the agent works: the top drifts", true to false, smokeRuns(agentTurn = true, bottomAwake = true, motion = true, powerSave = false))
        assertEquals("a reply just landed: the bottom drifts", false to true, smokeRuns(agentTurn = false, bottomAwake = true, motion = true, powerSave = false))
        assertEquals("an idle chat whose glow has settled: nothing moves", false to false, smokeRuns(agentTurn = false, bottomAwake = false, motion = true, powerSave = false))
    }

    @Test fun motionOffAndBatterySaverStopIt() {
        assertEquals(false to false, smokeRuns(agentTurn = true, bottomAwake = false, motion = false, powerSave = false))
        assertEquals(false to false, smokeRuns(agentTurn = false, bottomAwake = true, motion = true, powerSave = true))
    }

    @Test fun theFootReachesPastTheBox() {
        assertEquals("a one-line box keeps the old height", 380f, GlowSize.height(1000f, 130f, 40f, top = false), .01f)
        assertTrue("a tall draft or the keyboard pushes it up", GlowSize.height(1000f, 500f, 40f, top = false) > 540f)
        assertEquals("never past the screen", 1000f, GlowSize.height(1000f, 900f, 40f, top = false), .01f)
    }

    @Test fun glowAndSmokeStayWithinTheOldWash() {
        // The iPhone's wash it replaces held 0.16 (dark) and 0.14 (light) at the top, the share its contrast tests allow.
        assertTrue(GlowShares.strongest(dark = true) <= .16f)
        assertTrue(GlowShares.strongest(dark = false) <= .14f)
        assertTrue("and it shows", GlowShares.strongest(dark = false) > .1f)
    }
}
