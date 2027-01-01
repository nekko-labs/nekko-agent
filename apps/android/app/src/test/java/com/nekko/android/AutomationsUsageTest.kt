package com.nekko.android

import com.nekko.android.beyond.AutomationsController
import com.nekko.protocol.Channels
import com.nekko.protocol.PublicProvider
import com.nekko.protocol.RelayException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** AN-29: automations, with the iPhone's BeyondTests data. Usage is UsageByPlaceTest. */
@OptIn(ExperimentalCoroutinesApi::class)
class AutomationsUsageTest {
    private fun computer() = FakeCaller { c ->
        when (c.channel) {
            Channels.TASKS_LIST -> Json.parseToJsonElement("""[{"id":"t1","title":"Nightly tests","kind":"recurring","intervalMs":86400000,"status":"active","runCount":3,"lastResult":"All 40 passed.","lastRunAt":5}]""")
            Channels.WORKFLOWS_LIST -> Json.parseToJsonElement("""[{"id":"w1","name":"Review PRs","category":"Code","enabled":true,"stepCount":2,"lastStatus":"failure"}]""")
            Channels.USAGE_SUMMARY -> Json.parseToJsonElement("""{"totalInput":1000,"totalOutput":500,"totalCost":1.25,"byModel":[{"model":"claude-opus-5.5","input":600,"output":300,"cost":1}],"daily":[{"date":"2026-10-19","input":10,"output":5,"cost":0.25}]}""")
            Channels.LIMITS_GET -> when (c.args.first().jsonPrimitive.content) {
                "claude" -> Json.parseToJsonElement("""{"planType":"max","windows":[{"id":"w","label":"5 hours","usedPercent":140,"resetAt":9,"status":"warning"}]}""")
                "broken" -> throw RelayException("timed out")
                else -> JsonNull
            }
            else -> JsonNull
        }
    }

    @Test fun `automations list, and only reads`() = runTest {
        val c = computer()
        val a = AutomationsController(c)
        a.load()
        assertNull(a.state.value.error)
        assertEquals(listOf("Nightly tests"), a.state.value.tasks.map { it.title })
        assertEquals("All 40 passed.", a.state.value.tasks[0].lastResult)
        assertEquals(listOf("Review PRs"), a.state.value.workflows.map { it.name })
        assertEquals(setOf(Channels.TASKS_LIST, Channels.WORKFLOWS_LIST), c.calls.map { it.channel }.toSet())
    }
}
