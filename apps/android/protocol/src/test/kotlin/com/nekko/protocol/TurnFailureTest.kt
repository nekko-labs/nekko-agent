package com.nekko.protocol

import java.time.ZoneOffset
import java.time.ZonedDateTime
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Why a reply stopped, and when a limit resets (the twin of packages/shared/src/limit-reset.test.ts and the iPhone's TurnFailureTests). */
class TurnFailureTest {
    /** 2026-11-15 10:00 in Tokyo (01:00 UTC). */
    private val now = utc(2026, 11, 15, 1)

    private fun utc(y: Int, mo: Int, d: Int, h: Int = 0, mi: Int = 0) = ZonedDateTime.of(y, mo, d, h, mi, 0, 0, ZoneOffset.UTC).toInstant().toEpochMilli()

    @Test fun `knows a spent limit`() {
        for (m in listOf(
            "You've hit your usage limit.", "You've hit your session limit · resets 3pm (Asia/Tokyo)", "Claude AI usage limit reached|1763215200",
            "5-hour limit reached ∙ resets 3pm", "Weekly limit reached ∙ resets Nov 20, 10am", "429 Rate limit exceeded",
            "You've hit your 5-hour limit · resets 7:50pm (Asia/Tokyo) · out of usage credits",
        )) assertTrue(m, UsageLimit.isLimit(m))
        for (m in listOf("openai 400: This model's maximum context length is 8192 tokens", "The reply hit the output limit (max_tokens).", "terminated")) {
            assertFalse(m, UsageLimit.isLimit(m))
        }
    }

    @Test fun `reads the reset in the message`() {
        fun at(m: String, n: Long = now) = UsageLimit.resetTime(m, n)
        assertEquals(1_763_215_200_000, at("Claude AI usage limit reached|1763215200"))
        assertEquals(1_763_215_200_000, at("usage limit reached|1763215200000"))
        assertEquals(utc(2026, 11, 15, 6), at("You've hit your session limit · resets 3pm (Asia/Tokyo)"))
        assertEquals(utc(2026, 11, 16, 0, 30), at("limit reached ∙ resets 7:30pm (America/New_York)"))
        assertEquals(utc(2026, 11, 16), at("Session limit reached ∙ resets 9am (Asia/Tokyo)"))
        assertEquals(utc(2026, 11, 20, 1), at("Weekly limit reached ∙ resets Nov 20, 10am (Asia/Tokyo)"))
        assertEquals(utc(2027, 1, 2, 10), at("Weekly limit reached ∙ resets Jan 2 at 10am (UTC)", utc(2026, 12, 30)))
        assertEquals(now + 135 * 60_000, at("Rate limit reached, resets in 2h 15m"))
        assertEquals(now + 40 * 60_000, at("resets in 40 minutes"))
        assertNull(at("resets 3 times"))
        assertNull(at("You've hit your usage limit."))
        // An unknown zone reads as the phone's own; an impossible day must not throw.
        assertEquals(utc(2026, 11, 15, 15), UsageLimit.resetTime("resets 3pm (Mars/Base)", now, ZoneOffset.UTC))
        assertEquals(utc(2026, 12, 1, 10), UsageLimit.resetTime("resets Nov 31, 10am", now, ZoneOffset.UTC))
    }

    @Test fun `falls back to the spent windows`() {
        fun window(id: String, used: Int, status: String, at: Long) = """{"id":"$id","label":"$id","scope":"session","usedPercent":$used,"status":"$status","resetAt":$at}"""
        val l = ProviderLimits.from(Json.parseToJsonElement(
            """{"providerId":"p","windows":[${window("a", 100, "rate_limited", now + 3_600_000)},${window("b", 40, "allowed", now + 9_000_000)},${window("c", 100, "allowed", now + 7_200_000)}]}""",
        ))
        assertEquals(3, l?.windows?.size)
        assertEquals(now + 7_200_000, UsageLimit.resetAt("You've hit your usage limit.", l, now))
        assertEquals(utc(2026, 11, 15, 6), UsageLimit.resetAt("Session limit reached ∙ resets 3pm (Asia/Tokyo)", l, now))
        assertNull(UsageLimit.resetAt("terminated", l, now))
        assertNull(UsageLimit.resetAt("You've hit your usage limit.", null, now))
    }

    private fun session(extra: String = "", last: String = """{"id":"a1","role":"assistant","content":"Half"}""", prompt: String = "Go") =
        Session.from(Json.parseToJsonElement("""{"id":"s","title":"T","messages":[{"id":"u1","role":"user","content":"$prompt"}${if (last.isEmpty()) "" else ",$last"}]$extra}"""))!!

    private fun failure(message: String, after: String = "a1") = ""","turnFailure":{"message":"$message","afterMessageId":"$after"}"""

    @Test fun `a limit says when it resets, and that it has`() {
        val said = failure("You've hit your 5-hour limit · resets 7:50pm (Asia/Tokyo)")
        assertEquals(StoppedReply(StoppedReply.Kind.LIMIT, "You've hit your 5-hour limit · resets 7:50pm (Asia/Tokyo)", resetAt = utc(2026, 11, 15, 10, 50)), session(said).stoppedReply(now = now))
        // Said at 10:00 Tokyo; opened at 20:30, after the 19:50 it named.
        val s = session(said, """{"id":"a1","role":"assistant","content":"Half","createdAt":$now}""")
        assertEquals(true, s.stoppedReply(now = utc(2026, 11, 15, 11, 30))?.hasReset)
        assertEquals(false, s.stoppedReply(now = now + 60_000)?.hasReset)
    }

    @Test fun `the kinds of stop`() {
        assertEquals(StoppedReply.Kind.FAILED, session(failure("terminated")).stoppedReply(now = now)?.kind)
        assertEquals(StoppedReply(StoppedReply.Kind.PAUSED), session(failure("Stopped")).stoppedReply(now = now))
        assertEquals(true, session(failure("Stopped", "u1"), last = "").stoppedReply(now = now)?.nothingWritten)
        val cut = """{"id":"a1","role":"assistant","content":"Half","interrupted":true}"""
        assertEquals(StoppedReply.Kind.INTERRUPTED, session(last = cut).stoppedReply(now = now)?.kind)
        assertNull("dismissed on the computer", session(""","turnFailure":null""", cut).stoppedReply(now = now))
    }

    @Test fun `nothing to say once the chat moved on`() {
        assertNull(session().stoppedReply(now = now))
        assertNull(session(failure("terminated", "u1")).stoppedReply(now = now))
        assertNull(session(failure("terminated") + ""","activeRun":{"startedAt":1}""").stoppedReply(now = now))
        assertNull(session(failure("terminated") + ""","chatType":"voice"""").stoppedReply(now = now))
    }

    @Test fun `the saved copy keeps the reason`() {
        for (s in listOf(session(failure("terminated")), session(""","turnFailure":null"""))) {
            val back = SavedTranscript.from(SavedTranscript(5, s).json())!!.session
            assertEquals(s.turnFailure to s.turnFailureDismissed, back.turnFailure to back.turnFailureDismissed)
        }
        val f = TurnFailure("terminated", "a1", 5)
        assertEquals(f, TurnFailure.from(f.json()))
        assertNull(TurnFailure.from(JsonNull))
    }

    @Test fun `a watch's wake-up is not the person's to edit`() {
        assertEquals("u1", session().promptToEdit?.id)
        assertNull(session(prompt = "[Agent watch w1]\\nThe PR merged").promptToEdit)
        assertEquals("u1", session(prompt = "[Agent watch w1] is broken").promptToEdit?.id)
    }

    // ---- Continue with changes ----

    private fun options(s: Session) = BegunTurns.options(s, "p", "m")
    private fun BegunTurns.changed(s: Session) = changed("s", s, options(s))
    private fun BegunTurns.read(s: Session, live: Boolean = true) = read("s", s, options(s), live)

    @Test fun `changes count from what the turn was sent with, even those made while it ran`() {
        val before = session()
        val after = session(""","effort":"high"""", prompt = "Next").let { it.copy(messages = it.messages.map { m -> m.copy(id = "2${m.id}") }) }
        val turns = BegunTurns()
        turns.sending("s", before, options(before))
        turns.read(before) // The computer hasn't listed the prompt yet.
        assertFalse(turns.changed(before))
        turns.read(after)
        assertTrue(turns.changed(after))
        assertFalse("changed back", turns.changed(after.copy(effort = null)))
        turns.resuming("s", after, options(after))
        assertFalse("continued with them", turns.changed(after))
    }

    @Test fun `a turn begun elsewhere counts from when it was first seen`() {
        val s = session()
        val turns = BegunTurns()
        turns.read(s, live = false)
        assertFalse("a finished chat has nothing to compare", turns.changed(s.copy(effort = "low")))
        turns.read(s)
        turns.read(s.copy(effort = "low"))
        assertTrue(turns.changed(s.copy(effort = "low")))
        assertFalse(turns.changed(s))
    }

    @Test fun `unset, off, empty and list order are not changes`() {
        val s = session(""","offline":false,"disabledTools":["a","b"]""")
        val turns = BegunTurns()
        turns.read(s)
        assertFalse(turns.changed(session(""","disabledTools":["b","a"],"disabledMcpServers":[],"allowedMcpTools":["mcp__x__y"]""")))
        assertTrue(turns.changed(session(""","offline":true,"disabledTools":["a","b"]""")))
    }
}
