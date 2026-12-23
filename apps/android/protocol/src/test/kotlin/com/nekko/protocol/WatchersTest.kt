package com.nekko.protocol

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchersTest {
    private fun watch(id: String, kind: AgentWatch.Kind = AgentWatch.Kind.PR, at: Long = 100, status: AgentWatch.Status = AgentWatch.Status.ACTIVE) =
        AgentWatch(id, kind, null, status, at)

    @Test fun aBackgroundWatcherIsReadWithItsNameAndStartButNoDeadline() {
        val list = AgentWatch.list(WireJson.parseToJsonElement(
            """[{"id":"toolu_1","kind":"background","name":"Wait for the deploy","status":"active","startedAt":1000,"deadlineAt":0},
                {"id":"w1","kind":"pr","status":"active","deadlineAt":9,"auto":true,"checks":"pending"},{"id":"x","kind":"newer","status":"active","deadlineAt":9}]""",
        ))
        assertEquals("a kind this phone does not know is left out", listOf("toolu_1", "w1"), list.map { it.id })
        assertEquals("Wait for the deploy", list[0].name)
        assertFalse(list[0].isTimedWakeUp)
        assertTrue(list[1].auto)
        assertEquals(AgentWatch.Checks.PENDING, list[1].checks)
        val call = AgentRows.WatchCall(AgentRows.WatchCall.Action.CREATE, AgentWatch.Kind.BACKGROUND, null, null, "", "toolu_1")
        assertEquals("never overdue", "running 12 min", AgentRows.watchClock(call, list[0], 1000 + 12 * 60_000)?.text)
    }

    @Test fun theNextWakeIsTheSoonestTimedOne() {
        val bg = watch("d", AgentWatch.Kind.BACKGROUND, 0)
        assertEquals(200L, Watchers.nextWake(listOf(watch("a", at = 300), watch("b", AgentWatch.Kind.TIMER, 200), watch("c", AgentWatch.Kind.CLIP, 5), bg)))
        assertNull(Watchers.nextWake(listOf(bg)))
    }

    @Test fun theListOffersToCancelOnlyOnAStoppedChatOfItsOwnComputer() {
        fun chat(fields: String) = SessionSummary.from(WireJson.parseToJsonElement("""{"id":"s"$fields}"""))!!
        val own = chat(""","activeWatchCount":2""")
        assertTrue(Watchers.canCancel(own, null) && Watchers.canMarkDone(own, null))
        for (c in listOf(chat(""","activeWatchCount":1,"backgroundWatchCount":1"""), chat(""","backgroundWatchCount":1"""))) {
            assertTrue(Watchers.canCancel(c, null))
            assertFalse("something else can still wake it", Watchers.canMarkDone(c, null))
        }
        assertFalse(Watchers.canCancel(own, Activity.RUNNING))
        assertFalse(Watchers.canCancel(own, Activity.NEEDS_YOU))
        assertFalse(Watchers.canCancel(chat(""","activeWatchCount":1,"home":{"deviceId":"d"}"""), null))
        assertFalse(Watchers.canCancel(chat(""), null))
    }

    @Test fun cancellingWaitsUntilTheWatcherIsGone() = runBlocking {
        var reads = 0
        val asked = mutableListOf<String>()
        Watchers.cancel(listOf("a"), { if (++reads < 3) listOf(watch("a"), watch("b")) else listOf(watch("b")) }, { asked += it }, everyMs = 0)
        assertEquals("only the one chosen", listOf("a"), asked)
        assertEquals(3, reads)
    }

    @Test fun cancellingAllLeavesEndedWatchesAlone() = runBlocking {
        val left = mutableListOf(watch("a"), watch("b", AgentWatch.Kind.TIMER), watch("old", status = AgentWatch.Status.DONE))
        val asked = mutableListOf<String>()
        Watchers.cancel(null, { left.toList() }, { id -> asked += id; left.removeAll { it.id == id } }, everyMs = 0)
        assertEquals(listOf("a", "b"), asked)
    }

    @Test fun aFailureIsToldOnlyWhileItStillWatches() {
        assertThrows(IllegalStateException::class.java) { runBlocking { Watchers.cancel(listOf("a"), { listOf(watch("a")) }, { error("offline") }, everyMs = 0) } }
        // It ended by itself while the request was on its way.
        runBlocking { Watchers.cancel(listOf("a"), { emptyList() }, { error("offline") }, everyMs = 0) }
        assertThrows(Watchers.StillWatching::class.java) { runBlocking { Watchers.cancel(listOf("a"), { listOf(watch("a")) }, {}, tries = 3, everyMs = 0) } }
    }
}
