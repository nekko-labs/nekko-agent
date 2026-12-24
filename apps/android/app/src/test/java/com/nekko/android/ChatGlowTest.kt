package com.nekko.android

import com.nekko.android.ui.chat.Curtain
import com.nekko.android.ui.chat.GlowShares
import com.nekko.android.ui.chat.GlowSize
import com.nekko.android.ui.chat.curtainRuns
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The chat's glow (northern lights v2, B2): only the end whose turn it is moves, nothing moves at rest, and it stays faint. */
class ChatGlowTest {
    @Test fun onlyTheTurnsEndMoves() {
        assertEquals("the agent works: the top moves", true to false, curtainRuns(agentTurn = true, bottomAwake = true, motion = true, powerSave = false))
        assertEquals("a reply just landed: the bottom moves", false to true, curtainRuns(agentTurn = false, bottomAwake = true, motion = true, powerSave = false))
        assertEquals("an idle chat whose glow has settled: nothing moves", false to false, curtainRuns(agentTurn = false, bottomAwake = false, motion = true, powerSave = false))
    }

    @Test fun motionOffAndBatterySaverStopIt() {
        assertEquals(false to false, curtainRuns(agentTurn = true, bottomAwake = false, motion = false, powerSave = false))
        assertEquals(false to false, curtainRuns(agentTurn = false, bottomAwake = true, motion = true, powerSave = true))
    }

    // Taken from the design's own code; the iPhone's test holds the same values.
    @Test fun itMovesAsTheDesignDoes() {
        val out = DoubleArray(2)
        for (v in listOf(
            doubleArrayOf(1.0, 3.0, .1, .1, 1.0, .01901), doubleArrayOf(1.0, 15.0, .5, .3, .83151, .01993),
            doubleArrayOf(7.0, 29.0, .8, .2, .7759, .39441), doubleArrayOf(7.0, 44.5, .25, .5, .98612, .49384),
            doubleArrayOf(42.0, 70.0, .6, .0, 1.0, .22995), doubleArrayOf(42.0, 100.0, .9, .4, .34595, .09535),
        )) {
            val seed = v[0].toInt()
            Curtain.light(v[2], v[3], v[1], seed, Curtain.mix(v[1], seed), out)
            assertEquals("share at ${v[1]} s", v[4], out[0], .0001)
            assertEquals("second tone at ${v[1]} s", v[5], out[1], .0001)
        }
        assertEquals("drift ripple arc rays sweep drift sweep ripple arc rays", (0 until 10).joinToString(" ") { Curtain.scene(it, 1).name.lowercase() })
    }

    @Test fun everyFiveScenesHoldAllFiveAndNoneFollowsItself() {
        for (seed in 1..200) {
            val scenes = (0 until 25).map { Curtain.scene(it, seed) }
            for (run in scenes.chunked(5)) assertEquals("seed $seed", 5, run.toSet().size)
            assertTrue("seed $seed", scenes.zipWithNext().all { (a, b) -> a != b })
        }
        assertTrue("turns differ", (1..20).map { s -> (0 until 5).map { Curtain.scene(it, s) } }.toSet().size > 10)
    }

    @Test fun itNeverJumps() {
        val a = DoubleArray(2)
        val b = DoubleArray(2)
        for (seed in listOf(3, 9_999)) for (step in 0 until 3_000) {
            val t = step / 30.0
            Curtain.light(.4, .2, t, seed, Curtain.mix(t, seed), a)
            Curtain.light(.4, .2, t + 1 / 30.0, seed, Curtain.mix(t + 1 / 30.0, seed), b)
            assertEquals("seed $seed at $t s", a[0], b[0], .05)
        }
        assertEquals("it slows from its own speed", .033, Curtain.coasted(.0333), .001)
        assertEquals("to a stop", Curtain.coasted(Curtain.SLOWING), Curtain.coasted(60.0), .0)
    }

    @Test fun theFootReachesPastTheBox() {
        assertEquals("a one-line box keeps the old height", 380f, GlowSize.height(1000f, 130f, 40f, top = false), .01f)
        assertTrue("a tall draft or the keyboard pushes it up", GlowSize.height(1000f, 500f, 40f, top = false) > 540f)
        assertEquals("never past the screen", 1000f, GlowSize.height(1000f, 900f, 40f, top = false), .01f)
    }

    @Test fun theCurtainStaysWithinTheOldWash() {
        // The iPhone's wash it replaces held 0.16 (dark) and 0.14 (light) at the top, the share its contrast tests allow.
        assertTrue(GlowShares.strongest(dark = true) <= .16f)
        assertTrue(GlowShares.strongest(dark = false) <= .14f)
        assertTrue("and it shows", GlowShares.strongest(dark = false) > .1f)
    }
}
