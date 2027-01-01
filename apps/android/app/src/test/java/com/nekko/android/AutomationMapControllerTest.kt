package com.nekko.android

import com.nekko.android.beyond.AutomationListCache
import com.nekko.android.beyond.AutomationMapController
import com.nekko.android.beyond.DRAFT_KEY
import com.nekko.android.beyond.MapComputer
import com.nekko.android.beyond.MapHost
import com.nekko.android.beyond.MapNotice
import com.nekko.android.beyond.SayNote
import com.nekko.protocol.AgentEvent
import com.nekko.protocol.Channels
import com.nekko.protocol.FlowPage
import com.nekko.protocol.FlowState
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayException
import com.nekko.protocol.SavedAutomations
import com.nekko.protocol.Session
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.StopChange
import com.nekko.protocol.TagKind
import com.nekko.protocol.ToolResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The map's controller over a made-up computer: what it reads, what it sends, and what it never sends. */
@OptIn(ExperimentalCoroutinesApi::class)
class AutomationMapControllerTest {
    private fun json(s: String): JsonElement = Json.parseToJsonElement(s)

    private val workflows = """[
        {"id":"report","name":"Monthly report","enabled":true,"lastStatus":"success","lastRunAt":1000,"nextRunAt":9999999999999,"shape":["start:schedule","prompt","action:gmail","approve"]},
        {"id":"watch","name":"Watch the board","enabled":true,"lastStatus":"running","shape":["start:connector:linear","action:slack"]},
        {"id":"old","name":"From an old list","enabled":true,"lastStatus":"failure"}]"""
    private val tasks = """[{"id":"day","title":"Daily wrap","status":"active","nextRunAt":9999999999999,"lastResult":"All 40 passed."}]"""

    private fun flow(updatedAt: Long = 5) = json(
        """{"workflow":{"id":"report","name":"Monthly report","updatedAt":$updatedAt,"enabled":true,
            "triggers":[{"id":"t","kind":"schedule","cron":"7 9 * * *"}],
            "steps":[{"id":"check","name":"Check","kind":"prompt","run":"words"},{"id":"hid","name":{"hidden":true},"kind":"shell","run":{"hidden":true}}]},"runs":[]}""",
    )

    private class Cache : AutomationListCache {
        val lists = mutableMapOf<String, SavedAutomations>()
        override fun load(computerId: String) = lists[computerId]
        override fun save(computerId: String, list: SavedAutomations) { lists[computerId] = list }
        override fun remove(computerId: String) { lists.remove(computerId) }
    }

    private inner class Host : MapHost {
        var online = true
        var flowUpdatedAt = 5L
        var flowRefusal: String? = null
        var flowReply: JsonElement? = null
        var runs = 0
        var runHold: kotlinx.coroutines.CompletableDeferred<Unit>? = null
        var changeFailure: Exception? = null
        var changeReply: JsonElement = json("""{"id":"report"}""")
        val changes = mutableListOf<Pair<String, List<JsonElement>>>()
        val options = mutableListOf<JsonObject>()
        val sent = mutableListOf<Pair<String, String>>()
        var chats = 0
        var session: Session? = null
        val bus = MutableSharedFlow<AgentEvent>(extraBufferCapacity = 64)
        val peerLists = FakeCaller { c ->
            when (c.channel) {
                Channels.TASKS_LIST -> json("[]")
                Channels.WORKFLOWS_LIST -> json("""[{"id":"p1","name":"Tower job","enabled":true,"shape":["start:schedule","action:slack"],"steps":[{"run":"SECRET"}]}]""")
                else -> error(c.channel)
            }
        }
        var peerOnline = false

        override val activeId = "here"
        override fun online() = online
        override val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.TASKS_LIST -> json(tasks)
                Channels.WORKFLOWS_LIST -> json(workflows)
                Channels.AUTOMATIONS_FLOW -> flowRefusal?.let { throw RelayException("no", PhoneRefusal(it, c.channel)) } ?: flowReply ?: flow(flowUpdatedAt)
                Channels.WORKFLOW_RUN -> { runs++; runHold?.await(); JsonNull }
                else -> error(c.channel)
            }
        }
        override fun computers() = listOf(MapComputer("here", "Studio Mac", null), MapComputer("tower", "GPU tower", null))
        override fun peerCaller(id: String) = peerLists.takeIf { peerOnline && id == "tower" }
        override suspend fun change(channel: String, args: List<JsonElement>, stepUp: StepUpProof?): JsonElement {
            changeFailure?.let { throw it }
            changes += channel to args
            return changeReply
        }
        var cannotDraft: String? = null
        val aborted = mutableListOf<String>()
        override suspend fun abort(chatId: String) { aborted += chatId }
        override suspend fun createChat(title: String): String { cannotDraft?.let { throw com.nekko.android.beyond.CannotDraft(it) }; chats++; return "chat$chats" }
        var hold: kotlinx.coroutines.CompletableDeferred<Unit>? = null
        override suspend fun send(chatId: String, text: String) { sent += chatId to text; hold?.await() }
        override suspend fun session(chatId: String) = session
        override suspend fun setOptions(chatId: String, options: JsonObject) { this.options += options }
        override val events = bus
        override fun now() = 5_000L
    }

    private fun draft(call: String = "c1", proposal: String) = AgentEvent.ToolResultReady("chat1", ToolResult.from(json("""{"toolCallId":"$call","output":"drafted","automation":$proposal}"""))!!)

    private val change = """{"kind":"change","at":1,"workflowId":"report","name":"Monthly report","updatedAt":5,"patch":{"steps":[{"keep":"check","set":{"name":"Read it"}},{"keep":"hid"},{"add":{"id":"n","name":"Tell","kind":"action","run":"slack.postMessage"}}]}}"""
    private val fresh = """{"kind":"new","at":1,"draft":{"name":"Digest","steps":[{"id":"a","name":"Read","kind":"prompt","run":"Read"}],"triggers":[{"id":"t","kind":"schedule","cron":"0 8 * * *"}]}}"""

    private suspend fun kotlinx.coroutines.test.TestScope.opened(host: Host, cache: Cache? = Cache()): AutomationMapController {
        val c = AutomationMapController(host, cache, backgroundScope)
        c.load()
        return c
    }

    @Test fun `reads the connected computer and keeps the others as they were last listed`() = runTest(UnconfinedTestDispatcher()) {
        val cache = Cache()
        cache.save("tower", SavedAutomations.of(1_000, json("""[{"id":"p0","name":"Old tower job","enabled":true,"shape":["action:slack"],"steps":[{"run":"SECRET"}]}]"""), json("[]")))
        val c = opened(Host(), cache)
        val s = c.state.value
        assertEquals(listOf("Studio Mac", "GPU tower"), s.computers.map { it.name })
        assertEquals(listOf("report", "watch", "old", "day"), s.computers[0].items.map { it.id })
        assertEquals(mapOf("day" to "All 40 passed."), s.results)
        assertFalse("its answer is not kept on the phone", "All 40 passed." in cache.lists.values.joinToString { it.toString() })
        assertTrue(s.computers[0].active)
        val tower = s.computers[1]
        assertEquals(1_000L, tower.asOf)
        assertTrue(tower.items.all { it.remote })
        assertEquals(listOf("slack"), tower.items[0].apps)
        // what is kept of the connected one carries no step
        val kept = cache.lists["here"]!!.json().toString()
        assertFalse("SECRET" in kept)
        assertEquals(5_000L, cache.lists["here"]!!.savedAt)
    }

    @Test fun `a computer that is up now is read again and its list replaces the old one`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host().apply { peerOnline = true }
        val cache = Cache()
        val c = opened(host, cache)
        assertEquals(listOf("p1"), c.state.value.computers[1].items.map { it.id })
        assertTrue(c.state.value.computers[1].online)
        assertFalse("SECRET" in cache.lists["tower"]!!.json().toString())
    }

    @Test fun `tags narrow the list and tapping again takes them away`() = runTest(UnconfinedTestDispatcher()) {
        val c = opened(Host())
        c.tap(TagKind.APP, "gmail")
        assertEquals(listOf("report"), c.state.value.items.filter { c.state.value.tags.hits(it) }.map { it.id })
        c.tap(TagKind.APP, "gmail")
        assertFalse(c.state.value.tags.any)
        c.tap(TagKind.STATE, FlowState.RUNNING)
        assertEquals(1, c.count(FlowState.RUNNING))
        assertEquals(FlowState.NEEDS, c.state.value.items.first { it.id == "old" }.state)
        c.page(FlowPage.FLEET)
        assertFalse("changing the page clears what was open", c.state.value.open != null)
    }

    @Test fun `opening one reads its line and an older computer says the steps are on the computer`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        assertEquals(listOf("check", "hid"), c.state.value.flow!!.stops.mapNotNull { it.stepId })
        assertTrue(c.state.value.flow!!.stops.first { it.stepId == "hid" }.hidden)
        c.open("here/report")
        host.flowRefusal = "channel-denied"
        c.open("here/report")
        assertTrue(c.state.value.flow!!.denied)
        assertEquals("the shape still draws the line", 4, c.state.value.flow!!.stops.size)
        c.open("tower/none")
        c.out()
        assertNull(c.state.value.open)
    }

    @Test fun `a draft comes back as a change on the open line and nothing is saved until Keep`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        c.ask("Add a step", "Monthly report", "here/report")
        host.bus.emit(AgentEvent.Text("chat1", "On it."))
        host.bus.emit(draft(proposal = change))
        val s = c.state.value
        assertEquals("chat1", host.sent.single().first)
        assertEquals("here/report", s.open)
        assertNotNull(s.draft)
        assertEquals(listOf(StopChange.CHANGED, null, StopChange.NEW), c.draftStops(s).filter { it.role != com.nekko.protocol.StopRole.START }.map { it.change })
        assertTrue("nothing was sent", host.changes.isEmpty())
    }

    @Test fun `Keep reads the automation again lays the patch over it sends it once and notes the answer`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        c.ask("x", "t", "here/report")
        host.bus.emit(draft(proposal = change))
        c.keep()
        assertEquals(1, host.changes.size)
        val (channel, args) = host.changes.single()
        assertEquals(Channels.WORKFLOW_UPDATE, channel)
        assertEquals("report", (args[0] as JsonPrimitive).content)
        val steps = (args[1] as JsonObject)["steps"].toString()
        assertTrue("""{"hidden":true}""" in steps)
        assertEquals("""{"automationAnswers":{"c1":{"did":"kept","workflowId":"report"}}}""", host.options.single().toString())
        assertNull(c.state.value.draft)
        assertEquals(MapNotice.SAVED, c.state.value.notice?.kind)
    }

    @Test fun `Keep says so and sends nothing when the automation changed after it was proposed`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        c.ask("x", "t", "here/report")
        host.bus.emit(draft(proposal = change))
        host.flowUpdatedAt = 6
        c.keep()
        assertTrue(host.changes.isEmpty())
        assertEquals(MapNotice.STALE, c.state.value.notice?.kind)
        assertNotNull("the draft stays", c.state.value.draft)
        assertTrue(host.options.isEmpty())
    }

    @Test fun `the first time the computer asks its owner the draft stays and Keep can be pressed again`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        c.ask("x", "t", "here/report")
        host.bus.emit(draft(proposal = change))
        host.changeFailure = RelayException("Studio Mac now asks if this phone may change automations. Say yes there, then try again.", PhoneRefusal("automations-ask", "workflow:update"))
        c.keep()
        assertEquals(MapNotice.REFUSED, c.state.value.notice?.kind)
        assertTrue("Say yes there" in c.state.value.notice!!.text!!)
        assertNotNull(c.state.value.draft)
        assertFalse(c.state.value.draftBusy)
        host.changeFailure = null
        c.keep()
        assertEquals(1, host.changes.size)
        assertNull(c.state.value.draft)
    }

    @Test fun `a lost reply says it may have been saved reads the automation again and never sends it again by itself`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        c.ask("x", "t", "here/report")
        host.bus.emit(draft(proposal = change))
        host.changeFailure = RelayException("The computer did not answer.")
        val reads = host.caller.calls.count { it.channel == Channels.AUTOMATIONS_FLOW }
        c.keep()
        assertEquals(MapNotice.LOST, c.state.value.notice?.kind)
        assertTrue(host.caller.calls.count { it.channel == Channels.AUTOMATIONS_FLOW } > reads + 1)
        assertTrue(host.changes.isEmpty())
        assertTrue(host.options.isEmpty())
    }

    @Test fun `offline nothing is sent and nothing is queued`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        c.ask("x", "t", "here/report")
        host.bus.emit(draft(proposal = change))
        host.online = false
        c.keep()
        assertEquals(MapNotice.OFFLINE, c.state.value.notice?.kind)
        host.online = true
        assertTrue(host.changes.isEmpty())
    }

    @Test fun `a step the computer asked for a second factor on is asked for and sent again only with it`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        c.ask("x", "t", "here/report")
        host.bus.emit(draft(proposal = change))
        host.changeFailure = RelayException("Needs a code.", PhoneRefusal("step-up-required", "workflow:update"))
        c.keep()
        assertTrue(c.state.value.needsStepUp)
        assertTrue(host.changes.isEmpty())
    }

    @Test fun `Turn on creates the draft on and notes it and a draft with a refusal or hidden part cannot be turned on from here`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.ask("make one", "Automations", "map")
        host.bus.emit(draft(proposal = fresh))
        assertEquals(DRAFT_KEY, c.state.value.open)
        assertTrue(c.draftStops(c.state.value).all { it.change == StopChange.NEW })
        c.turnOn()
        val (channel, args) = host.changes.single()
        assertEquals(Channels.WORKFLOW_CREATE, channel)
        assertEquals(JsonPrimitive(true), (args[0] as JsonObject)["enabled"])
        assertEquals("""{"automationAnswers":{"c1":{"did":"on","workflowId":"report"}}}""", host.options.single().toString())
        assertNull(c.state.value.draft)

        val host2 = Host()
        val c2 = opened(host2)
        c2.ask("make one", "Automations", "map")
        host2.bus.emit(draft(proposal = fresh.replace(""""at":1,""", """"at":1,"refused":"It cannot run on its own.",""")))
        c2.turnOn()
        assertTrue(host2.changes.isEmpty())
        host2.bus.emit(draft("c2", fresh.replace(""""at":1,""", """"at":1,"atComputer":true,""")))
        c2.turnOn()
        assertTrue(host2.changes.isEmpty())
    }

    @Test fun `a change partly kept on the computer is shown and cannot be kept here`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        c.ask("x", "t", "here/report")
        host.bus.emit(draft(proposal = change.replace(""""at":1,""", """"at":1,"atComputer":true,""")))
        c.keep()
        assertTrue(host.changes.isEmpty())
        assertTrue(c.state.value.draft!!.proposal.atComputer)
    }

    @Test fun `Undo and Not now save nothing and tell the chat`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.ask("make one", "Automations", "map")
        host.bus.emit(draft(proposal = fresh))
        c.dismiss()
        assertNull(c.state.value.draft)
        assertNull(c.state.value.open)
        assertTrue(host.changes.isEmpty())
        assertEquals("""{"automationAnswers":{"c1":{"did":"dismissed"}}}""", host.options.single().toString())
    }

    @Test fun `the next message about the same thing carries on in the same chat`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host().apply { session = Session.from(json("""{"id":"chat1","title":"t","messages":[]}""")) }
        val c = opened(host)
        c.ask("one", "Automations", "map")
        c.ask("two", "Automations", "map")
        c.ask("three", "Monthly report", "here/report")
        assertEquals(2, host.chats)
        assertEquals(listOf("chat1", "chat1", "chat2"), host.sent.map { it.first })
    }

    @Test fun `a draft the live events missed is read from the chat again, unless answered or replaced`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host().apply {
            session = Session.from(json("""{"id":"chat1","title":"t","automationAnswers":{"c0":{"did":"kept","workflowId":"report"}},"messages":[
                {"id":"m0","role":"tool","content":"","toolResult":{"toolCallId":"c0","output":"","automation":$change}},
                {"id":"m1","role":"tool","content":"","toolResult":{"toolCallId":"c1","output":"","automation":$fresh}}]}"""))
        }
        val c = opened(host)
        c.ask("make one", "Automations", "map")
        assertEquals("c1", c.state.value.draft?.callId)
        assertEquals("only the draft nobody answered", DRAFT_KEY, c.state.value.open)
    }

    @Test fun `forgetting a computer removes what was kept of it`() {
        val cache = Cache()
        cache.save("tower", SavedAutomations(1, emptyList(), emptyList()))
        cache.remove("tower")
        assertNull(cache.load("tower"))
    }

    @Test fun `after Keep or Not now the old words go and Open chat stays`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host().apply { session = Session.from(json("""{"id":"chat1","title":"t","messages":[]}""")) }
        val c = opened(host)
        c.open("here/report")
        c.ask("x", "t", "here/report")
        host.bus.emit(AgentEvent.Text("chat1", "Here is a change."))
        host.bus.emit(draft(proposal = change))
        c.keep()
        val said = c.state.value.saying
        assertEquals("", said?.text)
        assertEquals("chat1", said?.chatId)
        c.ask("again", "t", "here/report")
        host.bus.emit(AgentEvent.Text("chat1", "Another."))
        host.bus.emit(draft("c2", change))
        c.dismiss()
        assertEquals("", c.state.value.saying?.text)
        assertEquals("chat1", c.state.value.saying?.chatId)
    }

    @Test fun `a draft turned down is said once in the next message about it`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.ask("make one", "Automations", "map")
        host.bus.emit(draft(proposal = fresh))
        c.dismiss()
        assertTrue(c.tookBack("map"))
        assertFalse(c.tookBack("map"))
    }

    @Test fun `a model that cannot draft is said in the bubble and a chat that ends with nothing says so`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host().apply { cannotDraft = "Claude Code" }
        val c = opened(host)
        c.ask("x", "t", "map")
        assertEquals(SayNote.CANNOT_DRAFT, c.state.value.saying?.note)
        assertEquals("Claude Code", c.state.value.saying?.name)
        val host2 = Host()
        val c2 = opened(host2)
        c2.ask("x", "t", "map")
        assertEquals(SayNote.NO_ANSWER, c2.state.value.saying?.note)
    }

    @Test fun `Stop while it is thinking tells the chat to stop`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host().apply { hold = kotlinx.coroutines.CompletableDeferred() }
        val c = opened(host)
        c.ask("x", "t", "map")
        assertTrue(c.state.value.saying?.busy == true)
        c.stop()
        assertEquals(listOf("chat1"), host.aborted)
        assertEquals(SayNote.STOPPED, c.state.value.saying?.note)
        assertEquals("chat1", c.state.value.saying?.chatId)
    }

    @Test fun `one that paused itself is turned back on by one signed change and nothing else of it is sent`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host().apply {
            flowReply = json("""{"workflow":{"id":"report","name":"Monthly report","enabled":false,"autoPaused":{"at":2,"failures":3,"since":1},"triggers":[],"steps":[]},"runs":[]}""")
        }
        val c = opened(host)
        c.open("here/report")
        c.turnBackOn()
        assertEquals(listOf(Channels.WORKFLOW_UPDATE to listOf<JsonElement>(JsonPrimitive("report"), json("""{"enabled":true}"""))), host.changes)
        assertEquals(MapNotice.ON, c.state.value.notice?.kind)
        assertFalse(c.state.value.draftBusy)
    }

    @Test fun `one that did not pause itself is not turned on from there and offline nothing is sent`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host()
        val c = opened(host)
        c.open("here/report")
        c.turnBackOn()
        assertTrue(host.changes.isEmpty())
        host.flowReply = json("""{"workflow":{"id":"report","name":"Monthly report","autoPaused":{"at":2,"failures":3},"triggers":[],"steps":[]},"runs":[]}""")
        c.open("here/report")
        c.open("here/report")
        host.online = false
        c.turnBackOn()
        assertTrue(host.changes.isEmpty())
        assertEquals(MapNotice.OFFLINE, c.state.value.notice?.kind)
    }

    @Test fun `Run now pressed twice before the computer answers starts it once`() = runTest(UnconfinedTestDispatcher()) {
        val host = Host().apply { runHold = kotlinx.coroutines.CompletableDeferred() }
        val c = opened(host)
        val item = c.state.value.items.first { it.id == "report" }
        c.runNow(item)
        c.runNow(item)
        assertEquals(1, host.runs)
        host.runHold!!.complete(Unit)
        c.runNow(item)
        assertEquals(1, host.runs)
        assertTrue(item.key in c.state.value.started)
    }
}
