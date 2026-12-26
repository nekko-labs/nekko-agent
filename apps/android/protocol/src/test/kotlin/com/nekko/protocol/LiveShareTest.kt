package com.nekko.protocol

import java.io.File
import java.util.Base64
import java.util.concurrent.Executors
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The client half of a live room, against [StandInRoom]: the desktop's share-live.test.ts, for what the client decides. */
class LiveShareTest {
    private val room = StandInRoom()

    private inner class Person(scope: CoroutineScope, name: String, role: String = "editor", text: String = BASE, base: String = text, view: Boolean = false) {
        var up = true
        val events = mutableListOf<LiveEvent>()
        val live = LiveShare(
            ID, KEY, text, base, scope, room, retryMs = 5, batchMs = 1,
            connect = { r -> if (up) room.ticket(name, name, if (view) "viewer" else role, r) else throw java.io.IOException("offline") },
        ) { events += it }.also { it.start() }
        fun cut() { up = false; room.cut(live.peers.firstOrNull { it.id == live.me }?.person) }
        fun back() { up = true; live.retry() }
    }

    /** Runs [work] on one thread with everything in it, then ends it. */
    private fun together(work: suspend CoroutineScope.() -> Unit) = runBlocking {
        val scope = CoroutineScope(coroutineContext + Job())
        try { scope.work() } finally { scope.cancel() }
    }
    private suspend fun until(what: String, check: () -> Boolean) = try { withTimeout(5_000) { while (!check()) delay(2) } } catch (e: Exception) { throw AssertionError("never: $what", e) }
    private suspend fun inStep(vararg all: Person) = until("in step: ${all.map { it.live.text }}") { all.all { it.live.status == LiveStatus.LIVE && it.live.text == all[0].live.text && (!it.live.editor || it.live.settled) } }

    @Test fun `the protocol's sealed frames open here, and only where they belong`() {
        val v = Json.parseToJsonElement(File(System.getenv("NEKKO_REPO_ROOT") ?: "../../..", "scripts/fixtures/live-share-v1-vector.json").readText()).jsonObject
        fun JsonElement.s(k: String) = jsonObject.getValue(k).jsonPrimitive.content
        fun bytes(s: String): ByteArray = Base64.getUrlDecoder().decode(s)
        val cipher = LiveCipher(v.s("share"), v.s("key"))
        val lineage = bytes(v.getValue("doc").s("lineage"))
        for (k in listOf("doc", "edit")) {
            val f = v.getValue(k)
            assertArrayEquals(lineage + bytes(f.s("update")), cipher.open("doc", v.s("epoch"), f.s("data")))
            assertEquals(f.s("data"), cipher.seal("doc", v.s("epoch"), lineage + bytes(f.s("update")), bytes(f.s("nonce"))))
            assertNull("another kind", cipher.open("cursor", v.s("epoch"), f.s("data")))
            assertNull("another room", cipher.open("doc", "CBBBBBBBBBBBBBBBBBBBBB", f.s("data")))
            assertNull("a changed byte", cipher.open("doc", v.s("epoch"), f.s("data").replaceRange(30, 31, if (f.s("data")[30] == 'A') "B" else "A")))
        }
        assertEquals(v.getValue("cursor").s("plain"), String(cipher.open("cursor", v.s("epoch"), v.getValue("cursor").s("data"))!!))
        assertNull("another file", LiveCipher("BAAAAAAAAAAAAAAAAAAAAA", v.s("key")).open("doc", v.s("epoch"), v.getValue("doc").s("data")))
    }

    @Test fun `everyone sees each other's words and places, and Nekko Cloud sees none of it`() = together {
        val a = Person(this, "Ana")
        val b = Person(this, "Ben")
        val c = Person(this, "Cho", "viewer")
        inStep(a, b, c)
        a.live.edit("one\nSECRET two\nthree\n")
        b.live.edit("one\ntwo\nthree\nfour\n")
        inStep(a, b, c)
        assertEquals("one\nSECRET two\nthree\nfour\n", c.live.text)
        b.live.select(4, 10)
        until("Ben's place") { a.live.carets.any { it.peer.name == "Ben" && it.anchor == 4 && it.head == 10 } && c.live.carets.size == 1 }
        a.live.edit("zero\n" + a.live.text)
        inStep(a, b, c)
        assertEquals("it moves with the text", 9, c.live.carets.single().anchor)
        c.live.edit("a viewer types")
        assertEquals("nothing", a.live.text, c.live.text)
        val wire = room.wire.joinToString()
        for (word in listOf("SECRET", "two", KEY)) assertFalse(word in wire)
        assertTrue(a.live.isKeeper && !b.live.isKeeper)
    }

    @Test fun `undo takes back only my words, a pause at a time`() = together {
        val a = Person(this, "Ana")
        val b = Person(this, "Ben")
        inStep(a, b)
        a.live.edit("mine $BASE")
        inStep(a, b)
        b.live.edit(b.live.text + "theirs\n")
        inStep(a, b)
        assertFalse("nothing of Ben's to take back twice", a.live.canRedo)
        a.live.undo()
        inStep(a, b)
        assertEquals(BASE + "theirs\n", b.live.text)
        a.live.redo()
        inStep(a, b)
        assertEquals("mine ${BASE}theirs\n", b.live.text)
        assertFalse(b.live.canRedo)
    }

    @Test fun `typed while away is kept and sent on return`() = together {
        val a = Person(this, "Ana")
        val b = Person(this, "Ben")
        inStep(a, b)
        b.cut()
        until("away") { b.live.status == LiveStatus.OFFLINE }
        b.live.edit(BASE + "typed away\n")
        a.live.edit("first\n" + a.live.text)
        delay(20)
        assertEquals(BASE + "typed away\n", b.live.text)
        b.back()
        inStep(a, b)
        assertEquals("first\n${BASE}typed away\n", a.live.text)
    }

    /** The app runs all this on the main thread, where an answer is read the moment it is heard, even inside `open`. */
    @Test fun `an answer heard while the connection is still opening loses nothing`() {
        val executor = Executors.newSingleThreadExecutor()
        val home = executor.submit<Thread> { Thread.currentThread() }.get()
        val main = object : CoroutineDispatcher() {
            override fun isDispatchNeeded(context: CoroutineContext) = Thread.currentThread() !== home
            override fun dispatch(context: CoroutineContext, block: Runnable) = executor.execute(block)
        }
        try {
            runBlocking(main) {
                val scope = CoroutineScope(coroutineContext + Job())
                val a = Person(scope, "Ana")
                val b = Person(scope, "Ben")
                inStep(a, b)
                b.cut()
                b.live.edit(BASE + "typed away\n")
                delay(20)
                // Its own next try, which starts from a timer: `retry` would queue the answers behind it.
                b.up = true
                inStep(a, b)
                assertEquals(BASE + "typed away\n", a.live.text)
                scope.cancel()
            }
        } finally { executor.shutdownNow() }
    }

    @Test fun `a room that lost everything is filled again, once`() = together {
        val a = Person(this, "Ana")
        val b = Person(this, "Ben")
        inStep(a, b)
        a.live.edit(BASE + "a\n")
        inStep(a, b)
        room.restart()
        b.live.edit(b.live.text + "b\n")
        until("back") { a.live.status == LiveStatus.LIVE && b.live.status == LiveStatus.LIVE }
        inStep(a, b)
        assertEquals("${BASE}a\nb\n", a.live.text)
    }

    @Test fun `text with another history is merged, never doubled`() = together {
        val a = Person(this, "Ana", text = "ONE\ntwo\nthree\n", base = BASE)
        inStep(a)
        val b = Person(this, "Ben", text = "one\ntwo\nTHREE\n", base = BASE)
        inStep(a, b)
        assertEquals("ONE\ntwo\nTHREE\n", a.live.text)
        val c = Person(this, "Cho", text = "uno\ntwo\nthree\n", base = BASE)
        until("asked") { LiveEvent.Conflict in c.events }
        // Two empty rooms filled at once: one wins, and neither is doubled.
        room.restart()
        inStep(a, b, c)
        assertEquals(3, a.live.text.trim().lines().size)
    }

    @Test fun `losing Can edit stops typing at once, and words the room refused are not shown as saved`() = together {
        val a = Person(this, "Ana")
        val b = Person(this, "Ben")
        inStep(a, b)
        room.role("Ben", "viewer")
        until("told") { !b.live.editor }
        b.live.edit("late")
        assertEquals(BASE, b.live.text)
        room.cut("Ben", 4403)
        until("over") { b.live.ended == LiveEnd.DENIED }
        assertTrue(LiveEvent.Role in b.events)
        room.cut("Ana", 4410)
        until("gone") { a.live.ended == LiveEnd.GONE }
    }

    @Test fun `a viewer waits for an editor, and a frame nobody can read is skipped`() = together {
        val c = Person(this, "Cho", view = true)
        until("waiting") { c.live.status == LiveStatus.WAITING }
        assertEquals("the saved version meanwhile", BASE, c.live.text)
        val a = Person(this, "Ana", text = BASE + "newer\n", base = BASE)
        inStep(a, c)
        val bad = LiveShare(ID, Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32) { 9 }), "x", "x", this, room, { room.ticket("Eve", "Eve", "editor", it) }, on = {}).also { it.start() }
        until("in") { "Eve" in room.here }
        a.live.edit(a.live.text + "still here\n")
        inStep(a, c)
        room.compact()
        bad.leave()
        val late = Person(this, "Dee", text = "", base = "")
        inStep(a, c, late)
        assertEquals("${BASE}newer\nstill here\n", late.live.text)
    }

    @Test fun `off means nothing connects`() = together {
        val l = LiveShare(ID, KEY, BASE, BASE, this, room, { throw LiveRefused(404) }, on = {}).also { it.start() }
        until("off") { l.ended == LiveEnd.OFF }
        assertTrue(room.wire.isEmpty() && room.here.isEmpty())
    }

    private companion object {
        const val ID = "AAAAAAAAAAAAAAAAAAAAAA"
        const val KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
        const val BASE = "one\ntwo\nthree\n"
    }
}
