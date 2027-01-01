package com.nekko.android

import com.nekko.android.beyond.AllocationNotice
import com.nekko.android.beyond.FleetAllocationController
import com.nekko.android.beyond.MapComputer
import com.nekko.android.beyond.MapHost
import com.nekko.protocol.AgentEvent
import com.nekko.protocol.Channels
import com.nekko.protocol.FleetAllocation.Change
import com.nekko.protocol.FleetAllocation.Hours
import com.nekko.protocol.FleetAllocation.Preference
import com.nekko.protocol.FleetAllocation.When
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayException
import com.nekko.protocol.StepUpProof
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Fleet's Allocation on a phone (#6197), over a made-up computer. */
@OptIn(ExperimentalCoroutinesApi::class)
class FleetAllocationControllerTest {
    private fun json(s: String): JsonElement = Json.parseToJsonElement(s)

    private inner class Host : MapHost {
        override var linkEpoch = 0L
        var online = true
        var refuse: String? = null
        var dropped = false
        override val activeId = "here"
        override fun online() = online
        override val caller = FakeCaller { c ->
            if (dropped) throw RelayException("The connection dropped.")
            refuse?.takeIf { c.channel == Channels.FLEET_SET_ALLOCATION || it == "channel-denied" }?.let { throw RelayException("no", PhoneRefusal(it, c.channel)) }
            if (c.channel == Channels.FLEET_SET_ALLOCATION) json("""{"saved":true}""")
            else json("""{"profile":"p_home","preference":"Balanced","sizes":[],"computers":[{"id":"box","name":"GPU tower","live":"hours","tier":"Heavy","when":"hours","hours":{"days":[1],"from":"22:30","to":"06:00"}}]}""")
        }
        fun sent() = caller.calls.filter { it.channel == Channels.FLEET_SET_ALLOCATION }.map { it.args.single() }
        override fun computers() = emptyList<MapComputer>()
        override fun peerCaller(id: String) = null
        override suspend fun change(channel: String, args: List<JsonElement>, stepUp: StepUpProof?): JsonElement = error("no proof is needed")
        override suspend fun createChat(title: String) = error("no chat")
        override suspend fun send(chatId: String, text: String) = Unit
        override suspend fun abort(chatId: String) = Unit
        override suspend fun session(chatId: String) = null
        override suspend fun setOptions(chatId: String, options: JsonObject) = Unit
        override val events = MutableSharedFlow<AgentEvent>()
    }

    private suspend fun TestScope.opened(h: Host) = FleetAllocationController(h, { "Studio Mac" }, backgroundScope).also { it.load() }

    @Test fun `a change is sent once and what the computer says is what stays`() = runTest(UnconfinedTestDispatcher()) {
        val h = Host()
        val c = opened(h)
        c.change(Change.Takes("box", When.OFF))
        assertEquals(listOf(json("""{"profile":"p_home","hosts":{"box":{"when":"off"}}}""")), h.sent())
        assertEquals(When.HOURS, c.state.value.allocation!!.computers[0].takes)
        assertNull(c.state.value.notice)
    }

    @Test fun pendingWritesExpireAcrossReconnect() = runTest(UnconfinedTestDispatcher()) {
        val h = Host()
        val c = opened(h)
        val answer = h.caller.handler
        h.caller.handler = { call -> kotlinx.coroutines.delay(100); answer(call) }
        c.change(Change.Takes("box", When.ALWAYS))
        c.change(Change.Takes("box", When.OFF))
        h.linkEpoch++
        advanceTimeBy(200)
        assertEquals(1, h.sent().size)
        assertEquals(AllocationNotice.Offline, c.state.value.notice)
    }

    @Test fun reopeningBeforeHoursSettleKeepsTheLastChoice() = runTest(UnconfinedTestDispatcher()) {
        val h = Host()
        val session = com.nekko.android.beyond.AllocationSession()
        val original = opened(h)
        session.forLink("mac", 1) { original }.change(Change.InHours("box", Hours(setOf(1), 60, 0)))
        advanceTimeBy(100)
        val reopened = session.forLink("mac", 1) { error("lost the pending edit") }
        reopened.change(Change.Takes("box", When.OFF))
        advanceTimeBy(1_000)
        assertEquals(listOf(json("""{"profile":"p_home","hosts":{"box":{"when":"off"}}}""")), h.sent())
        reopened.change(Change.InHours("box", Hours(setOf(1), 60, 0)))
        val next = opened(h)
        assertTrue(session.forLink("mac", 2) { next } === next)
        assertEquals(AllocationNotice.Offline, next.state.value.notice)
    }

    @Test fun rapidChangesWaitForThePreviousWrite() = runTest(UnconfinedTestDispatcher()) {
        val h = Host()
        val c = opened(h)
        val answer = h.caller.handler
        h.caller.handler = { call -> kotlinx.coroutines.delay(100); answer(call) }
        c.change(Change.Takes("box", When.ALWAYS))
        c.change(Change.Takes("box", When.OFF))
        assertEquals(1, h.sent().size)
        advanceTimeBy(101)
        assertEquals(2, h.sent().size)
        assertEquals(json("""{"profile":"p_home","hosts":{"box":{"when":"off"}}}"""), h.sent().last())
    }

    @Test fun `choosing days is one change`() = runTest(UnconfinedTestDispatcher()) {
        val h = Host()
        val c = opened(h)
        for (d in 1..3) c.change(Change.InHours("box", Hours((1..d).toSet(), 60, 0)))
        assertEquals("it shows at once", setOf(1, 2, 3), c.state.value.allocation!!.computers[0].hours!!.days)
        assertTrue(h.sent().isEmpty())
        advanceTimeBy(1_000)
        assertEquals(listOf(json("""{"profile":"p_home","hosts":{"box":{"when":"hours","hours":{"days":[1,2,3],"from":"01:00","to":"00:00"}}}}""")), h.sent())
    }

    @Test fun `hours still being chosen do not come back over a later choice`() = runTest(UnconfinedTestDispatcher()) {
        val h = Host()
        val c = opened(h)
        c.change(Change.InHours("box", Hours(setOf(1), 60, 0)))
        c.change(Change.Takes("box", When.ALWAYS))
        advanceTimeBy(1_000)
        assertEquals(listOf(json("""{"profile":"p_home","hosts":{"box":{"when":"always"}}}""")), h.sent())
    }

    @Test fun `a refused change says so and shows what is saved`() = runTest(UnconfinedTestDispatcher()) {
        val h = Host().apply { refuse = "change-off" }
        val c = opened(h)
        c.change(Change.Prefer(Preference.PERSONAL))
        assertEquals(Preference.BALANCED, c.state.value.allocation!!.preference)
        assertTrue(c.state.value.notice is AllocationNotice.Refused)
    }

    @Test fun `a change that was not saved is taken back even when nothing can be read`() = runTest(UnconfinedTestDispatcher()) {
        val h = Host()
        val c = opened(h)
        h.dropped = true
        c.change(Change.InHours("box", Hours(setOf(1, 2), 60, 0)))
        c.change(Change.Prefer(Preference.PERSONAL))
        assertEquals(Preference.BALANCED, c.state.value.allocation!!.preference)
        assertEquals("one still being chosen stays", setOf(1, 2), c.state.value.allocation!!.computers[0].hours!!.days)
        advanceTimeBy(1_000)
        assertEquals(setOf(1), c.state.value.allocation!!.computers[0].hours!!.days)
        assertEquals(AllocationNotice.NotSaved, c.state.value.notice)
    }

    @Test fun `offline sends nothing and an older computer has none`() = runTest(UnconfinedTestDispatcher()) {
        val h = Host()
        val c = opened(h)
        h.online = false
        c.change(Change.Prefer(Preference.PERSONAL))
        assertEquals(AllocationNotice.Offline, c.state.value.notice)
        h.online = true
        h.refuse = "channel-denied"
        c.load()
        assertNull(c.state.value.allocation)
        c.change(Change.Prefer(Preference.PERSONAL))
        assertTrue(h.sent().isEmpty())
    }
}
