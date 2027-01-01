package com.nekko.protocol

import java.io.File
import java.net.URI
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Opening a share link on the phone (#4729): the link, format v1 against the pinned vector, the fetch, the flow, the kept copies. */
class SharedLinksTest {
    private val vector = Json.parseToJsonElement(
        File(System.getenv("NEKKO_REPO_ROOT") ?: "../../..", "scripts/fixtures/share-v1-vector.json").readText(),
    ) as JsonObject
    private fun v(k: String) = vector[k]!!.jsonPrimitive.content
    private val id = "AbCdEfGhIjKlMnOpQrSt_-"
    private val link get() = SharedLink(id, v("key"))

    private fun b64(b: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(b)
    private fun bytes(s: String) = Base64.getUrlDecoder().decode(s)

    /** Seals [plain] as format v1 with the vector's key and nonce (a test-only sealer, to reach the header checks). */
    private fun seal(plain: ByteArray, version: Byte = 1): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(bytes(v("key")), "AES"), GCMParameterSpec(128, bytes(v("nonce"))))
        return b64(byteArrayOf(version) + bytes(v("nonce")) + c.doFinal(plain))
    }

    private fun plain(header: String, body: ByteArray, len: Int = header.toByteArray().size): ByteArray =
        byteArrayOf((len ushr 24).toByte(), (len ushr 16).toByte(), (len ushr 8).toByte(), len.toByte()) + header.toByteArray() + body

    // ---- The link ----

    @Test fun `a share link parses as the link's page checks it`() {
        val key = v("key")
        assertEquals(SharedLink(id, key), SharedLink.parse("nekko-agent://library/shared?id=$id&k=$key"))
        assertEquals(SharedLink(id, key), SharedLink.parse("nekko-agent://library/shared/?k=$key&id=$id"))
        assertEquals(SharedLink(id, key), SharedLink.parse("NEKKO-AGENT://library/shared?id=$id&k=$key"))
        for (bad in listOf(
            "nekko-agent://library/shared?id=$id",
            "nekko-agent://library/shared?k=$key",
            "nekko-agent://library/shared?id=short&k=$key",
            "nekko-agent://library/shared?id=$id&k=${key}x",
            "nekko-agent://library/shared?id=$id&k=${key.dropLast(1)}",
            "nekko-agent://library/shared?id=${id.dropLast(1)}%2B&k=$key",
            "nekko-agent://library/shared?id=$id&k=${key.dropLast(1)}=",
            "nekko-agent://library/open?id=$id&k=$key",
            "nekko-agent://chat/shared?id=$id&k=$key",
            "https://nekkoagent.com/library/shared?id=$id&k=$key",
            "nekko-agent://library/shared",
            "not a url at all",
        )) assertNull(bad, SharedLink.parse(bad))
    }

    @Test fun `the web link carries the key in the fragment only`() {
        assertEquals("https://nekkoagent.com/s/$id#k=${v("key")}", link.web)
        assertFalse("the key never reaches a log line", link.toString().contains(v("key")))
    }

    // ---- Format v1 ----

    @Test fun `the pinned vector opens to its name, type and bytes`() {
        val f = ShareSeal.open(v("blob"), v("key"))
        assertEquals(v("name"), f.name)
        assertEquals(v("type"), f.type)
        assertArrayEquals(v("text").toByteArray(Charsets.UTF_8), f.bytes)
    }

    private fun refused(what: String, blob: String, key: String = v("key")) {
        try {
            ShareSeal.open(blob, key)
            fail("$what opened")
        } catch (_: ShareSeal.Refused) {
        }
    }

    @Test fun `a wrong key, a changed byte or another version is refused`() {
        val wrong = bytes(v("key")).also { it[0] = (it[0].toInt() xor 1).toByte() }
        refused("a wrong key", v("blob"), b64(wrong))
        val sealed = bytes(v("blob"))
        for (i in listOf(1, 13, sealed.size / 2, sealed.size - 1)) {
            val changed = sealed.copyOf().also { it[i] = (it[i].toInt() xor 0x40).toByte() }
            refused("byte $i changed", b64(changed))
        }
        refused("version 2", b64(sealed.copyOf().also { it[0] = 2 }))
        refused("cut short", b64(sealed.copyOf(20)))
        refused("empty", "")
        refused("not base64url", v("blob").replaceRange(5, 6, "+"))
        refused("a short key", v("blob"), b64(ByteArray(16)))
    }

    @Test fun `a header that is too long or not JSON is refused`() {
        val body = "hi".toByteArray()
        assertEquals("a.md", ShareSeal.open(seal(plain("""{"n":"a.md","t":"text/markdown"}""", body)), v("key")).name)
        refused("a header longer than the file", seal(plain("""{"n":"a.md","t":"x"}""", body, len = 9999)))
        refused("a header that isn't JSON", seal(plain("nope", body)))
        refused("a header with no name", seal(plain("""{"t":"text/plain"}""", body)))
        refused("no room for a header length", seal(byteArrayOf(0, 0)))
    }

    // ---- The fetch ----

    private class Recorder(val status: Int, val body: String) : CloudHTTP {
        val headers = mutableListOf<Map<String, String>>()
        val urls = mutableListOf<String>()
        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
            this.headers += headers
            urls += url
            return status to this.body
        }
    }

    private fun cloud(http: CloudHTTP, signedIn: Boolean): CloudSync {
        val secrets = CloudSyncTest.MemorySecrets()
        if (signedIn) runBlocking {
            secrets.set(CloudSync.TOKEN, "device-token")
            secrets.set(CloudSync.STATE, Json.encodeToString(CloudSync.State.serializer(), CloudSync.State(account = CloudSync.Account("a1", "ada@example.com", "pro", true))))
        }
        val key = SyncCrypto.SoftwareKey.generate()
        return CloudSync("https://api.example", http, secrets, null, "Pixel", listOf(1, 1)) { key }.also { runBlocking { it.load() } }
    }

    private val answer get() = """{"id":"$id","revision":3,"blob":"${v("blob")}","access":"link","role":"viewer"}"""

    @Test fun `signed out, the share is asked for with no Authorization header`() = runBlocking {
        val http = Recorder(200, answer)
        val share = cloud(http, signedIn = false).fetchShare(id)
        assertEquals("https://api.example/v1/s/$id", http.urls.single())
        assertTrue("no Authorization header", http.headers.single().keys.none { it.equals("authorization", ignoreCase = true) })
        assertEquals(3L, share.revision)
        assertEquals(v("blob"), share.blob)
        assertEquals("link", share.access)
    }

    @Test fun `signed in, the share is asked for as the account`() = runBlocking {
        val http = Recorder(200, answer)
        cloud(http, signedIn = true).fetchShare(id)
        assertEquals("Bearer device-token", http.headers.single()["Authorization"])
    }

    @Test fun `a bad id is never sent`() = runBlocking {
        val http = Recorder(200, answer)
        try {
            cloud(http, signedIn = false).fetchShare("../v1/account")
            fail("sent")
        } catch (_: CloudError) {
        }
        assertTrue(http.urls.isEmpty())
    }

    // ---- The flow ----

    private class Deps(val fetched: () -> SharedBlob) : SharedLinks.Deps {
        val steps = mutableListOf<Pair<SharedStage, String?>>()
        var kept: Triple<SharedLink, Long, SharedFile>? = null
        override suspend fun fetch(id: String) = fetched()
        override suspend fun unlock(blob: String, key: String) = ShareSeal.open(blob, key)
        override suspend fun keep(link: SharedLink, revision: Long, file: SharedFile, role: String): String {
            kept = Triple(link, revision, file)
            return SharedLinks.entryKey(link.id)
        }
        override suspend fun step(stage: SharedStage, name: String?) { steps += stage to name }
    }

    @Test fun `a link downloads, unlocks and keeps the file, in that order`() = runBlocking {
        val deps = Deps { SharedBlob(id, 3, v("blob"), "link", "viewer") }
        assertEquals("shared:$id", SharedLinks.open(link, deps))
        assertEquals(listOf(SharedStage.DOWNLOAD to null, SharedStage.UNLOCK to null, SharedStage.OPEN to v("name")), deps.steps)
        val (l, rev, f) = deps.kept!!
        assertEquals(link, l)
        assertEquals(3L, rev)
        assertEquals(v("text"), f.bytes.toString(Charsets.UTF_8))
    }

    private fun problem(deps: SharedLinks.Deps, l: SharedLink = link): SharedLinkError = runBlocking {
        try {
            SharedLinks.open(l, deps)
            fail("opened")
            error("unreachable")
        } catch (e: SharedLinkError) {
            e
        }
    }

    @Test fun `each refusal says why, and nothing is kept`() {
        val cases = listOf(
            CloudError("You're signed out of Nekko Cloud.", 401, "sign-in") to SharedProblem.SIGN_IN,
            CloudError("no-access", 403, "no-access") to SharedProblem.DENIED,
            CloudError("not-found", 404, "not-found") to SharedProblem.GONE,
            CloudError("no-longer-shared", 410, "no-longer-shared") to SharedProblem.GONE,
            CloudError("Nekko Cloud is busy right now. Try again in a moment.", 503) to SharedProblem.UNAVAILABLE,
        )
        for ((error, expected) in cases) {
            val deps = Deps { throw error }
            val e = problem(deps)
            assertEquals(error.message, expected, e.problem)
            assertNull(deps.kept)
            assertEquals(listOf(SharedStage.DOWNLOAD to null), deps.steps)
        }
        // Nekko Cloud's own words go with a problem that has none of ours.
        assertEquals("Nekko Cloud is busy right now. Try again in a moment.", problem(Deps { throw cases.last().first }).message)
        // No network at all.
        assertEquals(SharedProblem.UNAVAILABLE, problem(Deps { throw java.io.IOException("offline") }).problem)
    }

    @Test fun `a link whose key does not open the file is damaged`() {
        val other = SharedLink(id, b64(ByteArray(32)))
        val deps = Deps { SharedBlob(id, 1, v("blob"), "link", "viewer") }
        assertEquals(SharedProblem.DAMAGED, problem(deps, other).problem)
        assertNull(deps.kept)
        val tampered = bytes(v("blob")).also { it[30] = (it[30].toInt() xor 1).toByte() }
        assertEquals(SharedProblem.DAMAGED, problem(Deps { SharedBlob(id, 1, b64(tampered), "link", "viewer") }).problem)
    }

    @Test fun `a name from the header loses folders and control characters`() {
        assertEquals("plan.md", SharedLinks.displayName("../../etc/plan.md"))
        assertEquals("plan.md", SharedLinks.displayName("C:\\Users\\a\\plan.md"))
        assertEquals("ab.md", SharedLinks.displayName("a\u0000\nb.md"))
        assertEquals("file", SharedLinks.displayName(" / "))
        assertEquals(SharedLinks.MAX_NAME, SharedLinks.displayName("x".repeat(1000)).length)
    }

    // ---- Kept copies in Library ----

    @Test fun `a kept copy lists under its kind as Shared with you`() {
        assertEquals("design", SharedLinks.kindOf("checkout-design.html"))
        assertEquals("web", SharedLinks.kindOf("index.html"))
        assertEquals("doc", SharedLinks.kindOf("notes.md"))
        assertEquals("data", SharedLinks.kindOf("sales.csv"))
        assertEquals("image", SharedLinks.kindOf("photo.PNG"))
        assertEquals("diagram", SharedLinks.kindOf("flow.mmd"))
        assertEquals("office", SharedLinks.kindOf("deck.pptx"))
        assertEquals("office", SharedLinks.kindOf("archive.zip"))
        val c = SharedCopy(id, v("key"), "checkout-design.html", "text/html", 3, 1000.0, 33)
        val e = SharedLinks.entry(c)
        assertTrue(SharedLinks.isShared(e))
        assertEquals(id, SharedLinks.idOf(e))
        assertEquals("Shared with you", e.chat)
        assertEquals("checkout-design.html", e.name)
        assertEquals(LibraryGate.Viewer.WEB, LibraryGate.viewer(e))
        assertTrue(PreviewUrls.artifactUrl(e.path).startsWith("https://"))
        assertTrue(LibraryRecords.isAbsolute(e.path))
        assertFalse("a synced file's key is never taken for a shared copy", SharedLinks.isShared(e.copy(key = LibraryRecords.key("mac", "/a.md"))))
        assertFalse("the key never reaches a log line", c.toString().contains(v("key")))
    }

    @Test fun `one copy per share, the newest replacing the last, and the index round-trips`() {
        val a = SharedCopy(id, v("key"), "a.md", "text/markdown", 1, 1000.0, 2)
        val b = SharedCopy("ZZZZZZZZZZZZZZZZZZZZZZ", v("key"), "b.csv", "text/csv", 1, 2000.0, 2)
        val a2 = a.copy(name = "a-renamed.md", revision = 2, keptAt = 3000.0)
        val list = SharedLinks.keep(SharedLinks.keep(SharedLinks.keep(emptyList(), a), b), a2)
        assertEquals(listOf(a2, b), list)
        assertEquals(list, SharedLinks.decode(SharedLinks.encode(list)))
        // An entry whose id or key is not a link's is dropped: no other name reaches the disk.
        val bad = SharedLinks.encode(listOf(a.copy(id = "../../shared_prefs"), b.copy(key = "short")))
        assertEquals(emptyList<SharedCopy>(), SharedLinks.decode(bad))
        assertEquals(emptyList<SharedCopy>(), SharedLinks.decode("not json"))
        assertEquals(emptyList<SharedCopy>(), SharedLinks.decode(null))
    }

    @Test fun `the page asks no host but Nekko Cloud`() {
        assertEquals("https", URI(link.web).scheme)
        assertEquals("nekkoagent.com", URI(link.web).host)
    }
}
