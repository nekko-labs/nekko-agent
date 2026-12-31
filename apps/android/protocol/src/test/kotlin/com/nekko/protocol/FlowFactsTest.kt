package com.nekko.protocol

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a stopped automation needs, and a step in full: the same cases as the iPhone's `AutomationMapFactsTests`. */
class FlowFactsTest {
    private fun row(why: List<String>, enabled: Boolean = true, status: String = "failure") = FlowModel.stateOf(enabled, status, 5, null, why)

    @Test fun a_list_says_why_in_its_row() {
        assertEquals(FlowState.NEEDS to Words(Say.NOTE_PAUSED), row(listOf("paused"), enabled = false))
        assertEquals(FlowState.OFF, row(emptyList(), enabled = false).first)
        val (state, note) = row(listOf("needs:hypergate", "needs:connector:gmail", "needs:model", "needs:other"), status = "success")
        assertEquals(FlowState.NEEDS, state)
        assertEquals(listOf(FlowNeed(NeedKind.HYPERGATE), FlowNeed(NeedKind.CONNECTOR, app = "gmail"), FlowNeed(NeedKind.MODEL)), note.needs)
        assertEquals(FlowState.READY, row(listOf("run:network")).first)
        assertEquals(FlowState.NEEDS, row(listOf("run:signIn")).first)
        assertEquals(Say.NOTE_STOPPED, row(emptyList()).second.say)
    }

    private val steps = """[{"id":"read","kind":"prompt","name":"Read it","run":"Read {{trigger.body}}","retries":2,"timeoutSec":90,"onFailure":{"goto":"next"},"modelId":"own"},
        {"id":"post","kind":"action","name":"Post it","run":"slack.postMessage","params":{"channel":"#news","text":{"hidden":true}}},
        {"id":"ask","kind":"approve","name":"Ask","run":"{{steps.read.output}}","onFailure":{"goto":"step","stepId":"read"}}]"""

    private fun flow(more: String = "", enabled: Boolean = true, run: String? = null) = AutomationFlow.from(Json.parseToJsonElement(
        """{"workflow":{"id":"a","name":"A","enabled":$enabled,"modelId":"usual","toolAccess":"workspace","triggers":[],"steps":$steps$more},
            "runs":[{"id":"q","status":"queued","steps":[]}${run?.let { ",$it" }.orEmpty()}]}"""))!!

    @Test fun a_step_in_full_leaves_nothing_out() {
        val f = flow()
        fun facts(id: String) = FlowFacts.facts(f, id) { "<$it>" }
        assertEquals(listOf(
            Fact(FactLabel.INSTRUCTIONS, FactValue.Text("Read {{trigger.body}}")), Fact(FactLabel.MODEL, FactValue.Text("own")), Fact(FactLabel.MAY_DO, FactValue.May(Access.WORKSPACE_ASKS)),
            Fact(FactLabel.RETRIES, FactValue.Count(2)), Fact(FactLabel.GIVES_UP, FactValue.Seconds(90)), Fact(FactLabel.IF_FAILS, FactValue.GoesOn)), facts("read"))
        assertEquals(listOf(Fact(FactLabel.ACTION, FactValue.Text("slack.postMessage")), Fact(FactLabel.FIELD, FactValue.Text("#news"), "channel"), Fact(FactLabel.FIELD, FactValue.Hidden(null), "text")), facts("post"))
        assertEquals(listOf(Fact(FactLabel.SHOWS_YOU, FactValue.Text("<Read it>")), Fact(FactLabel.IF_NO, FactValue.Back("Read it"))), facts("ask"))
        assertTrue(facts("gone").isEmpty())
        assertEquals("Due date", FlowFacts.fieldWords("dueDate"))
    }

    @Test fun the_last_try_of_a_step_is_the_one_told() {
        val f = flow(run = """{"id":"r","status":"failure","steps":[{"stepId":"read","status":"failure","attempt":1,"startedAt":0},
            {"stepId":"read","status":"success","attempt":2,"startedAt":1000,"endedAt":62000,"output":"Done. ⟦PASS⟧","sessionId":"c"},{"stepId":"post","status":"failure","attempt":1,"error":"no"}]}""")
        assertEquals(StepRan("success", 1000, 61, 2, "Done.", null, "c"), FlowFacts.ran(f, "read"))
        assertNull(FlowFacts.ran(f, "ask"))
        val p = FlowFacts.problems(f).single() as FlowProblem.Stopped
        assertEquals("Post it" to true, p.step?.name to p.restDidNotRun)
    }

    @Test fun what_it_needs_is_named() {
        val f = flow(""","needs":[{"kind":"hypergate","label":"mail-key","stepIds":["post"]},{"kind":"new","label":"x"}]""")
        assertEquals(listOf<FlowProblem>(FlowProblem.Needs(listOf(FlowNeed(NeedKind.HYPERGATE, "mail-key", stepIds = listOf("post"))))), FlowFacts.problems(f))
        val paused = flow(""","autoPaused":{"at":9,"failures":3,"since":4}""", enabled = false, run = """{"id":"r","status":"success","steps":[]}""")
        assertEquals(listOf<FlowProblem>(FlowProblem.PausedItself(3, 4, worked = true)), FlowFacts.problems(paused))
        assertTrue("off is off", FlowFacts.problems(flow(enabled = false)).isEmpty())
        val signIn = flow(run = """{"id":"r","status":"failure","steps":[],"reason":{"kind":"signIn","need":{"kind":"connector","label":"Gmail","app":"gmail","stepIds":[]}}}""")
        assertEquals(listOf<FlowProblem>(FlowProblem.Stopped(StopReason.SIGN_IN, null, FlowNeed(NeedKind.CONNECTOR, "Gmail", "gmail"), false)), FlowFacts.problems(signIn))
    }
}
