package com.nekko.protocol

import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull

/** The composer's context ring and breakdown, as the desktop's `ContextGauge` (ChatMetrics.tsx) works them out. */
class ContextGaugeTest {
    private val usage = ContextUsage(12_400 - 1_200, 128_000, listOf("system" to 7_200L, "guideline" to 2_800L, "memory" to 1_200L))

    @Test fun `tone turns amber at 60 percent and red at 85, as the desktop's fillTone`() {
        fun tone(used: Long) = ContextGauge.of(ContextUsage(used, 100_000))!!.tone
        assertEquals(MonitorTone.OK, tone(59_999))
        assertEquals(MonitorTone.WARN, tone(60_000))
        assertEquals(MonitorTone.WARN, tone(84_999))
        assertEquals(MonitorTone.HOT, tone(85_000))
        assertEquals(MonitorTone.OK, ContextGauge.of(ContextUsage(5_000, null))!!.tone)
    }

    @Test fun `count is the desktop's, with a tilde before a guessed window`() {
        assertEquals("12k / 200k", ContextGauge.of(usage, catalogWindow = 200_000, draftTokens = 1_200)!!.count)
        assertEquals("12k / ~128k", ContextGauge.of(usage, draftTokens = 1_200)!!.count)
        assertEquals("5.0k", ContextGauge.of(ContextUsage(5_000, null))!!.count)
        assertEquals("950", ContextGauge.tokens(950))
        assertEquals("1.5k", ContextGauge.tokens(1_500))
        assertEquals("128k", ContextGauge.tokens(128_400))
        assertEquals("1M", ContextGauge.tokens(1_000_000))
        assertEquals("1.2M", ContextGauge.tokens(1_200_000))
    }

    @Test fun `breakdown rows biggest first, with the draft, the reply, free space and total`() {
        val g = ContextGauge.of(usage, catalogWindow = 200_000, draftTokens = 1_200, liveTokens = 300)!!
        assertEquals(listOf("system", "guideline", "memory", "draft", "reply"), g.rows.map { it.source })
        assertEquals(12_700L, g.used)
        assertEquals(187_300L, g.free)
        assertEquals("3.6", ContextGauge.share(g.rows[0].percent!!))
        assertEquals("<0.1", ContextGauge.share(0.05))
        assertEquals(93.65, g.freePercent!!, 0.001)
        assertEquals(ContextGauge.Provenance.CATALOG, g.provenance)
        assertEquals(ContextGauge.Provenance.GUESSED, ContextGauge.of(usage)!!.provenance)
    }

    @Test fun `free space never goes below zero and the percent stops at 100`() {
        val g = ContextGauge.of(ContextUsage(150_000, 100_000))!!
        assertEquals(0L, g.free)
        assertEquals(100.0, g.percent)
    }

    @Test fun `Claude Code's report replaces the estimate as one row`() {
        val g = ContextGauge.of(usage, ContextGauge.Reported(42_000, 200_000), catalogWindow = 1_000_000)!!
        assertEquals(listOf("claude-code"), g.rows.map { it.source })
        assertEquals(200_000L, g.window)
        assertEquals("42k / 200k", g.count)
        assertEquals(ContextGauge.Provenance.CLAUDE_CODE, g.provenance)
        val guessed = ContextGauge.of(null, ContextGauge.Reported(42_000, null))!!
        assertEquals(ContextGauge.Provenance.CLAUDE_CODE_GUESSED_WINDOW, guessed.provenance)
        assertNull(guessed.window)
        assertNull(ContextGauge.of(null))
    }

    @Test fun `draft tokens are the desktop's estimate`() {
        assertEquals(0L, ContextGauge.draftTokens("   "))
        assertEquals(1L, ContextGauge.draftTokens("hi"))
        assertEquals(4L, ContextGauge.draftTokens("Fix the login"))
    }

    @Test fun `a session carries Claude Code's report only for its current model`() {
        fun session(reportModel: String) = Session.from(WireJson.parseToJsonElement(
            """{"id":"s","modelId":"opus","messages":[],"claudeCodeContext":{"used":42000,"window":200000,"modelId":"$reportModel"}}""",
        ))!!
        assertEquals(ContextGauge.Reported(42_000, 200_000), session("opus").claudeCodeContext)
        assertNull(session("sonnet").claudeCodeContext)
    }
}
