package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The shared plan fixture (packages/shared/fixtures/claude-plan-models.json), the same cases the
 * desktop (Vitest) and the Swift port run (#2465).
 */
class ClaudePlanTest {
    private val fixture: JsonObject by lazy {
        val f = File(System.getenv("NEKKO_REPO_ROOT") ?: "../../..", "packages/shared/fixtures/claude-plan-models.json")
        Json.parseToJsonElement(f.readText()).jsonObject
    }

    private fun JsonObject.s(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun JsonObject.strings(key: String): List<String>? = (this[key] as? JsonArray)?.map { (it as JsonPrimitive).content }

    @Test fun `the catalog is the desktop's`() {
        assertEquals((fixture["staleDays"] as JsonPrimitive).intOrNull, ClaudePlan.STALE_DAYS)
        val rules = fixture["rules"]!!.jsonArray.map { it.jsonObject }
        assertEquals(rules.size, ClaudePlan.rules.size)
        rules.zip(ClaudePlan.rules).forEach { (want, got) ->
            assertEquals(want.s("family"), got.family)
            assertEquals(want.strings("models"), got.models)
            assertEquals(want.strings("plans"), got.plans)
            assertEquals(want.s("access"), got.access.wire)
            assertEquals((want["capPercent"] as? JsonPrimitive)?.intOrNull, got.capPercent)
            assertEquals(want.s("from"), got.from)
            assertEquals(want.s("until"), got.until)
            assertEquals(want.s("source"), got.source)
            assertEquals(want.s("reviewedAt"), got.reviewedAt)
        }
    }

    @Test fun `every case matches`() {
        val cases = fixture["cases"]!!.jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 15)
        cases.forEach { c ->
            val name = c.s("name")
            val model = c.s("modelId")!!
            val now = ClaudePlan.epochMs(c.s("now")!!)!!
            val limits = ProviderLimits.from(c["limits"]?.takeIf { it !is JsonNull })
            assertEquals(name, c.s("access"), ClaudePlan.note(model, c.s("plan"), now)?.access)
            assertEquals(name, c.s("notice"), ClaudePlan.notice(model, c.s("plan"), limits, now)?.kind)
            assertEquals(name, (c["needsCredits"] as JsonPrimitive).booleanOrNull, limits?.needsCredits(model) ?: false)
            assertEquals(name, c.s("row"), ClaudePlan.rowState(model, c.s("plan"), limits, now).name)
        }
    }

    @Test fun `a notice carries what its words need`() {
        val now = ClaudePlan.epochMs("2026-11-20T00:00:00Z")!!
        assertEquals(ClaudePlanNotice.PlanOnCredits("Fable", "Pro"), ClaudePlan.notice("claude-fable-5-2", " Pro ", null, now))
        val warm = ProviderLimits(null, listOf(ProviderLimits.Window("weekly-fable", "This week (Fable)", 85.4, 0, "warning", "model", "fable")), null)
        assertEquals(ClaudePlanNotice.NearLimit("Fable", 85), ClaudePlan.notice("claude-fable-5-2", "max", warm, now))
        assertEquals(
            ClaudePlanNote.Included(ClaudePlan.epochMs("2026-11-17T07:59:59Z")),
            ClaudePlan.note("claude-fable-5-2", "pro", ClaudePlan.epochMs("2026-11-12T12:00:00Z")!!),
        )
        assertEquals(ClaudePlanNote.Capped(50), ClaudePlan.note("claude-fable-5-2", "max", now))
    }

    @Test fun `a family needs a claude prefix`() {
        assertEquals("fable", ClaudePlan.ruledFamily("us.anthropic.claude-fable-5-2"))
        assertEquals("fable", ClaudePlan.ruledFamily("anthropic/claude-fable-5-2"))
        assertNull(ClaudePlan.ruledFamily("xclaude-fable-5"))
        assertNull(ClaudePlan.ruledFamily("claude-fables"))
        assertNull(ClaudePlan.ruledFamily("claude-opus-5-5"))
    }
}
