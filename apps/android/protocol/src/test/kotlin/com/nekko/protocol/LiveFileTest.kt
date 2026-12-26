package com.nekko.protocol

import java.net.URI
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A shared file edited together on phones (#5722): the room, each phone's copy and the stored versions, kept in step. */
class LiveFileTest {
    private val room = StandInRoom()
    private val versions = mutableListOf<String>()
    private val roles = mutableMapOf("ana" to "editor", "ben" to "editor", "cho" to "viewer")
    /** Who stored each version, and from which room. */
    private val stored = mutableListOf<Pair<String, String?>>()
    private var on = true
    private var tickets = 0

    private inner class As(val who: String) : CloudHTTP {
        val inner = CloudSyncTest.FakeCloud()
        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
            val p = URI(url).path
            if (!p.startsWith("/v1/s")) return inner.send(method, url, headers, body)
            val b = body?.let { Json.parseToJsonElement(it) as JsonObject } ?: JsonObject(emptyMap())
            return answer(method, p, b).let { (s, v) -> s to v.toString() }
        }
        private fun no(status: Int, why: String): Pair<Int, JsonElement> = status to buildJsonObject { put("error", why) }
        private fun answer(method: String, p: String, b: JsonObject): Pair<Int, JsonElement> {
            val role = roles[who] ?: return no(403, "no-access")
            fun str(k: String) = (b[k] as? JsonPrimitive)?.content
            if (p == "/v1/s/$ID/live") {
                tickets++
                if (!on) return no(404, "not-found")
                val r = (b["resume"] as? JsonObject)?.let { LiveResume((it["epoch"] as JsonPrimitive).content, (it["seq"] as JsonPrimitive).longOrNull!!) }
                val t = room.ticket(who, who, if (str("view") == "true") "viewer" else role, r)
                return 201 to buildJsonObject { put("ticket", t.ticket); put("url", t.url); put("protocol", t.protocol) }
            }
            if (p == "/v1/s/$ID") return 200 to buildJsonObject { put("blob", versions.last()); put("revision", versions.size); put("role", role); put("access", "people") }
            if (role != "editor") return no(404, "not-found")
            if (p == "/v1/shares/$ID/versions") return 200 to Json.parseToJsonElement("""{"current":{"revision":${versions.size}}}""")
            if (method == "GET") return p.substringAfterLast('/').toInt().let { 200 to buildJsonObject { put("blob", versions[it - 1]) } }
            if ((b["revision"] as JsonPrimitive).longOrNull != versions.size.toLong()) return no(409, "conflict")
            versions += str("blob")!!
            stored += who to str("live")
            room.saved(versions.size.toLong(), str("live") != null)
            return 200 to buildJsonObject { put("revision", versions.size) }
        }
    }

    private inner class Phone(val who: String, val edits: SharedEdits, val copies: MemoryCopies, val scope: CoroutineScope) {
        val changes = mutableListOf<LiveFile.Change>()
        var live: LiveFile? = null
        val copy get() = copies.kept.getValue(ID)
        suspend fun open(writes: Boolean = roles[who] == "editor", times: LiveFile.Times = LiveFile.Times(keep = 5, store = 30, storeMax = 200, lost = 5_000, retry = 5)): LiveFile? {
            live = LiveFile.open(ID, KEY, writes, copy.text, edits, scope, room, times) { changes += it }
            return live
        }
        fun type(next: String) { live!!.type(live!!.text, next) }
    }

    private suspend fun CoroutineScope.phone(who: String, text: String = BASE): Phone {
        val c = CloudSync("https://api.example", As(who), CloudSyncTest.MemorySecrets(), null, "Pixel", retryWaits = emptyList(), key = { SyncCrypto.SoftwareKey.generate() })
        c.load()
        c.verifyCode("$who@example.com", "123456")
        val copies = MemoryCopies()
        copies.put(KeptCopy(SharedCopy(ID, KEY, "notes.md", "text/markdown", 1, 1.0, 1, roles.getValue(who), SharedEdits.digestOf(BASE.toByteArray())), text.toByteArray()))
        return Phone(who, SharedEdits(c, copies, this), copies, this)
    }

    private fun save(text: String) { versions += ShareSeal.seal(SharedFile("notes.md", "text/markdown", text.toByteArray()), SyncCrypto.fromBase64url(KEY)) }
    private fun latest() = String(ShareSeal.open(versions.last(), KEY).bytes)
    private fun together(work: suspend CoroutineScope.() -> Unit) = runBlocking {
        save(BASE)
        val scope = CoroutineScope(coroutineContext + Job())
        try { scope.work() } finally { scope.cancel() }
    }
    private suspend fun until(what: String, check: () -> Boolean) = try { withTimeout(5_000) { while (!check()) delay(2) } } catch (e: Exception) { throw AssertionError("never: $what", e) }

    @Test fun `off is ordinary saving, and nothing connects`() = together {
        on = false
        val a = phone("ana")
        assertNull(a.open())
        assertEquals(1, tickets)
        assertTrue(room.wire.isEmpty())
        a.edits.keep(ID, BASE + "ordinary\n")
        assertEquals(CopyCheck.Saved, a.edits.sync(ID))
        assertEquals("ana" to null, stored.single())
    }

    @Test fun `two editors and one version`() = together {
        val a = phone("ana")
        val b = phone("ben")
        a.open()
        b.open()
        until("both in") { b.live!!.status == LiveStatus.LIVE }
        a.type("ONE\ntwo\nthree\n")
        b.type(b.live!!.text + "four\n")
        until("in step") { a.live!!.text == b.live!!.text && "four" in a.live!!.text && "ONE" in b.live!!.text }
        until("one phone stores for both") { versions.size > 1 && latest() == "ONE\ntwo\nthree\nfour\n" }
        assertEquals(setOf("ana"), stored.map { it.first }.toSet())
        assertTrue(stored.all { it.second != null })
        until("both copies hold it") { a.copy.text == latest() && b.copy.text == latest() && b.copy.copy.revision == versions.size.toLong() }
        assertFalse(b.edits.isUnsent(ID))
        val before = versions.size
        a.live!!.close()
        until("the next one stores") { b.live!!.peers.isEmpty() }
        b.type(b.live!!.text + "five\n")
        b.live!!.close()
        assertEquals("ben", stored.last().first)
        assertEquals("ONE\ntwo\nthree\nfour\nfive\n", latest())
        assertEquals("closing sends no echo", before + 1, versions.size)
        a.edits.sync(ID)
        assertEquals(latest(), a.copy.text)
    }

    @Test fun `an edit not sent goes first, and one that clashes is asked about before joining`() = together {
        val a = phone("ana", BASE + "offline\n")
        assertNotNull(a.open())
        assertEquals("before the room", BASE + "offline\n", latest())
        until("in") { a.live!!.status == LiveStatus.LIVE }
        assertEquals(latest(), a.live!!.text)
        a.live!!.close()
        val b = phone("ben", BASE.replace("two", "zwei"))
        save(BASE.replace("two", "deux"))
        assertNull(b.open())
        assertEquals(CopyCheck.Conflict, b.edits.results.value[ID])
        assertEquals("and ordinary sending is not held up", CopyCheck.Saved, b.edits.sync(ID, Keep.MINE))
    }

    @Test fun `words typed while the room is ending are kept and sent`() = together {
        val a = phone("ana")
        a.open(times = LiveFile.Times(keep = 60_000, store = 60_000, storeMax = 60_000, lost = 40, retry = 5))
        until("in") { a.live!!.status == LiveStatus.LIVE }
        a.type(BASE + "typed\n")
        a.copies.during = { a.type(BASE + "typed\nlast\n") }
        room.up = false
        room.cut()
        until("over") { LiveFile.Change.LOST in a.changes }
        assertEquals("the copy holds what the page shows", a.live!!.text, a.copy.text)
        assertEquals(BASE + "typed\nlast\n", a.copy.text)
        until("sent") { latest() == a.copy.text }
    }

    @Test fun `a version saved outside the room comes in`() = together {
        val a = phone("ana")
        a.open()
        until("in") { a.live!!.status == LiveStatus.LIVE }
        a.type(BASE + "live\n")
        save("ONE\ntwo\nthree\n")
        room.saved(2, live = false)
        until("merged and stored") { latest() == "ONE\ntwo\nthree\nlive\n" }
        assertEquals(latest(), a.live!!.text)
        assertFalse(LiveFile.Change.CONFLICT in a.changes)
    }

    @Test fun `losing Can edit keeps the words here, and sends none`() = together {
        val a = phone("ana")
        val b = phone("ben")
        a.open()
        b.open()
        until("in") { b.live!!.status == LiveStatus.LIVE }
        room.up = false
        room.cut("ben")
        b.type(b.live!!.text + "late\n")
        roles["ben"] = "viewer"
        room.up = true
        until("over") { LiveFile.Change.OVER in b.changes }
        until("ordinary saving says so") { b.edits.results.value[ID] == CopyCheck.Refused }
        assertTrue("late" in b.copy.text)
        assertFalse("late" in a.live!!.text)
        // With every word already in the room there is nothing left to say.
        roles["cho"] = "editor"
        val c = phone("cho")
        c.open()
        until("in") { c.live!!.status == LiveStatus.LIVE }
        c.type(c.live!!.text + "in time\n")
        until("heard") { "in time" in a.live!!.text }
        roles["cho"] = "viewer"
        room.role("cho", "viewer")
        until("over") { LiveFile.Change.OVER in c.changes }
        assertFalse(c.edits.isUnsent(ID))
        assertTrue("in time" in c.copy.text)
    }

    @Test fun `without a connection for long, ordinary saving takes over`() = together {
        val a = phone("ana")
        a.open(times = LiveFile.Times(keep = 5, store = 5_000, lost = 60, retry = 5))
        until("in") { a.live!!.status == LiveStatus.LIVE }
        room.up = false
        room.cut()
        a.type(BASE + "kept\n")
        until("lost") { LiveFile.Change.LOST in a.changes }
        until("sent the ordinary way") { latest() == BASE + "kept\n" }
        assertNull(stored.last().second)
    }

    @Test fun `a viewer watches and keeps nothing`() = together {
        val a = phone("ana")
        val c = phone("cho")
        a.open()
        c.open()
        until("in") { c.live!!.status == LiveStatus.LIVE }
        a.type(BASE + "seen\n")
        until("seen") { "seen" in c.live!!.text }
        c.type("typed")
        delay(20)
        assertTrue("seen" in c.live!!.text)
        assertEquals("their copy is the version they opened", BASE, c.copy.text)
        assertEquals(listOf("ana"), c.live!!.peers.map { it.name })
        assertEquals("one order for everyone", a.live!!.people, c.live!!.people)
    }

    @Test fun `typing behind the room lands where it was meant`() = together {
        val a = phone("ana")
        val b = phone("ben")
        a.open()
        b.open()
        until("in") { b.live!!.status == LiveStatus.LIVE }
        val shown = a.live!!.text
        b.type("zero\n" + b.live!!.text)
        until("arrived") { "zero" in a.live!!.text }
        // The field still shows the text from before Ben's line.
        assertEquals("zero\none\ntwo!\nthree\n", a.live!!.type(shown, "one\ntwo!\nthree\n"))
    }

    @Test fun `the file's line endings stay`() = together {
        save(BASE.replace("\n", "\r\n"))
        val a = phone("ana")
        a.open()
        until("in") { a.live!!.status == LiveStatus.LIVE }
        assertEquals(BASE, a.live!!.text)
        a.type(BASE + "four\n")
        a.live!!.close()
        assertEquals((BASE + "four\n").replace("\n", "\r\n"), latest())
    }

    private companion object {
        const val ID = "AAAAAAAAAAAAAAAAAAAAAA"
        const val KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
        const val BASE = "one\ntwo\nthree\n"
    }
}
