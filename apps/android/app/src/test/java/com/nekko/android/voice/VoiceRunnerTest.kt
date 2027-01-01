package com.nekko.android.voice

import com.nekko.protocol.Interpret
import com.nekko.protocol.VoiceCommand
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VoiceRunnerTest {
    private open class Host : VoiceRunner.Host {
        override var text = ""
        var safe = true
        val events = mutableListOf<String>()
        var availableChats = emptyList<VoiceRunner.Chat>()
        var facts = VoiceRunner.ShipFacts()
        override fun allowed() = safe
        override suspend fun send(): Boolean { events += "send:$text"; text = ""; return true }
        override fun toast(text: String) { events += "toast:$text" }
        override fun open(id: String) { events += "open:$id" }
        override fun park(text: String) { events += "park:$text" }
        override fun newChat() { events += "new" }
        override fun openSettings() { events += "settings" }
        override fun chats() = availableChats
        override fun status() = "Working"
        override suspend fun archive() { events += "archive" }
        override suspend fun ship() = facts
        override suspend fun merge(pr: VoiceRunner.PullRequest): String? { events += "merge:${pr.id}"; return null }
        override suspend fun answer(questionId: String, text: String) { events += "answer:$questionId:$text" }
        var saved = listOf<VoiceCommand>()
        var last = ""
        var language = "en"
        var pair: Interpret? = null
        override fun commands() = saved
        override fun lastWords() = text.ifBlank { last }
        override suspend fun saveCommand(command: VoiceCommand) { saved = saved.filter { it.id != command.id } + command; events += "save:${command.say}" }
        override fun spokenLanguage() = language
        override suspend fun translate(pair: Interpret?) { this.pair = pair; events += "translate:${pair?.a}-${pair?.b}" }
    }

    @Test fun `a new command asks, confirms, and saves only after a yes`() = runTest {
        val h = Host(); h.text = "Write the release notes, a comma list"; val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko, add a new command for this")
        assertTrue(r.pending.value!!.asking)
        assertTrue(h.events.last().startsWith("toast:What do you want to say for"))
        // The answer is words, whatever they sound like: "send it" is taken, so it asks again.
        r.hear("send it")
        assertTrue(r.pending.value!!.asking); assertTrue(h.saved.isEmpty())
        assertEquals("Write the release notes, a comma list", h.text)
        r.hear("Ship notes")
        assertFalse(r.pending.value!!.asking); assertTrue(r.pending.value!!.confirm)
        assertTrue(h.saved.isEmpty())
        r.hear("Nekko, yes")
        assertEquals(listOf("ship notes" to "Write the release notes, a comma list"), h.saved.map { it.say to it.text })
        assertNull(r.pending.value)
    }
    @Test fun `a command said with its phrase skips the question, and no leaves nothing saved`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko, add a command called standup that says post the standup")
        assertTrue(r.pending.value!!.confirm)
        r.hear("Nekko, no")
        assertTrue(h.saved.isEmpty()); assertNull(r.pending.value)
    }
    @Test fun `an empty box falls back to the last message and a nothing-to-save says so`() = runTest {
        val h = Host(); h.last = "Summarize yesterday"; val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko, add a new command for this")
        assertTrue(h.events.last().contains("Summarize yesterday"))
        val none = Host(); val q = VoiceRunner(backgroundScope, none)
        q.hear("Nekko, add a new command for this")
        assertNull(q.pending.value); assertTrue(none.events.last().startsWith("toast:Write what it should send"))
    }
    @Test fun `a saved command types its text as written and sends it`() = runTest {
        val h = Host(); h.saved = listOf(VoiceCommand("c1", "ship notes", "Write a comma separated list.")); val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko, ship notes")
        assertTrue(h.events.contains("send:Write a comma separated list."))
    }
    @Test fun `translate and stop translating go to the chat`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko, translate Japanese to English"); assertEquals(Interpret("ja", "en"), h.pair)
        r.hear("Nekko, stop translating"); assertNull(h.pair)
        r.hear("Nekko, translate to French"); assertEquals(Interpret("en", "fr"), h.pair)
        h.language = "fr"; r.hear("Nekko, translate to French")
        assertTrue(h.events.last().startsWith("toast:Name both languages"))
    }

    @Test fun `plain words never execute a command and addressed send is ordered`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        r.hear("send it"); assertEquals("send it", h.text)
        r.hear("Nekko send it")
        assertTrue(h.events.contains("send:send it")); assertEquals("", h.text)
        r.hear("Nekko delete everything")
        assertEquals("Nekko delete everything", h.text)
    }
    @Test fun `multiple sentences type then send then type in order`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        r.hear("Build it. Nekko. Send it. Another thought.")
        assertTrue(h.events.contains("send:Build it."))
        assertEquals("Another thought.", h.text)
    }
    @Test fun `erase does not delete user edits and clear explicitly empties draft`() = runTest {
        val h = Host(); h.text = "typed"
        val r = VoiceRunner(backgroundScope, h)
        r.hear("spoken"); r.hear("Nekko erase that")
        assertEquals("typed", h.text)
        r.hear("new words"); h.text += " manually edited"
        r.hear("Nekko erase that"); assertEquals("typed new words manually edited", h.text)
        r.hear("Nekko clear"); assertEquals("", h.text)
    }
    @Test fun `spoken edits change the draft and put it back undoes the last one`() = runTest {
        val h = Host(); h.text = "Fix the login bug"
        val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko, delete the last two words"); assertEquals("Fix the", h.text)
        r.hear("Nekko, put it back"); assertEquals("Fix the login bug", h.text)
        r.hear("Nekko, change login to signup"); assertEquals("Fix the signup bug", h.text)
        r.hear("Nekko, clear it"); r.hear("Nekko, put it back"); assertEquals("Fix the signup bug", h.text)
        h.text = "typed since"; r.hear("Nekko, put it back"); assertEquals("typed since", h.text)
        assertTrue(h.events.contains("toast:Nothing to put back"))
    }
    @Test fun `wake carry expires and abort drops it`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h, { testScheduler.currentTime })
        r.hear("Neko."); r.hear("send it")
        assertTrue(h.events.contains("toast:Nothing to send"))
        r.hear("Nekko"); advanceTimeBy(5001); r.hear("send it")
        assertEquals("send it", h.text)
        r.hear("Nekko"); r.abort(); r.hear("clear it")
        assertEquals("send it clear it", h.text)
    }
    @Test fun `completion requires confirmation consumed exactly once and held prompts survive next hold`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        r.started(); r.hear("Nekko complete this session")
        val pending = r.pending.value!!
        assertFalse(h.events.contains("archive"))
        r.stopped(afterHold = true); r.started()
        r.answer(VoiceIntent.Yes, pending.id); r.answer(VoiceIntent.Yes, pending.id)
        assertEquals(1, h.events.count { it == "archive" }); assertNull(r.pending.value)
    }
    @Test fun `expired cancelled replaced and stale button confirmations cannot run`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h, { testScheduler.currentTime })
        r.hear("Nekko complete this session"); val old = r.pending.value!!.id
        r.hear("Nekko no"); r.answer(VoiceIntent.Yes, old)
        r.hear("Nekko complete this session"); val second = r.pending.value!!.id
        r.answer(VoiceIntent.Yes, old); assertEquals(second, r.pending.value!!.id)
        advanceTimeBy(60_001); runCurrent()
        assertNull(r.pending.value)
        r.hear("Nekko yes"); assertFalse(h.events.contains("archive"))
    }
    @Test fun `lock invalidates pending commands and normal continuous stop clears pending`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko complete this session"); r.abort(); r.hear("Nekko yes")
        assertFalse(h.events.contains("archive"))
        r.hear("Nekko complete this session"); r.stopped()
        assertNull(r.pending.value)
    }
    @Test fun `navigation parks remaining words and never sends into another chat`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko start new chat. hello there. Nekko send it.")
        assertTrue(h.events.contains("new")); assertTrue(h.events.contains("park:hello there."))
        assertFalse(h.events.any { it.startsWith("send:") })
        r.park(); r.hear("Nekko send it")
        assertTrue(h.events.contains("park:Nekko send it"))
    }
    @Test fun `settings works but desktop navigation is explicitly unsupported`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko open settings"); assertTrue(h.events.contains("settings"))
        r.hear("Nekko go to desktop two")
        assertEquals(VoiceRunner.COMPUTER_ONLY, r.notice.value)
        assertEquals("", h.text)
    }
    @Test fun `chat lookup picks a single match offers three and preserves unmatched words`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        h.availableChats = listOf(VoiceRunner.Chat("1", "Billing"))
        r.hear("Nekko open billing"); assertTrue(h.events.contains("open:1"))
        h.availableChats += VoiceRunner.Chat("2", "Billing fix")
        r.hear("Nekko open billing"); assertFalse(r.pending.value!!.confirm)
        r.hear("Nekko the second one"); assertTrue(h.events.contains("open:2"))
        r.hear("Nekko open unknown topic"); assertEquals("Nekko open unknown topic", h.text)
    }
    @Test fun `ship confirms real PR merge and separately offers waiting question`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        h.facts = VoiceRunner.ShipFacts(listOf(VoiceRunner.PullRequest("42", "#42")))
        r.hear("Nekko ship it"); assertTrue(r.pending.value!!.confirm)
        r.hear("Nekko yes"); assertTrue(h.events.contains("merge:42"))
        h.facts = h.facts.copy(questionId = "q")
        r.hear("Nekko ship it"); assertFalse(r.pending.value!!.confirm)
        r.hear("Nekko yes"); assertNotNull(r.pending.value)
        r.hear("Nekko second"); assertTrue(h.events.contains("answer:q:Go ahead and build it."))
        assertNull(r.pending.value)
    }
    @Test fun `ship while running does not send and ship without PR sends go ahead`() = runTest {
        val h = Host(); val r = VoiceRunner(backgroundScope, h)
        h.facts = VoiceRunner.ShipFacts(running = true)
        r.hear("Nekko ship it"); assertFalse(h.events.any { it.startsWith("send:") })
        h.facts = VoiceRunner.ShipFacts(); h.text = "My plan"
        r.hear("Nekko ship it"); assertTrue(h.events.contains("send:My plan. Go ahead and build it."))
    }
    @Test fun `abort during noncooperative send invalidates queued words and stale toast`() = runTest {
        val waiting = CompletableDeferred<Unit>()
        val h = object : Host() {
            override suspend fun send(): Boolean { events += "send"; waiting.await(); return true }
        }
        h.text = "first"
        val r = VoiceRunner(backgroundScope, h)
        val a = launch { r.hear("Nekko send it") }
        val b = launch { r.hear("stale words") }
        runCurrent(); r.abort(); waiting.complete(Unit); runCurrent()
        a.join(); b.join()
        assertEquals("first", h.text)
        assertFalse(h.events.contains("toast:Sent"))
        r.hear("fresh words"); assertEquals("first fresh words", h.text)
    }
    @Test fun `transport failures consume confirmation and remain visible`() = runTest {
        val h = object : Host() { override suspend fun archive() { error("No permission") } }
        val r = VoiceRunner(backgroundScope, h)
        r.hear("Nekko complete this session"); r.hear("Nekko yes")
        assertNull(r.pending.value); assertEquals("No permission", r.notice.value)
    }
}
