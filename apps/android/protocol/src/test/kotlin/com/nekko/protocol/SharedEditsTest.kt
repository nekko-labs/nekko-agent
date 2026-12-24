package com.nekko.protocol

import java.io.File
import java.net.URI
import java.net.UnknownHostException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** [SharedCopies] in memory. */
class MemoryCopies : SharedCopies {
    val kept = linkedMapOf<String, KeptCopy>()
    /** Runs once, while the next change is being written. */
    var during: (() -> Unit)? = null
    override suspend fun all() = kept.values.map { it.copy }
    override suspend fun read(id: String) = kept[id]
    override suspend fun change(id: String, step: (KeptCopy) -> KeptCopy?): Boolean {
        kept[id] = step(kept[id] ?: return false) ?: return false
        during?.also { during = null }?.invoke()
        return true
    }
    override suspend fun put(kept: KeptCopy) { this.kept[kept.copy.id] = kept }
    override suspend fun remove(id: String) { kept.remove(id) }
}

/**
 * Can edit (#5727): the phone that shared a file and an editor's phone against one stand-in Nekko Cloud, which answers
 * as `apps/nekko-agent-api/src/shares.ts` does and only ever holds sealed bytes. The desktop's sharedEdit.test.ts, case
 * for case, and what only a phone that can't write to the computer's file has to get right.
 */
class SharedEditsTest {
    @get:Rule val folder = TemporaryFolder()

    /** The one share, and what the editor may do on it. */
    private val versions = mutableListOf<String>()
    private var role: String? = "editor"
    private var offline = false
    private var deleted = false
    private val calls = mutableListOf<Pair<String, String>>()
    private val sent = StringBuilder()

    private inner class As(val owner: Boolean) : CloudHTTP {
        val inner = CloudSyncTest.FakeCloud()
        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
            val p = URI(url).path
            if (!p.startsWith("/v1/shares") && !p.startsWith("/v1/s/")) return inner.send(method, url, headers, body)
            if (offline) throw UnknownHostException("api.example")
            calls += method to p
            sent.append(p).append(body)
            val (status, v) = answer(method, p, body?.let { Json.parseToJsonElement(it) as JsonObject } ?: JsonObject(emptyMap()))
            return status to v.toString()
        }

        private fun no(status: Int, error: String) = status to buildJsonObject { put("error", error) }
        private fun blob(revision: Int, role: String = "editor") = 200 to buildJsonObject { put("id", ID); put("revision", revision); put("blob", versions[revision - 1]); put("role", role); put("access", "people") }

        private fun answer(method: String, p: String, b: JsonObject): Pair<Int, JsonElement> {
            val may = if (owner) "editor" else role
            fun s(k: String) = (b[k] as? JsonPrimitive)?.content
            if (p == "/v1/shares/suggest") return 200 to Json.parseToJsonElement("""{"people":[],"orgs":[]}""")
            if (p == "/v1/shares") {
                if (method == "GET") return 200 to Json.parseToJsonElement("""{"shares":[{"id":"$ID","revision":${versions.size}}]}""")
                versions.clear()
                versions += s("blob")!!
                deleted = false
                return 201 to buildJsonObject { put("id", ID); put("revision", 1) }
            }
            if (deleted && method != "POST") return no(410, "no-longer-shared")
            if (p == "/v1/s/$ID") return if (may == null) no(403, "no-access") else blob(versions.size, may)
            if (p == "/v1/shares/$ID/restore") { deleted = false; return 200 to JsonObject(emptyMap()) }
            // Someone who may not change it is told nothing is there.
            if (may != "editor") return no(404, "not-found")
            if (p == "/v1/shares/$ID") return when (method) {
                "GET" -> 200 to buildJsonObject { put("id", ID); put("revision", versions.size); put("deletedAt", JsonNull); put("access", "people"); put("linkRole", "viewer") }
                "DELETE" -> { deleted = true; 204 to JsonNull }
                else -> if ((b["revision"] as? JsonPrimitive)?.longOrNull != versions.size.toLong()) no(409, "conflict") else { versions += s("blob")!!; 200 to buildJsonObject { put("id", ID); put("revision", versions.size) } }
            }
            if (p == "/v1/shares/$ID/versions") return 200 to Json.parseToJsonElement("""{"current":{"revision":${versions.size}},"versions":[]}""")
            val n = p.substringAfterLast('/').toInt()
            return if (n in 1 until versions.size) blob(n) else no(404, "not-found")
        }
    }

    private class Phone(val cloud: CloudSync, val copies: MemoryCopies, val edits: SharedEdits, val shares: CloudShares, val arrivals: MutableList<SharedEdits.Arrival>)

    private val scope = CoroutineScope(Dispatchers.Unconfined + Job())
    private lateinit var file: File
    private lateinit var owner: Phone
    private lateinit var editor: Phone
    private val e = LibraryEntry("entry-1", "d", "Studio Mac", "/Users/ada/notes.md", "Notes", "doc", "", 1.0, 1, false, false)

    private suspend fun phone(isOwner: Boolean): Phone {
        val c = CloudSync("https://api.example", As(isOwner), CloudSyncTest.MemorySecrets(), null, "Pixel", retryWaits = emptyList(), key = { SyncCrypto.SoftwareKey.generate() })
        c.load()
        c.verifyCode("ada@example.com", "123456")
        val copies = MemoryCopies()
        val edits = SharedEdits(c, copies, scope)
        val arrivals = mutableListOf<SharedEdits.Arrival>()
        scope.launch(start = CoroutineStart.UNDISPATCHED) { edits.arrivals.collect { arrivals += it } }
        return Phone(c, copies, edits, CloudShares(c, edits) { file }, arrivals)
    }

    @Before fun start() = runBlocking {
        file = folder.newFile("notes.md").apply { writeText(BASE) }
        owner = phone(true)
        editor = phone(false)
        owner.shares.create(e, ShareAccess.PEOPLE, null, "viewer")
        val b = editor.cloud.fetchShare(ID)
        val f = ShareSeal.open(b.blob, key)
        editor.copies.put(KeptCopy(SharedCopy(ID, key, f.name, f.type, b.revision, 1.0, f.bytes.size.toLong(), b.role, SharedEdits.digestOf(f.bytes)), f.bytes))
    }

    @After fun stop() = scope.cancel()

    private val key get() = owner.cloud.shareRecord(e.key)!!.key
    private val lastKey by lazy { key }
    private fun latest() = String(ShareSeal.open(versions.last(), lastKey).bytes)
    private val copy get() = editor.copies.kept.getValue(ID)
    /** What the owner's phone shows: the shared version once there is one, else the synced file. */
    private suspend fun shown() = owner.shares.own(e.key)?.let { owner.copies.read(it.id)!!.text } ?: file.readText()
    private suspend fun edit(text: String) { editor.edits.keep(ID, text) }
    private suspend fun send(choose: Keep? = null) = editor.edits.sync(ID, choose)
    private suspend fun refresh(latest: Long = 0) = owner.shares.refresh(e, latest)

    // ---- Someone with Can edit ----

    @Test fun `offered for text you may edit, never for a picture, a design or a copy kept before`() {
        val c = SharedCopy(ID, "k", "notes.md", "", 1, 1.0, 1, "editor")
        assertTrue(SharedEdits.canEdit(c))
        for (no in listOf(c.copy(role = "viewer"), c.copy(role = ""), c.copy(name = "a.png"), c.copy(name = "checkout-design.html"))) assertFalse(SharedEdits.canEdit(no))
    }

    @Test fun `saves a new version, and the owner's phone shows it`() = runBlocking {
        lastKey
        edit("one\ntwo\nTHREE\nfour\nfive")
        assertEquals("kept here first", 1, versions.size)
        assertEquals(CopyCheck.Saved, send())
        assertEquals("one\ntwo\nTHREE\nfour\nfive", latest())
        assertEquals(2L, copy.copy.revision)
        assertEquals("nothing more to send", CopyCheck.Current, send())
        assertEquals(2, versions.size)
        assertFalse("Nekko Cloud never sees the text", "THREE" in sent)

        refresh(2)
        assertEquals("one\ntwo\nTHREE\nfour\nfive", shown())
        assertEquals("the synced file is the computer's", BASE, file.readText())
        assertEquals(listOf(BASE to shown()), owner.arrivals.map { it.read to it.written })
        refresh()
        assertEquals("taking it in is not an edit of the owner's", 2, versions.size)
    }

    @Test fun `the owner's refresh never goes on top of an edit`() = runBlocking {
        lastKey
        edit("one\ntwo\nthree\nfour\nFIVE")
        send()
        file.writeText("ONE\ntwo\nthree\nfour\nfive")
        refresh()
        assertEquals("ONE\ntwo\nthree\nfour\nFIVE", shown())
        assertEquals(shown(), latest())
        assertEquals(CopyCheck.Updated, send())
        assertEquals(shown(), copy.text)
        // The computer's file changes again, against what it was, not against the merged text.
        file.writeText("ONE\n2\nthree\nfour\nfive")
        refresh()
        assertEquals("ONE\n2\nthree\nfour\nFIVE", latest())
    }

    @Test fun `the owner is asked when the computer changed the same lines, and nothing goes until then`() = runBlocking {
        lastKey
        edit("one\neditor\nthree\nfour\nFIVE")
        send()
        refresh(2)
        file.writeText("one\nowner\nthree\nfour\nfive")
        refresh()
        assertEquals(CopyCheck.Conflict, owner.edits.results.value[ID])
        assertEquals("one\neditor\nthree\nfour\nFIVE", shown())
        assertEquals(2, versions.size)
        owner.shares.choose(e, Keep.MINE)
        assertEquals("the owner's lines, and their others", "one\nowner\nthree\nfour\nFIVE", latest())
        assertEquals(latest(), shown())

        send()
        edit("one\neditor again\nthree\nfour\nFIVE")
        send()
        refresh(versions.size.toLong())
        file.writeText("one\nowner again\nthree\nfour\nfive")
        refresh()
        owner.shares.choose(e, Keep.THEIRS)
        assertEquals("one\neditor again\nthree\nfour\nFIVE", shown())
        refresh()
        assertEquals("not asked twice", CopyCheck.Current, owner.edits.results.value[ID])
    }

    @Test fun `both changing the same lines before the owner looks is asked about too`() = runBlocking {
        lastKey
        edit("one\neditor\nthree\nfour\nfive")
        send()
        file.writeText("one\nowner\nthree\nfour\nfive")
        refresh(2)
        assertEquals(CopyCheck.Conflict, owner.edits.results.value[ID])
        assertEquals("one\neditor\nthree\nfour\nfive", latest())
        owner.shares.choose(e, Keep.MINE)
        assertEquals("one\nowner\nthree\nfour\nfive", latest())
    }

    @Test fun `with the version both started from gone, a difference is asked about`() = runBlocking {
        lastKey
        edit("one\ntwo\nthree\nfour\nFIVE")
        send()
        file.writeText("ONE\ntwo\nthree\nfour\nfive")
        val gone = versions[0]
        versions[0] = "gone"
        refresh(2)
        assertEquals(CopyCheck.Conflict, owner.edits.results.value[ID])
        assertEquals("one\ntwo\nthree\nfour\nFIVE", shown())
        versions[0] = gone
    }

    @Test fun `keeps line endings a text box drops`() = runBlocking {
        lastKey
        file.writeText("a\r\nb\r\nc")
        refresh()
        send()
        edit("a\nB\nc")
        send()
        assertEquals("a\r\nB\r\nc", latest())
        refresh(versions.size.toLong())
        assertEquals("a\r\nB\r\nc", shown())
    }

    @Test fun `merges with what someone saved in between`() = runBlocking {
        lastKey
        file.writeText("ONE\ntwo\nthree\nfour\nfive")
        refresh()
        edit("one\ntwo\nthree\nfour\nfive\nsix")
        assertEquals(CopyCheck.Saved, send())
        assertEquals("ONE\ntwo\nthree\nfour\nfive\nsix", latest())
        assertEquals(latest(), copy.text)
        assertEquals("the open file hears it", latest(), editor.arrivals.last().written)
    }

    @Test fun `asks which version stays when both changed the same lines`() = runBlocking {
        lastKey
        file.writeText("owner\ntwo\nthree\nfour\nfive")
        refresh()
        edit("editor\ntwo\nthree\nfour\nfive")
        assertEquals(CopyCheck.Conflict, send())
        assertEquals(2, versions.size)
        assertEquals("editor\ntwo\nthree\nfour\nfive", copy.text)
        assertEquals(CopyCheck.Saved, send(Keep.MINE))
        assertEquals("editor\ntwo\nthree\nfour\nfive", latest())

        refresh(3)
        owner.edits.replace(ID, "owner again\ntwo\nthree\nfour\nfive")
        owner.edits.sync(ID)
        edit("editor again\ntwo\nthree\nfour\nfive")
        assertEquals(CopyCheck.Conflict, send())
        assertEquals(CopyCheck.Current, send(Keep.THEIRS))
        assertEquals("owner again\ntwo\nthree\nfour\nfive", copy.text)
    }

    @Test fun `keeps an edit made offline and sends it later`() = runBlocking {
        lastKey
        offline = true
        edit("offline")
        assertEquals(CopyCheck.Unchecked(SharedProblem.UNAVAILABLE), send())
        offline = false
        editor.edits.sendUnsent()
        assertEquals("offline", latest())
        assertEquals(CopyCheck.Saved, editor.edits.results.value[ID])
    }

    @Test fun `sends nothing once Can edit is taken away, and keeps the edit here`() = runBlocking {
        lastKey
        edit("late")
        role = "viewer"
        assertEquals(CopyCheck.Refused, send())
        assertEquals(1, versions.size)
        assertEquals("late", copy.text)
        assertFalse(SharedEdits.canEdit(copy.copy))
        assertEquals("still kept when looked at again", CopyCheck.Refused, send())
        role = "editor"
        assertEquals("and sent if it is given back", CopyCheck.Saved, send())
        assertEquals("late", latest())
        role = null
        edit("later")
        assertEquals(CopyCheck.Unchecked(SharedProblem.DENIED), send())
        assertEquals("later", copy.text)
    }

    @Test fun `a changed role arrives without an edit`() = runBlocking {
        role = "viewer"
        send()
        assertFalse(SharedEdits.canEdit(copy.copy))
        role = "editor"
        send()
        assertTrue(SharedEdits.canEdit(copy.copy))
        // A copy kept before Can edit learns it the same way.
        editor.copies.change(ID) { it.with(it.copy.copy(role = "", sent = "")) }
        send()
        assertTrue(SharedEdits.canEdit(copy.copy))
        deleted = true
        assertEquals(CopyCheck.Gone, send())
        assertEquals("the last version stays", BASE, copy.text)
    }

    @Test fun `a send with no wait says how it went, on the thread that asked`() = runBlocking {
        editor.edits.keep(ID, BASE + "\nmore")
        editor.edits.sendSoon(ID, 0)
        assertEquals(CopyCheck.Saved, withTimeoutOrNull(5_000) { editor.edits.results.first { it[ID] != CopyCheck.Sending }[ID] })
        offline = true
        editor.edits.keep(ID, BASE + "\nand more")
        editor.edits.sendSoon(ID, 0)
        assertEquals(CopyCheck.Unchecked(SharedProblem.UNAVAILABLE), withTimeoutOrNull(5_000) { editor.edits.results.first { it[ID] is CopyCheck.Unchecked }[ID] })
    }

    @Test fun `nothing is sent while the file is edited together`() = runBlocking {
        edit("typed in the room")
        editor.edits.hold(ID, true)
        editor.edits.sendSoon(ID, 0)
        editor.edits.sendUnsent()
        editor.edits.look(ID, 0)
        assertEquals(1, versions.size)
        editor.edits.hold(ID, false)
        editor.edits.sendUnsent()
        assertEquals(2, versions.size)
    }

    @Test fun `an editor whose text is behind the copy keeps both`() = runBlocking {
        lastKey
        file.writeText("ONE\ntwo\nthree\nfour\nfive")
        refresh()
        send()
        assertEquals("ONE\ntwo\nthree\nfour\nFIVE", editor.edits.type(ID, "one\ntwo\nthree\nfour\nFIVE", BASE))
        assertEquals("ONE\ntwo\nthree\nfour\nFIVE", copy.text)
        assertEquals(CopyCheck.Saved, send())
    }

    @Test fun `the owner takes one edit back out and keeps what came after`() = runBlocking {
        lastKey
        edit("one\ntwo\nTHREE\nfour\nfive")
        send()
        refresh(2)
        edit("one\ntwo\nTHREE\nfour\nFIVE")
        send()
        refresh(3)
        owner.edits.undo(owner.arrivals.first())
        owner.edits.sync(ID)
        assertEquals("one\ntwo\nthree\nfour\nFIVE", latest())
    }

    // ---- The owner's own choices ----

    @Test fun `the owner can go back to the computer's file, and undo that`() = runBlocking {
        lastKey
        edit("one\ntwo\nTHREE\nfour\nfive")
        send()
        refresh(2)
        val undo = owner.shares.useComputers(e)
        owner.edits.sync(ID)
        assertEquals(BASE, latest())
        assertEquals("putting it back is not someone else's edit", listOf(true, false), owner.arrivals.map { it.theirs })
        assertNotNull(undo)
        undo!!()
        owner.edits.sync(ID)
        assertEquals("one\ntwo\nTHREE\nfour\nfive", latest())
    }

    @Test fun `edits stay when sharing stops, and are what is shared again`() = runBlocking {
        lastKey
        edit("one\ntwo\nTHREE\nfour\nfive")
        send()
        refresh(2)
        owner.shares.stop(e)
        assertNull(owner.cloud.shareRecord(e.key))
        assertEquals("one\ntwo\nTHREE\nfour\nfive", shown())
        val again = owner.shares.create(e, ShareAccess.PEOPLE, null, "viewer")
        assertEquals("one\ntwo\nTHREE\nfour\nfive", String(ShareSeal.open(versions.last(), again.key).bytes))
        assertEquals(1, owner.copies.kept.size)
    }

    @Test fun `offline, the owner's phone keeps what it has`() = runBlocking {
        lastKey
        edit("one\ntwo\nTHREE\nfour\nfive")
        send()
        file.writeText("ONE\ntwo\nthree\nfour\nfive")
        offline = true
        runCatching { refresh(2) }
        assertTrue(owner.copies.kept.isEmpty())
        offline = false
        refresh(2)
        assertEquals("ONE\ntwo\nTHREE\nfour\nfive", latest())
    }

    private companion object {
        const val ID = "AAAAAAAAAAAAAAAAAAAAAA"
        const val BASE = "one\ntwo\nthree\nfour\nfive"
    }
}
