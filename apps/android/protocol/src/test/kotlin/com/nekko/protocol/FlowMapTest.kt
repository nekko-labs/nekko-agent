package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

/** The cases of the desktop's `flowModel.test.ts`, on the phone's model. */
class FlowMapTest {
    private fun json(s: String) = Json.parseToJsonElement(s)
    private fun obj(s: String) = json(s).jsonObject

    private val NOW = 1_767_614_400_000L
    private val en = Locale.US

    private fun wf(triggers: String = """[{"id":"t","kind":"schedule","cron":"7 9 * * *"}]""", extra: String = "") = obj(
        """{"id":"report","name":"Monthly report","category":"Work","enabled":true,"updatedAt":5,"triggers":$triggers,"steps":[
            {"id":"check","name":"Check the brief","kind":"prompt","run":"SECRET words"},
            {"id":"draft","name":"Write the email","kind":"action","run":"gmail.createDraft"},
            {"id":"ask","name":"Review it","kind":"approve","run":"{{steps.check.output}}"},
            {"id":"tell","name":"Tell the team","kind":"action","run":"slack.postMessage"}]$extra}""",
    )

    private fun stops(w: JsonObject, run: JsonObject? = null) = FlowModel.stopsOf(w, run, en)

    @Test fun `says what each stop is and which app it uses`() {
        val s = stops(wf())
        assertEquals(listOf(StopRole.START, StopRole.AGENT, StopRole.APP, StopRole.ASK, StopRole.APP), s.map { it.role })
        assertEquals(listOf(null, null, "gmail", null, "slack"), s.map { it.app })
        assertEquals(listOf("gmail", "slack"), FlowModel.appsOf(s))
    }

    @Test fun `starts by hand when nothing else starts it and leaves a start that is off out`() {
        assertEquals(Say.START_MANUAL, stops(wf("[]"))[0].words?.say)
        val off = wf("""[{"id":"g","kind":"connector","connector":"gmail","event":"message","enabled":false}]""")
        assertEquals(1, stops(off).count { it.role == StopRole.START })
        val on = stops(wf("""[{"id":"g","kind":"connector","connector":"gmail","event":"message"}]"""))[0]
        assertEquals("gmail", on.app)
        assertEquals(Words(Say.START_APP, listOf("gmail")), on.words)
    }

    @Test fun `says a time of day in words`() {
        assertEquals(Words(Say.START_DAILY, listOf("9:07 AM")), FlowModel.cronWords("7 9 * * *", en)?.let { it.copy(args = it.args.map { a -> a.replace(' ', ' ') }) })
        assertEquals(Say.START_WEEKDAYS, FlowModel.cronWords("0 10 * * 1-5", en)?.say)
        assertEquals(listOf("Monday, Wednesday"), FlowModel.cronWords("0 8 * * 1,3", en)?.args?.take(1))
        assertEquals(listOf("Sunday"), FlowModel.cronWords("0 8 * * 0", en)?.args?.take(1))
        // Days that follow each other read as a range, Monday first; Sunday sits after Saturday.
        val six = FlowModel.cronWords("0 9 * * 1,2,3,4,5,6", en)!!
        assertEquals(Say.START_RANGE, six.say)
        assertEquals(listOf("Monday", "Saturday"), six.args.take(2))
        assertEquals(listOf("Saturday", "Sunday"), FlowModel.cronWords("0 9 * * 0,6", en)?.args?.take(1)?.single()?.split(" and ", ", "))
        assertEquals(Say.START_DAILY, FlowModel.cronWords("0 9 * * 0,1,2,3,4,5,6", en)?.say)
        assertEquals(Say.START_DAYS, FlowModel.cronWords("0 9 * * 1,3,5", en)?.say)
        assertNull(FlowModel.cronWords("*/5 * * * *", en))
        assertNull(FlowModel.cronWords("99 9 * * *", en))
    }

    @Test fun `shows where the last run stopped or asks`() {
        val failed = obj("""{"status":"failure","steps":[{"stepId":"check","status":"success"},{"stepId":"draft","status":"failure","error":"no"}]}""")
        assertEquals("draft" to StopDid.FAILED, stops(wf(), failed).first { it.did != null }.let { it.stepId to it.did })
        val asks = obj("""{"status":"waiting","steps":[{"stepId":"ask","status":"running"}]}""")
        assertEquals("ask", stops(wf(), asks).first { it.did == StopDid.ASKS }.stepId)
        val live = obj("""{"status":"running","steps":[{"stepId":"check","status":"success"},{"stepId":"draft","status":"running"}]}""")
        assertEquals(listOf(StopDid.DONE, StopDid.RUNNING), stops(wf(), live).mapNotNull { it.did })
    }

    @Test fun `a hidden value shows as kept on the computer and never as text`() {
        val w = obj("""{"id":"w","name":"x","triggers":[],"steps":[{"id":"a","kind":"shell","name":{"hidden":true},"run":{"hidden":true,"hint":"example.com"}}]}""")
        val stop = stops(w)[1]
        assertTrue(stop.hidden)
        assertTrue(stop.detailHidden)
        assertNull(stop.name)
        assertNull(stop.detail)
    }

    // ---- another computer's automation ----

    @Test fun `is drawn from its shape alone with no word of its own in it`() {
        val shape = """["start:schedule","prompt","action:gmail","approve","action:slack"]"""
        val item = FlowModel.itemOfListed(obj("""{"id":"x","name":"Listed","enabled":true,"lastStatus":"success","shape":$shape}"""), "tower", true)!!
        assertTrue(item.remote)
        assertEquals(FlowKind.SCHEDULED, item.kind)
        assertEquals(listOf("gmail", "slack"), item.apps)
        assertEquals(5, item.stops.size)
    }

    @Test fun `ignores what this build does not know and lives without a shape`() {
        val s = FlowModel.stopsOfShape(json("""["start:telepathy","dance",7,"action:not-an-app","constructor"]"""))
        assertEquals(1, s.size)
        assertEquals(StopRole.APP, s[0].role)
        assertNull(s[0].app)
        assertEquals(emptyList<Stop>(), FlowModel.stopsOfShape(null))
        val old = FlowModel.itemOfListed(obj("""{"id":"x","name":"Old","enabled":true,"nextRunAt":$NOW}"""), "tower", true)!!
        assertEquals(FlowKind.SCHEDULED, old.kind)
        assertTrue(old.stops.isEmpty())
        assertTrue(old.apps.isEmpty())
    }

    @Test fun `GitHub Enterprise is GitHub to a person and code starts are CI`() {
        val item = FlowModel.itemOfListed(obj("""{"id":"x","name":"Checks","enabled":true,"shape":["start:git:ghe","shell"]}"""), "c", false)!!
        assertEquals(listOf("github"), item.apps)
        assertEquals(FlowKind.EVENT, item.kind)
        val ci = FlowModel.itemOfListed(obj("""{"id":"x","name":"Checks","enabled":true,"shape":["start:git:github","shell"]}"""), "c", false)!!
        assertEquals(FlowKind.CI, ci.kind)
        assertEquals(listOf("github"), ci.apps)
    }

    // ---- state ----

    private fun state(extra: String) = FlowModel.itemOfListed(obj("""{"id":"x","name":"x","enabled":true,"lastRunAt":$NOW,"lastStatus":"success"$extra}"""), "c", false)!!.state

    @Test fun `needs the person only when a person can do something`() {
        assertEquals(FlowState.READY, state(""))
        assertEquals(FlowState.NEEDS, state(""","lastStatus":"failure""""))
        assertEquals(FlowState.NEEDS, state(""","lastStatus":"waiting""""))
        assertEquals(FlowState.OFF, state(""","enabled":false"""))
        assertEquals(FlowState.WAITING, state(""","waitingSince":1"""))
        assertEquals(FlowState.RUNNING, state(""","lastStatus":"running""""))
        assertEquals(FlowState.RUNNING, state(""","lastStatus":"queued""""))
    }

    @Test fun `lists one automation once though a computer names it among its tasks too`() {
        val tasks = """[{"id":"report","title":"report","status":"active"},{"id":"day","title":"day","status":"active","nextRunAt":$NOW}]"""
        val items = FlowModel.itemsOf(json("""[{"id":"report","name":"Monthly report","enabled":true}]"""), json(tasks), "c", false)
        assertEquals(listOf("report", "day"), items.map { it.id })
        assertEquals(listOf(false, true), items.map { it.task })
    }

    @Test fun `a task is waiting, paused, stopped or running by what its list says`() {
        fun task(extra: String) = FlowModel.itemOfTask(obj("""{"id":"t","title":"t","status":"active"$extra}"""), "c", false)!!.state
        assertEquals(FlowState.WAITING, task(""","nextRunAt":5,"waitingSince":1"""))
        assertEquals(FlowState.RUNNING, task(""","lastRunAt":5"""))
        assertEquals(FlowState.READY, task(""","nextRunAt":5"""))
        assertEquals(FlowState.OFF, FlowModel.itemOfTask(obj("""{"id":"t","title":"t","status":"paused"}"""), "c", false)!!.state)
        assertEquals(FlowState.NEEDS, FlowModel.itemOfTask(obj("""{"id":"t","title":"t","status":"error"}"""), "c", false)!!.state)
    }

    // ---- a draft on the line ----

    private fun change(patch: String) = AutomationProposal.from(json("""{"kind":"change","at":1,"workflowId":"report","name":"Monthly report","updatedAt":5,"patch":$patch}""")) as AutomationProposal.Change

    @Test fun `marks what is new changed and taken out with the old words`() {
        val p = change("""{"triggers":[{"id":"n","kind":"schedule","cron":"0 10 * * 1-5"}],
            "steps":[{"keep":"check","set":{"name":"Read the brief"}},{"keep":"draft"},{"add":{"id":"new","name":"File it","kind":"action","run":"linear.createIssue"}},{"keep":"ask"}]}""")
        val s = FlowModel.stopsWith(p, wf(), en)
        assertEquals(listOf(StopChange.CHANGED, StopChange.CHANGED, null, StopChange.NEW, null, StopChange.REMOVED), s.map { it.change })
        assertTrue(s[0].wasWords.isNotEmpty())
        assertEquals("Check the brief", s[1].was)
        assertEquals(listOf("gmail", "linear"), FlowModel.appsOf(s))
    }

    @Test fun `leaves the steps alone when only the time changes`() {
        val s = FlowModel.stopsWith(change("""{"triggers":[{"id":"n","kind":"schedule","cron":"0 10 * * *"}]}"""), wf(), en)
        assertEquals(1, s.count { it.change != null })
    }

    @Test fun `a new automation is all new`() {
        val p = AutomationProposal.from(json("""{"kind":"new","at":1,"draft":{"name":"Digest","steps":[{"id":"a","name":"Read","kind":"prompt","run":"Read"}],"triggers":[{"id":"t","kind":"schedule","cron":"0 8 * * *"}]}}"""))!!
        val s = FlowModel.stopsWith(p, null, en)
        assertEquals(2, s.size)
        assertTrue(s.all { it.change == StopChange.NEW })
    }

    @Test fun `a change with nothing to lay it over draws nothing`() = assertEquals(emptyList<Stop>(), FlowModel.stopsWith(change("{}"), null, en))

    // ---- keeping ----

    private fun flow(updatedAt: Long = 5, extra: String = "") = AutomationFlow.from(json("""{"workflow":{"id":"report","name":"Monthly report","updatedAt":$updatedAt,
        "triggers":[{"id":"t","kind":"schedule","cron":"7 9 * * *"},{"id":"s","kind":"slack","channel":"ops"},{"id":"h","kind":"webhook","hasSecret":true}],
        "steps":[{"id":"check","name":"Check","kind":"prompt","run":"words"},{"id":"hid","name":{"hidden":true},"kind":"shell","run":{"hidden":true},"cwd":{"hidden":true}},{"id":"old","name":"Old","kind":"prompt","run":"x"}]$extra},"runs":[]}"""))!!

    @Test fun `Keep lays only what changes over the saved automation and sends hidden markers back untouched`() {
        val p = change("""{"notify":"always","triggers":[{"id":"n","kind":"schedule","cron":"0 10 * * *"}],
            "steps":[{"keep":"check","set":{"run":"better words"}},{"keep":"hid"},{"add":{"id":"new","name":"Tell","kind":"action","run":"slack.postMessage"}}]}""")
        val patch = (FlowChange.keep(p, flow()) as KeepResult.Patch).patch
        assertEquals(setOf("notify", "triggers", "steps"), patch.keys)
        // the schedule is replaced, the other starts stay with their own markers
        val triggers = patch["triggers"] as JsonArray
        assertEquals(listOf("s", "h", "n"), triggers.map { it.jsonObject["id"].toString().trim('"') })
        assertEquals("true", triggers[1].jsonObject["hasSecret"].toString())
        val steps = patch["steps"] as JsonArray
        assertEquals(listOf("check", "hid", "new"), steps.map { it.jsonObject["id"].toString().trim('"') })
        assertEquals("better words", steps[0].jsonObject["run"].toString().trim('"'))
        assertEquals("""{"hidden":true}""", steps[1].jsonObject["run"].toString())
        assertEquals("""{"hidden":true}""", steps[1].jsonObject["cwd"].toString())
        assertFalse("the step the change leaves out is gone", "\"id\":\"old\"" in steps.toString())
    }

    @Test fun `Keep refuses when the automation was changed after it was proposed`() {
        assertEquals(KeepResult.Stale, FlowChange.keep(change("""{"notify":"always"}"""), flow(updatedAt = 6)))
    }

    @Test fun `Keep refuses when a step the change keeps is gone`() {
        assertEquals(KeepResult.Stale, FlowChange.keep(change("""{"steps":[{"keep":"missing"}]}"""), flow()))
    }

    @Test fun `a change to an automation never saved before matches when both have no time`() {
        val p = AutomationProposal.from(json("""{"kind":"change","at":1,"workflowId":"report","name":"n","updatedAt":null,"patch":{"notify":"off"}}""")) as AutomationProposal.Change
        val live = AutomationFlow.from(json("""{"workflow":{"id":"report","name":"n","triggers":[],"steps":[]},"runs":[]}"""))!!
        assertTrue(FlowChange.keep(p, live) is KeepResult.Patch)
    }

    @Test fun `Turn on sends the draft as it came with enabled`() {
        val p = AutomationProposal.from(json("""{"kind":"new","at":1,"draft":{"name":"Digest","steps":[],"triggers":[]}}""")) as AutomationProposal.New
        assertEquals("""{"name":"Digest","steps":[],"triggers":[],"enabled":true}""", FlowChange.turnOn(p).toString())
        assertEquals("Digest", p.name)
    }

    @Test fun `the answer written on the chat names the call and nothing else`() {
        assertEquals("""{"automationAnswers":{"c1":{"did":"kept","workflowId":"report"}}}""", AutomationAnswer.options("c1", AutomationAnswer("kept", "report")).toString())
        assertEquals("""{"automationAnswers":{"c1":{"did":"dismissed"}}}""", AutomationAnswer.options("c1", AutomationAnswer("dismissed")).toString())
        assertEquals(mapOf("a" to AutomationAnswer("on", "w")), AutomationAnswer.map(json("""{"a":{"did":"on","workflowId":"w"},"b":{"did":"nope"},"c":3}""")))
    }

    @Test fun `a later draft for the same thing replaces an earlier one`() {
        fun msg(call: String, a: String) = ChatMessage("m$call", "tool", "", toolResult = ToolResult.from(json("""{"toolCallId":"$call","output":"","automation":$a}""")))
        val a = """{"kind":"change","at":1,"workflowId":"w","name":"n","updatedAt":1,"patch":{}}"""
        val b = """{"kind":"change","at":2,"workflowId":"w","name":"n","updatedAt":1,"patch":{}}"""
        val c = """{"kind":"new","at":3,"draft":{"name":" Digest "}}"""
        val all = listOf(msg("1", a), msg("2", b), msg("3", c))
        assertTrue(AutomationProposal.replacedLater(all, "1", all[0].toolResult!!.automation!!))
        assertFalse(AutomationProposal.replacedLater(all, "2", all[1].toolResult!!.automation!!))
        assertFalse(AutomationProposal.replacedLater(all, "3", all[2].toolResult!!.automation!!))
    }

    // ---- tapping ----

    private fun item(key: String, apps: List<String> = emptyList(), person: String = YOU, computer: String = "here", state: FlowState = FlowState.READY, kind: FlowKind = FlowKind.SCHEDULED) =
        FlowItem(key, key, kind, key, computer, person, state, Words(Say.NOTE_OFF), apps = apps)

    private val items = listOf(
        item("Mail", listOf("gmail")),
        item("Weekly brief", listOf("gmail", "gcal"), person = "ren", computer = "mini"),
        item("Checks", listOf("github"), person = "ren", computer = "mini", state = FlowState.RUNNING, kind = FlowKind.CI),
    )

    @Test fun `tapping narrows while something matches and starts again when nothing would`() {
        val app = Tags.tap(Tags(), TagKind.APP, "gmail", items)
        assertEquals(Tags(app = "gmail", person = "ren"), Tags.tap(app, TagKind.PERSON, "ren", items))
        assertEquals(Tags(state = FlowState.RUNNING), Tags.tap(Tags(app = "gmail", person = "ren"), TagKind.STATE, FlowState.RUNNING, items))
        assertEquals(Tags(), Tags.tap(app, TagKind.APP, "gmail", items))
    }

    @Test fun `holds a person or one of their computers never both`() {
        assertEquals(Tags(computer = "mini"), Tags.tap(Tags(person = "ren"), TagKind.COMPUTER, "mini", items))
        assertEquals(Tags(person = "ren"), Tags.tap(Tags(computer = "mini"), TagKind.PERSON, "ren", items))
    }

    @Test fun `finds one app across people`() =
        assertEquals(listOf(YOU, "ren"), items.filter { Tags(app = "gmail").hits(it) }.map { it.person })

    @Test fun `an empty set of tags hits everything and says it is empty`() {
        assertTrue(items.all { Tags().hits(it) })
        assertFalse(Tags().any)
        assertTrue(Tags(kind = FlowKind.CI).any)
    }

    // ---- the words sent with a message ----

    private val words = ScopeWords({ n, i -> "About $n ($i):" }, { n, i, s -> "About $n ($i), at $s:" }, { w -> "Looking at $w:" }, { "On my automations map:" })
    private fun scoped(text: String, tags: Tags = Tags(), item: FlowItem? = null, step: String? = null) =
        FlowScope.withScope(text, tags, item, step, { if (it == "mini") "Build mini" else null }, FlowApps::name, { it.id }, { it.id }, words)

    @Test fun `a message about an open automation says which and at what step`() {
        assertEquals("About Mail (Mail):\n\nmake it daily", scoped("make it daily", item = items[0]))
        assertEquals("About Mail (Mail), at Send:\n\nx", scoped("x", item = items[0], step = "Send"))
    }

    @Test fun `a message with tags says what was tagged and an untagged one is as typed`() {
        assertEquals("Looking at Build mini, Gmail, running:\n\nwhy", scoped("why", Tags(computer = "mini", app = "gmail", state = FlowState.RUNNING)))
        assertEquals("On my automations map:\n\nwhy", scoped("why"))
    }

    // ---- the saved copy ----

    @Test fun `what is kept of another computer is its list and nothing of its steps`() {
        val saved = SavedAutomations.of(
            NOW,
            json("""[{"id":"w","name":"Mail","enabled":true,"shape":["prompt"],"steps":[{"run":"SECRET"}],"description":"private words","lastStatus":"success"}]"""),
            json("""[{"id":"t","title":"Task","status":"active","lastResult":"private result"}]"""),
        )
        val text = saved.json().toString()
        assertFalse("SECRET" in text)
        assertFalse("private" in text)
        val back = SavedAutomations.from(json(text))!!
        assertEquals(NOW, back.savedAt)
        val items = FlowModel.itemsOf(JsonArray(back.workflows), JsonArray(back.tasks), "c", true)
        assertEquals(listOf("Mail", "Task"), items.map { it.title })
        assertTrue(items.all { it.remote })
        assertNull(SavedAutomations.from(json("""{"v":9,"savedAt":1}""")))
    }

    @Test fun `the settings view says whether the computer has the new automations`() {
        assertTrue(PcSettings.from(json("""{"experimental":{"newAutomations":true}}""")).newAutomations)
        assertFalse(PcSettings.from(json("""{"experimental":{"fleet":true}}""")).newAutomations)
        assertFalse(PcSettings.from(json("""{}""")).newAutomations)
    }
}
