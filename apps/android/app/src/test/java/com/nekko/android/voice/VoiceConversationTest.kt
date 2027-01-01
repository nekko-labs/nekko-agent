package com.nekko.android.voice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

@OptIn(ExperimentalCoroutinesApi::class)
class VoiceConversationTest {
    private class Late<T> {
        lateinit var continuation: Continuation<T>
        suspend fun await(): T = suspendCoroutine { continuation = it }
        fun complete(value: T) = continuation.resume(value)
    }

    /** Audio by hand: each listen takes the next words sent, each reading ends when told or hushed. */
    private inner class Hands(val overlaps: Boolean = true, val answer: suspend (String) -> String = { "One two three four five six." }) {
        val said = Channel<String>(Channel.UNLIMITED)
        val sent = mutableListOf<String>()
        val read = mutableListOf<String>()
        var reading: CompletableDeferred<Unit>? = null
        var listens = 0
        var open = false
        var stops = 0
        val io = VoiceConversation.IO(
            capture = { listens++; open = true; try { said.receive() } finally { open = false } },
            respond = { sent += it; answer(it) },
            speak = { read += it; if (!overlaps) assertFalse("the microphone closes before a reply is read", open); CompletableDeferred<Unit>().also { d -> reading = d }.await() },
            stopAudio = { stops++; reading?.complete(Unit) },
            hush = { reading?.complete(Unit) },
            overlaps = { overlaps },
        )
    }

    @Test fun `the microphone stays on through thinking and speaking`() = runTest {
        val reply = CompletableDeferred<String>()
        val h = Hands { reply.await() }
        val c = VoiceConversation(backgroundScope)
        assertFalse(c.state.value.active)
        c.start(h.io); runCurrent()
        assertTrue(h.open); assertTrue(c.state.value.hearing)
        h.said.trySend("  Hello  "); runCurrent()
        assertEquals(VoiceConversation.Phase.WAITING, c.state.value.phase); assertTrue(h.open)
        reply.complete("**Hello** [world](https://example.org)"); runCurrent()
        assertEquals(VoiceConversation.Phase.SPEAKING, c.state.value.phase); assertTrue(h.open)
        assertEquals(listOf("Hello"), h.sent); assertEquals(listOf("Hello world"), h.read)
        h.reading!!.complete(Unit); runCurrent()
        assertEquals(VoiceConversation.Phase.LISTENING, c.state.value.phase)
        c.stop(); runCurrent()
        assertFalse(c.state.value.active); assertEquals(1, h.stops); assertFalse(h.open)
    }

    @Test fun `talking over a reply stops it, and those words are the next message`() = runTest {
        val h = Hands(); val c = VoiceConversation(backgroundScope)
        c.start(h.io); h.said.trySend("What is ready?"); runCurrent()
        c.speaking(7)
        c.hearing("Wait")
        assertEquals(VoiceConversation.Phase.LISTENING, c.state.value.phase); assertEquals("Wait", c.state.value.live)
        assertTrue(h.reading!!.isCompleted)
        h.said.trySend("Wait, start with Android"); runCurrent()
        assertEquals(listOf("What is ready?", "Wait, start with Android"), h.sent)
        c.stop()
    }

    @Test fun `Nekko's own words back through the microphone stop nothing and are not sent`() = runTest {
        val h = Hands(); val c = VoiceConversation(backgroundScope)
        c.start(h.io); h.said.trySend("Count"); runCurrent()
        c.speaking(13)
        c.hearing("two three"); runCurrent()
        assertEquals(VoiceConversation.Phase.SPEAKING, c.state.value.phase); assertEquals("", c.state.value.live)
        h.said.trySend("Two, three"); runCurrent()
        assertEquals(listOf("Count"), h.sent); assertEquals(VoiceConversation.Phase.SPEAKING, c.state.value.phase)
        // The same word in the person's own turn is an answer.
        h.reading!!.complete(Unit); runCurrent(); advanceTimeBy(VoiceConversation.RELISTEN_MS + 1); runCurrent()
        c.hearing("two"); h.said.trySend("Two"); runCurrent()
        assertEquals(listOf("Count", "Two"), h.sent)
        c.stop()
    }

    @Test fun `words said while it works wait for the reply, which is then not read over them`() = runTest {
        val replies = Channel<String>(Channel.UNLIMITED)
        val h = Hands { replies.receive() }; val c = VoiceConversation(backgroundScope)
        c.start(h.io); h.said.trySend("Fix the build"); runCurrent()
        h.said.trySend("and run the tests"); runCurrent()
        assertEquals("and run the tests", c.state.value.next)
        replies.trySend("Fixed."); runCurrent()
        assertEquals(listOf("Fix the build", "and run the tests"), h.sent); assertTrue(h.read.isEmpty())
        c.stop()
    }

    @Test fun `a reply does not start over someone who is talking`() = runTest {
        val reply = CompletableDeferred<String>()
        val h = Hands { reply.await() }; val c = VoiceConversation(backgroundScope)
        c.start(h.io); h.said.trySend("Hi"); runCurrent()
        c.hearing("and also"); reply.complete("Done."); runCurrent()
        assertTrue(h.read.isEmpty())
        h.said.trySend(""); runCurrent()
        assertEquals("it was a noise after all", listOf("Done."), h.read)
        c.stop()
    }

    @Test fun `pause turns the microphone off and the reply goes on from the word it stopped in`() = runTest {
        val h = Hands(); val c = VoiceConversation(backgroundScope)
        c.start(h.io); h.said.trySend("Count"); runCurrent()
        c.speaking(10); c.pause(); runCurrent()
        assertTrue(c.state.value.paused); assertFalse(h.open); assertFalse(c.state.value.hearing)
        assertEquals(1, h.read.size)
        c.resume(); runCurrent()
        assertEquals("three four five six.", h.read.last()); assertTrue(h.open)
        assertEquals(VoiceConversation.Phase.SPEAKING, c.state.value.phase)
        c.stop()
    }

    @Test fun `an approval is waited for with the microphone closed, then the turn goes on`() = runTest {
        val reply = CompletableDeferred<String>()
        val h = Hands { reply.await() }; val c = VoiceConversation(backgroundScope)
        c.start(h.io); h.said.trySend("Push it"); runCurrent()
        c.asking(true); runCurrent()
        assertFalse(h.open); assertTrue(c.state.value.active)
        c.hearing("yes"); assertEquals("", c.state.value.live)
        c.asking(false); reply.complete("Pushed."); runCurrent()
        assertTrue(h.open); assertEquals(listOf("Pushed."), h.read); assertEquals(listOf("Push it"), h.sent)
        c.stop()
    }

    @Test fun `a phone that cannot hear over its own voice closes the microphone while it reads`() = runTest {
        val h = Hands(overlaps = false); val c = VoiceConversation(backgroundScope)
        c.start(h.io); h.said.trySend("Hi"); runCurrent()
        assertEquals(VoiceConversation.Phase.SPEAKING, c.state.value.phase); assertEquals(1, h.read.size)
        assertFalse(h.open); assertFalse("no glow with the microphone off", c.state.value.hearing)
        h.reading!!.complete(Unit); runCurrent()
        assertTrue(h.open)
        c.stop()
    }

    @Test fun `duplicate start and stop before dispatch never opens microphone`() = runTest {
        var captures = 0
        var stops = 0
        val c = VoiceConversation(backgroundScope)
        val io = VoiceConversation.IO({ if (captures++ == 0) "hi" else CompletableDeferred<String>().await() }, { "answer" }, {}, { stops++ })
        c.start(io); c.start(io); c.stop(); runCurrent()
        assertEquals(0, captures)
        assertEquals(1, stops)
        assertFalse(c.state.value.active)
    }

    @Test fun `late capture after stop cannot send or stop a newer run`() = runTest {
        val late = Late<String>()
        var sends = 0
        var stops = 0
        val c = VoiceConversation(backgroundScope)
        c.start(VoiceConversation.IO({ late.await() }, { sends++; "answer" }, {}, { stops++ }))
        runCurrent(); c.stop()
        c.start(VoiceConversation.IO({ CompletableDeferred<String>().await() }, { sends++; "answer" }, {}, { stops++ }))
        runCurrent(); late.complete("stale"); runCurrent()
        assertEquals(0, sends)
        assertEquals(1, stops)
        assertTrue(c.state.value.active)
        assertEquals("", c.state.value.heard)
        c.stop()
    }

    @Test fun `late response after safety exit cannot speak or listen again`() = runTest {
        val response = Late<String>()
        var captures = 0
        var speaks = 0
        val c = VoiceConversation(backgroundScope)
        c.start(VoiceConversation.IO({ if (captures++ == 0) "hi" else CompletableDeferred<String>().await() }, { response.await() }, { speaks++ }, {}))
        runCurrent(); assertEquals(VoiceConversation.Phase.WAITING, c.state.value.phase)
        val before = captures
        c.safetyChanged(false); response.complete("stale"); runCurrent()
        assertEquals(0, speaks); assertEquals(before, captures)
        c.safetyChanged(true); runCurrent()
        assertFalse(c.state.value.active)
    }

    @Test fun `late playback completion cannot restart microphone`() = runTest {
        val speech = Late<Unit>()
        var captures = 0
        val c = VoiceConversation(backgroundScope)
        c.start(VoiceConversation.IO({ if (captures++ == 0) "hi" else CompletableDeferred<String>().await() }, { "reply" }, { speech.await() }, {}))
        runCurrent(); val before = captures
        c.stop(); speech.complete(Unit); runCurrent()
        assertEquals(before, captures)
        assertFalse(c.state.value.active)
    }

    @Test fun `authorization is rechecked after noncooperative capture`() = runTest {
        val captured = Late<String>()
        var allowed = true
        var sends = 0
        val c = VoiceConversation(backgroundScope)
        c.start(VoiceConversation.IO({ captured.await() }, { sends++; "reply" }, {}, {}, { allowed }))
        runCurrent(); allowed = false; captured.complete("hi"); runCurrent()
        assertEquals(0, sends)
        assertFalse(c.state.value.active)
        assertNotNull(c.state.value.error)
    }

    @Test fun `silence is asked again without sending, and a transport error stops rather than retries`() = runTest {
        var sends = 0
        var speaks = 0
        val c = VoiceConversation(backgroundScope)
        c.start(VoiceConversation.IO({ "  " }, { sends++; "reply" }, { speaks++ }, {})); runCurrent()
        advanceTimeBy(VoiceConversation.RELISTEN_MS * 4)
        assertEquals(0, sends); assertNull(c.state.value.error); assertTrue(c.state.value.active)
        c.stop()
        var asked = false
        c.start(VoiceConversation.IO({ if (!asked) { asked = true; "hi" } else CompletableDeferred<String>().await() }, { sends++; error("Disconnected") }, { speaks++ }, {})); runCurrent()
        assertEquals(1, sends); assertEquals(0, speaks)
        assertEquals("Disconnected", c.state.value.error)
        assertFalse(c.state.value.active)
    }

    @Test fun `a finished turn with nothing to say listens again`() = runTest {
        var captures = 0
        val c = VoiceConversation(backgroundScope)
        c.start(VoiceConversation.IO({ if (captures++ == 0) "hi" else CompletableDeferred<String>().await() }, { "  " }, { fail("must not speak") }, {})); runCurrent()
        advanceTimeBy(VoiceConversation.RELISTEN_MS + 1); runCurrent()
        assertEquals(2, captures); assertNull(c.state.value.error)
        assertTrue(c.state.value.active); assertEquals(VoiceConversation.Phase.LISTENING, c.state.value.phase)
    }

    @Test fun `a capture timeout listens again and scope disposal stops audio`() = runTest {
        var stops = 0
        var captures = 0
        val c = VoiceConversation(backgroundScope)
        c.start(VoiceConversation.IO({ captures++; CompletableDeferred<String>().await() }, { "reply" }, {}, { stops++ }))
        runCurrent(); advanceTimeBy(VoiceConversation.CAPTURE_TIMEOUT_MS + VoiceConversation.RELISTEN_MS + 1); runCurrent()
        assertTrue(c.state.value.active); assertNull(c.state.value.error); assertEquals(2, captures); assertEquals(0, stops)
        c.stop(); assertEquals(1, stops)
        val owner = CoroutineScope(coroutineContext + Job())
        val owned = VoiceConversation(owner)
        owned.start(VoiceConversation.IO({ CompletableDeferred<String>().await() }, { "reply" }, {}, { stops++ }))
        runCurrent(); owner.cancel(); runCurrent()
        assertEquals(2, stops); assertFalse(owned.state.value.active)
    }

    @Test fun `disallowed initial state never invokes hardware`() = runTest {
        val c = VoiceConversation(backgroundScope)
        c.start(VoiceConversation.IO({ fail("capture"); "" }, { "" }, {}, {}, { false }))
        runCurrent(); assertFalse(c.state.value.active); assertNotNull(c.state.value.error)
    }

    @Test fun `silence does not end the conversation and the level follows the person`() = runTest {
        var captures = 0
        val c = VoiceConversation(backgroundScope)
        c.start(VoiceConversation.IO(
            capture = { if (++captures < 3) "" else CompletableDeferred<String>().await() },
            respond = { "answer" }, speak = {}, stopAudio = {},
        ))
        runCurrent(); advanceTimeBy(VoiceConversation.RELISTEN_MS * 3)
        assertEquals(3, captures)
        assertTrue(c.state.value.active)
        assertNull(c.state.value.error)
        c.level(0.6f); assertEquals(0.6f, c.state.value.level, 0f)
        c.stop()
        c.level(0.9f); assertEquals(0.6f, c.state.value.level, 0f)
    }

}
