package com.nekko.android

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import com.nekko.android.ui.chat.PagePose
import com.nekko.android.ui.chat.PullUpRefreshState
import com.nekko.android.ui.chat.PullUpRefreshState.Feel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** #2117: pull up past the newest message to refresh a chat, with Nekko under the page (the iPhone's PagePullTests). */
class PullUpRefreshTest {
    private var atEnd = true
    private var refreshes = 0
    private var now = 100.0
    private val felt = mutableListOf<Pair<Feel, Double>>()
    private val state = PullUpRefreshState(density = 2f, atEnd = { atEnd }).apply {
        onRefresh = { refreshes++ }
        feel = { felt += it to now }
        gap = 40f
    }

    /** The finger moves [dp]; up is negative. */
    private fun drag(dp: Float, source: NestedScrollSource = NestedScrollSource.UserInput) =
        state.connection.onPostScroll(Offset.Zero, Offset(0f, dp * 2), source)

    private fun frames(count: Int = 1) = repeat(count) { now += 1 / 120.0; state.tick(now) }

    @Test fun `he shows only past the longer pull and the tap is on that frame`() {
        drag(-198f)
        frames(40)
        assertEquals(99f, state.pulled, 0.01f)
        assertFalse(state.away)
        assertTrue("only the tips of his ears", state.pose!!.rise < 0.35f)
        assertEquals(0, felt.size)
        drag(-2f)
        frames()
        assertEquals(listOf(Feel.POPPED to now), felt)
        assertTrue("the frame that taps is the first that shows him coming up", state.pose!!.spin > 0f)
        // A wobble round the line neither hides him nor taps again.
        assertEquals(16f, state.connection.onPreScroll(Offset(0f, 16f), NestedScrollSource.UserInput).y)
        assertEquals(96f, state.pulled, 0.01f)
        frames(20)
        drag(-20f)
        frames(20)
        assertEquals(1, felt.size)
        assertEquals(1f, state.pose!!.rise)
        state.release()
        assertEquals(1, refreshes)
        assertTrue(state.refreshing)
    }

    @Test fun `a pull let go before a frame still refreshes`() {
        drag(-200f)
        state.release()
        assertEquals(1, refreshes)
        assertTrue(state.refreshing)
    }

    @Test fun `a short pull with no frame does nothing`() {
        drag(-198f)
        state.release()
        assertEquals(0, refreshes)
    }

    @Test fun `a short pull does nothing and the page goes back`() {
        drag(-180f)
        frames(10)
        state.release()
        frames(60)
        assertEquals(0, refreshes)
        assertFalse(state.refreshing)
        assertFalse(state.running)
        assertEquals(0f, state.lift)
        assertNull(state.pose)
    }

    @Test fun `scrolling history or a fling's leftover never pulls`() {
        atEnd = false
        drag(-300f)
        assertEquals(0f, state.pulled)
        atEnd = true
        drag(-300f, NestedScrollSource.SideEffect)
        assertEquals(0f, state.pulled)
        // Dragging down (toward older messages) is not a pull either.
        drag(300f)
        assertEquals(0f, state.pulled)
        assertFalse(state.running)
    }

    @Test fun `the landing tap is on the frame the page shuts`() {
        pull()
        frames(60)
        assertEquals("held where he waits", PagePose.HOLD, state.lift, 0.01f)
        state.done(true)
        var shut = 0.0
        repeat(400) {
            if (state.running) {
                frames()
                if (shut == 0.0 && state.pose?.hem == 0f) shut = now
            }
        }
        assertEquals(listOf(Feel.POPPED, Feel.LANDED), felt.map { it.first })
        assertEquals(shut, felt[1].second, 0.0)
        assertEquals(1, state.smiles)
        assertFalse(state.away)
        assertEquals(0f, state.lift)
    }

    @Test fun `a failed read has no fright, no paws, no smile and no landing tap`() {
        pull()
        state.done(false)
        repeat(400) {
            if (state.running) frames()
            assertNotEquals(PagePose.Face.ALERT, state.pose?.face)
            assertEquals(0f, state.pose?.reach ?: 0f)
        }
        assertFalse(state.running)
        assertEquals(0, state.smiles)
        assertEquals(listOf(Feel.POPPED), felt.map { it.first })
    }

    @Test fun `a finger ends the act but not the read`() {
        pull()
        frames(60)
        state.connection.onPreScroll(Offset(0f, 10f), NestedScrollSource.UserInput)
        frames(60)
        assertFalse(state.running)
        assertTrue(state.refreshing)
        state.refresh()
        drag(-300f)
        assertEquals("No pull while refreshing", 0f, state.pulled)
        assertEquals(1, refreshes)
        state.done(true)
        assertFalse(felt.any { it.first == Feel.LANDED })
        state.refresh()
        assertEquals(2, refreshes)
    }

    @Test fun `away from the end the mascot's Refresh only reads`() {
        atEnd = false
        state.refresh()
        assertEquals(1, refreshes)
        assertFalse(state.running)
    }

    @Test fun `reduced motion only fades him`() {
        for (i in 0..28) {
            val pose = PagePose.finished(i * 0.02f, 1f, 6f, still = true)
            assertEquals(1f, pose.rise)
            assertEquals(0f, pose.hop)
            assertEquals(0f, pose.reach)
        }
        assertEquals(0f, PagePose.finished(0.56f, 1f, 6f, still = true).fade, 0.001f)
    }

    private fun pull() {
        drag(-240f)
        frames(30)
        state.release()
        assertTrue(state.refreshing)
    }
}
