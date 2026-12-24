package com.nekko.protocol

import java.io.File
import java.net.SocketTimeoutException
import java.net.URI
import java.net.UnknownHostException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Sharing a Library file from the phone and joining one inside the app (#5711), against an in-memory Nekko Cloud that
 * answers as `apps/nekko-agent-api/src/shares.ts` does: the iPhone's LibrarySharingTests, case for case. No email
 * leaves it: [SharesCloud.emails] only counts them.
 */
class LibrarySharingTest {
    @get:Rule val folder = TemporaryFolder()

    private val vectorBlob = "AcjJysvMzc7P0NHS0xF4Yff97pUCTh581ntlgHuV88HMYRjBQ4OHU5W3_YnF7vgInLBrT9JG0CzT3XsjneOQf9fneY5gfjgu4cw-eQCuzpoHTShBquOUJ1TI94DpDnODCkSiRq-6gyxGATSnJoA"
    private val vectorKey = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    private val link = SharedLink("AbCdEfGhIjKlMnOpQrSt_-", vectorKey)

    data class Person(val email: String, var role: String, val opened: Boolean = false)
    class Share(var blob: String, var revision: Long, var access: String, var org: String?, var people: List<Person> = emptyList(), var deleted: Boolean = false, var linkRole: String = "viewer")
    data class Email(val to: String, val link: String, val title: String)
    data class Call(val method: String, val path: String, val body: JsonObject, val auth: String?)

    inner class SharesCloud : CloudHTTP {
        val inner = CloudSyncTest.FakeCloud()
        val shares = linkedMapOf<String, Share>()
        val emails = mutableListOf<Email>()
        var mailerWorks = true
        val calls = mutableListOf<Call>()
        /** Fails the next call to a path ending in this: before the server sees it, or after it did the work. */
        var failBefore: Pair<String, Exception>? = null
        var failAfter: Pair<String, Exception>? = null
        /** Answers this status after the next call to a path ending in this did its work, as a gateway that gave up. */
        var gatewayAfter: Pair<String, Int>? = null
        var open: ((JsonObject) -> Pair<Int, JsonElement>)? = null
        /** Authorization headers a share's bytes are handed to. */
        var admits: Set<String> = emptySet()

        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
            val p = URI(url).path
            if (!p.startsWith("/v1/shares") && !p.startsWith("/v1/s/")) return inner.send(method, url, headers, body)
            val b = body?.let { Json.parseToJsonElement(it) as JsonObject } ?: JsonObject(emptyMap())
            calls += Call(method, p, b, headers["Authorization"])
            failBefore?.let { (path, e) -> if (p.endsWith(path)) { failBefore = null; throw e } }
            val (status, v) = answer(method, p, b, headers["Authorization"])
            failAfter?.let { (path, e) -> if (p.endsWith(path)) { failAfter = null; throw e } }
            gatewayAfter?.let { (path, s) -> if (p.endsWith(path)) { gatewayAfter = null; return s to "" } }
            return status to v.toString()
        }

        private fun no(status: Int, error: String) = status to buildJsonObject { put("error", error); put("access", "people") }
        private fun file() = 200 to buildJsonObject { put("blob", vectorBlob); put("revision", 1) }

        private fun detail(id: String, emailed: Int = 0) = shares.getValue(id).let { s ->
            buildJsonObject {
                put("id", id); put("revision", s.revision); put("deletedAt", if (s.deleted) JsonPrimitive("2026-12-24T00:00:00Z") else JsonNull)
                put("access", s.access); put("linkRole", s.linkRole); put("emailed", emailed)
                put("org", s.org?.let { buildJsonObject { put("id", it); put("name", "Acme") } } ?: JsonNull)
                put("people", buildJsonArray {
                    s.people.forEach { p -> add(buildJsonObject { put("email", p.email); put("name", JsonNull); put("role", p.role); put("openedAt", if (p.opened) JsonPrimitive("2026-12-24T00:00:00Z") else JsonNull) }) }
                })
            }
        }

        private fun answer(method: String, p: String, b: JsonObject, auth: String?): Pair<Int, JsonElement> {
            if (p.startsWith("/v1/s/")) {
                if (p.endsWith("/open")) return open?.invoke(b) ?: no(404, "not-found")
                if (p.endsWith("/redeem")) return if (b.s("ticket") == "t".repeat(43)) file() else no(401, "sign-in")
                if (auth == null) return no(401, "sign-in")
                return if (auth in admits) file() else if ("visitor_" in auth) no(401, "sign-in") else no(403, "no-access")
            }
            if (p == "/v1/shares/suggest") return 200 to Json.parseToJsonElement("""{"people":[{"email":"mika@acme.example","name":"Mika Tanaka","org":"Acme"}],"orgs":[{"id":"org-1","name":"Acme"}]}""")
            if (p == "/v1/shares") {
                val id = "Share" + "0".repeat(16) + (shares.size + 1)
                shares[id] = Share(b.s("blob").orEmpty(), 1, b.s("access").orEmpty(), b.s("orgId"))
                return 201 to buildJsonObject { put("id", id); put("revision", 1) }
            }
            val parts = p.trim('/').split('/')
            val id = parts[2]
            val s = shares[id] ?: return no(404, "not-found")
            return when (method to parts.getOrElse(3) { "" }) {
                "GET" to "" -> 200 to detail(id)
                "PUT" to "" -> when {
                    s.deleted -> no(410, "no-longer-shared")
                    (b["revision"] as? JsonPrimitive)?.longOrNull != s.revision -> no(409, "conflict")
                    else -> { s.blob = b.s("blob").orEmpty(); s.revision += 1; 200 to buildJsonObject { put("id", id); put("revision", s.revision) } }
                }
                "PUT" to "access" -> { s.access = b.s("access") ?: s.access; s.linkRole = b.s("linkRole") ?: s.linkRole; s.org = b.s("orgId"); 200 to detail(id) }
                "PUT" to "people" -> {
                    val had = s.people
                    s.people = (b["people"] as JsonArray).map { it as JsonObject }.map { o -> Person(o.s("email")!!, o.s("role")!!, had.firstOrNull { it.email == o.s("email") }?.opened ?: false) }
                    val added = s.people.filter { a -> had.none { it.email == a.email } }
                    val notify = b["notify"] as? JsonObject
                    if (notify != null && mailerWorks) added.forEach { emails += Email(it.email, notify.s("link").orEmpty(), notify.s("title").orEmpty()) }
                    200 to detail(id, if (notify != null && mailerWorks) added.size else 0)
                }
                "DELETE" to "" -> { s.deleted = true; 204 to JsonNull }
                "POST" to "restore" -> { s.deleted = false; 200 to buildJsonObject { put("id", id) } }
                else -> no(404, "not-found")
            }
        }
    }

    private fun JsonObject.s(k: String) = (this[k] as? JsonPrimitive)?.contentOrNull
    private fun json(text: String) = Json.parseToJsonElement(text)

    private val secrets = CloudSyncTest.MemorySecrets()
    private val server = SharesCloud()
    private lateinit var file: File

    @Before fun file() {
        file = folder.newFile("plan.md").apply { writeText("# Q4 launch plan\n") }
    }

    private suspend fun phone(signedIn: Boolean = true): CloudSync {
        val p = CloudSync("https://api.example", server, secrets, null, "Pixel", retryWaits = emptyList(), key = { SyncCrypto.SoftwareKey.generate() })
        p.load()
        if (signedIn) p.verifyCode("ada@example.com", "123456")
        return p
    }

    private fun entry(name: String = "plan.md", key: String = "entry-1") = LibraryEntry(key, "d", "Studio Mac", "/Users/ada/$name", "Q4 launch plan", "doc", "", 1.0, 1, false, false)
    private fun sheet(p: CloudSync, e: LibraryEntry = entry()) = ShareSheet(e, CloudShares(p, SharedEdits(p, MemoryCopies(), CoroutineScope(Dispatchers.Unconfined))) { file })
    private val ShareSheet.now get() = view.value
    private val mika = ShareSuggestion("mika@acme.example")
    private val ren = ShareSuggestion("ren@acme.example")
    private val offline = UnknownHostException("api.example")

    // ---- Sealing ----

    @Test fun sealsTheDesktopsFormat() {
        val opened = ShareSeal.open(vectorBlob, vectorKey)
        val raw = SyncCrypto.fromBase64url(vectorBlob)
        assertEquals("byte for byte the pinned vector", vectorBlob, ShareSeal.seal(opened, SyncCrypto.fromBase64url(vectorKey), raw.copyOfRange(1, 13)))
        val key = SyncCrypto.randomBytes(32)
        val file = SharedFile("計画 \"Q4\".md", "text/markdown", "🐈".toByteArray())
        val a = ShareSeal.seal(file, key)
        assertFalse("a fresh nonce every time", a == ShareSeal.seal(file, key))
        ShareSeal.open(a, SyncCrypto.base64url(key)).let { assertEquals(listOf(file.name, "🐈"), listOf(it.name, String(it.bytes))) }
    }

    // ---- Inviting ----

    @Test fun sendingAnInviteMakesTheShareTheDesktopMakes() = runBlocking {
        val p = phone()
        val s = sheet(p)
        s.load()
        assertEquals(ShareSheet.Face.Main, s.now.face)
        assertEquals("starts at only the people you add", ShareAccess.PEOPLE, s.now.access)
        assertTrue("opening Share shares nothing", server.shares.isEmpty())
        s.add(ShareSuggestion(" Mika@acme.example ", "Mika Tanaka"))
        s.add(mika)
        s.add(ShareSuggestion("ada@example.com"))
        s.add(ShareSuggestion("mika@"))
        assertEquals("once, never you, never half an address", listOf("mika@acme.example"), s.now.people.map { it.email })
        assertTrue("nothing goes until Send", server.shares.isEmpty())

        assertEquals(ShareSheet.Sent.Invited(listOf(SharePerson("mika@acme.example", "Mika Tanaka"))), s.send())
        val (id, share) = server.shares.entries.single()
        assertEquals("people", share.access)
        assertEquals("added to read, until someone says otherwise", listOf("viewer"), share.people.map { it.role })
        val email = server.emails.single()
        assertEquals("Q4 launch plan", email.title)
        assertTrue(email.link.startsWith("https://nekkoagent.com/s/$id#k="))
        val key = email.link.substringAfter("#k=")
        val opened = ShareSeal.open(share.blob, key)
        assertEquals(listOf("plan.md", "text/markdown", "# Q4 launch plan\n"), listOf(opened.name, opened.type, String(opened.bytes)))
        assertFalse("the key is only ever in the emailed link", server.calls.any { !it.path.endsWith("/people") && key in it.body.toString() + it.path })
        assertEquals("the face on its card", listOf("mika@acme.example"), p.view.value.shares["entry-1"]?.people?.map { it.email })

        // Reopened, and after a relaunch: the same share, its people, and the same link with nobody emailed again.
        val s2 = sheet(phone(signedIn = false))
        s2.load()
        assertEquals(listOf("mika@acme.example"), s2.now.people.map { it.email })
        assertEquals(email.link, s2.link())
        assertEquals(1, server.shares.size)
        assertEquals(1, server.emails.size)
    }

    @Test fun copyLinkSharesWithoutEmailingAnyone() = runBlocking {
        val s = sheet(phone())
        s.load()
        s.add(mika)
        assertNotNull(s.link())
        assertEquals("they can open it", listOf("mika@acme.example"), server.shares.values.single().people.map { it.email })
        assertTrue(server.emails.isEmpty() && s.now.freshPeople.isEmpty())
    }

    @Test fun suggestsKnownPeopleOrTheWholeAddress() = runBlocking {
        val s = sheet(phone())
        s.load()
        assertEquals(listOf("mika@acme.example"), s.suggestions("mi").map { it.email })
        assertEquals(listOf("mika@acme.example", "ren@acme.example"), s.suggestions(" Ren@acme.example").map { it.email })
        s.add(mika)
        assertEquals("already on it", emptyList<ShareSuggestion>(), s.suggestions("mika@acme.example"))
    }

    @Test fun whoElseCanOpenIt() = runBlocking {
        val s = sheet(phone())
        s.load()
        assertEquals(listOf("Acme"), s.now.orgs.map { it.name })
        s.show(ShareSheet.Face.Access)
        s.setAccess(ShareAccess.ORG, "org-1")
        assertEquals(ShareSheet.Face.Main, s.now.face)
        assertTrue("choosing alone shares nothing", server.shares.isEmpty())
        s.link()
        assertEquals("org" to "org-1", server.shares.values.single().let { it.access to it.org })
        s.setAccess(ShareAccess.LINK, null)
        assertEquals("a shared file changes at once", "link", server.shares.values.single().access)
        assertEquals(ShareAccess.LINK, s.now.access)
    }

    @Test fun whoMayChangeIt() = runBlocking {
        val s = sheet(phone())
        s.load()
        assertTrue(s.editable)
        s.add(mika)
        s.add(ren)
        s.setRole(s.now.people[0], "editor")
        assertTrue("it goes with the invite", server.shares.isEmpty() && s.now.fresh.size == 2)
        s.send()
        val share = server.shares.values.single()
        assertEquals(listOf("editor", "viewer"), share.people.map { it.role })
        s.setRole(s.now.people[1], "editor")
        assertEquals("someone already on it has it at once", listOf("editor", "editor"), share.people.map { it.role })
        s.setRole(s.now.people[0], "viewer")
        assertEquals(listOf("viewer", "editor"), s.now.people.map { it.role })
        assertEquals("and nobody is emailed about it", 2, server.emails.size)
        s.setAccess(ShareAccess.LINK, null, "editor")
        assertEquals("link" to "editor", share.access to share.linkRole)
        assertEquals("editor", s.now.linkRole)
        assertFalse("a design changes by a new version", sheet(phone(), entry("checkout-design.html", "entry-2")).editable)
        assertFalse("a picture is replaced whole", sheet(phone(), entry("cat.png", "entry-3")).editable)
    }

    @Test fun removingSomeoneAndUndo() = runBlocking {
        val s = sheet(phone())
        s.load()
        s.add(mika)
        s.add(ren)
        s.send()
        val share = server.shares.values.single()
        share.people[1].role = "editor"
        s.load()
        val undo = s.remove(s.now.people[0])
        assertEquals("a role made elsewhere stays", listOf("ren@acme.example" to "editor"), share.people.map { it.email to it.role })
        assertEquals(true, undo?.invoke())
        assertEquals(setOf("mika@acme.example", "ren@acme.example"), share.people.map { it.email }.toSet())
        assertEquals("Undo emails nobody", 2, server.emails.size)
    }

    @Test fun stopSharingAndUndo() = runBlocking {
        val p = phone()
        val s = sheet(p)
        s.load()
        s.add(mika)
        s.send()
        val (id, share) = server.shares.entries.single()
        val undo = s.stop()
        assertTrue(share.deleted)
        assertNull(p.view.value.shares["entry-1"])
        assertEquals(true, undo?.invoke())
        assertFalse(share.deleted)
        assertEquals("the same link works again", id, p.view.value.shares["entry-1"]?.id)
    }

    @Test fun theSharedCopyFollowsTheFile() = runBlocking {
        val p = phone()
        val s = sheet(p)
        s.load()
        s.link()
        val share = server.shares.values.single()
        s.load()
        assertEquals("nothing is sent while the file is the same", 1L, share.revision)
        file.writeText("# Q4, again\n")
        s.load()
        assertEquals(2L, share.revision)
        assertEquals("# Q4, again\n", String(ShareSeal.open(share.blob, p.view.value.shares.getValue("entry-1").key).bytes))
    }

    // ---- When it doesn't go to plan ----

    @Test fun aSendThatDidNotGoKeepsEveryoneAndTryAgainSendsTheSameInvite() = runBlocking {
        val s = sheet(phone())
        s.load()
        s.add(mika)
        server.failBefore = "/v1/shares" to offline
        assertNull(s.send())
        assertEquals(ShareSheet.Trouble.Offline, s.now.trouble)
        assertTrue(s.now.sendFailed)
        assertEquals("nothing is lost", listOf("mika@acme.example"), s.now.freshPeople.map { it.email })
        // The share is made this time, but the people call fails.
        server.failBefore = "/people" to offline
        s.send()
        assertTrue(server.emails.isEmpty())
        assertEquals(ShareSheet.Sent.Invited(listOf(SharePerson("mika@acme.example"))), s.send())
        assertFalse(s.now.sendFailed)
        assertNull(s.now.trouble)
        assertEquals("one share however many tries", 1, server.shares.size)
        assertEquals(1, server.emails.size)
    }

    @Test fun aSendWithNoAnswerThatHadGoneThroughIsNotCalledUnsent() = runBlocking {
        for (gateway in listOf(false, true)) {
            val s = sheet(phone(), entry(key = "entry-$gateway"))
            s.load()
            s.add(mika)
            if (gateway) server.gatewayAfter = "/people" to 504 else server.failAfter = "/people" to SocketTimeoutException("timeout")
            val before = server.emails.size
            s.send()
            assertEquals("it may have gone, so it never says nothing was sent", ShareSheet.Trouble.NoAnswer, s.now.trouble)
            // Offline in between doesn't make it sure.
            server.failBefore = "/v1/shares/" + server.shares.keys.last() to offline
            s.send()
            assertEquals(ShareSheet.Trouble.Offline, s.now.trouble)
            assertEquals(ShareSheet.Sent.Shared(listOf(SharePerson("mika@acme.example"))), s.send())
            assertEquals(before + 1, server.emails.size)
        }
    }

    @Test fun anEmailThatDidNotGoOutIsSaid() = runBlocking {
        server.mailerWorks = false
        val s = sheet(phone())
        s.load()
        s.add(mika)
        assertEquals(ShareSheet.Sent.Unsent(1), s.send())
    }

    @Test fun eachAccountStateHasItsFace() = runBlocking {
        val out = sheet(phone(signedIn = false))
        out.load()
        assertEquals(ShareSheet.Face.SignIn, out.now.face)
        server.inner.plan = "free"
        val free = sheet(phone())
        free.load()
        assertEquals(ShareSheet.Face.Plan, free.now.face)
        // The plan changed since: the sheet looks again before it says no.
        server.inner.plan = "pro"
        free.load()
        assertEquals(ShareSheet.Face.Main, free.now.face)
        server.inner.libraryCloud = false
        val off = sheet(phone())
        off.load()
        assertEquals(ShareSheet.Face.Unavailable, off.now.face)
    }

    @Test fun signingInFromShareGoesOnWithTheSameFile() = runBlocking {
        val p = phone(signedIn = false)
        val s = sheet(p)
        s.load()
        assertEquals(ShareSheet.Face.SignIn, s.now.face)
        p.verifyCode("ada@example.com", "123456")
        s.load()
        assertEquals(ShareSheet.Face.Main, s.now.face)
        assertEquals("entry-1", s.entry.key)
    }

    private fun refusal(name: String, bytes: ByteArray) = try { ShareableFile.make(name, bytes); null } catch (e: ShareRefused) { e.why }

    @Test fun aFileThatCannotBeSharedSaysWhy() = runBlocking {
        val p = phone()
        val deck = sheet(p, entry("pitch.pptx"))
        deck.load()
        assertEquals(ShareSheet.Face.Refused(ShareRefusal.KIND), deck.now.face)
        file.writeText("A".repeat(1_000_001))
        val big = sheet(p)
        big.load()
        assertNull(big.link())
        assertEquals(ShareSheet.Face.Refused(ShareRefusal.TOO_LARGE), big.now.face)
        assertNull(refusal("a.PNG", ByteArray(8_000_000)))
        assertEquals(ShareRefusal.PICTURE_TOO_LARGE, refusal("a.png", ByteArray(8_000_001)))
        assertEquals("not text", ShareRefusal.KIND, refusal("a.txt", byteArrayOf(65, 0)))
        assertTrue(server.shares.isEmpty())
    }

    @Test fun aShareStoppedSomewhereElse() = runBlocking {
        val p = phone()
        val s = sheet(p)
        s.load()
        s.link()
        server.shares.clear()
        s.add(mika)
        s.send()
        assertEquals(ShareSheet.Trouble.Stopped, s.now.trouble)
        assertNull(p.view.value.shares["entry-1"])
        assertEquals("Send shares it again with a new link", 1, s.now.freshPeople.size)
        assertNotNull(s.send())
    }

    @Test fun forgettingEverythingForgetsTheKeys() = runBlocking {
        val p = phone()
        val s = sheet(p)
        s.load()
        s.link()
        assertNotNull(secrets.items["cloud.shares"])
        p.forgetAll()
        assertTrue(p.view.value.shares.isEmpty())
        assertNull(secrets.items["cloud.shares"])
    }

    @Test fun anEmailsTitleIsCutOnAWholeCharacter() {
        assertEquals("a".repeat(119), CloudShares.emailTitle("a".repeat(119) + "🐈"))
        assertEquals("Plan 🐈", CloudShares.emailTitle("Plan 🐈"))
    }

    // ---- Joining ----

    private class Joined { var count = 0; var blob: SharedBlob? = null }

    private fun CoroutineScope.join(p: CloudSync, email: String, done: Joined = Joined()): SharedJoin =
        SharedJoin(link, p, CoroutineScope(Dispatchers.Unconfined)) { done.count++; done.blob = it }.apply { email(email); sendCode() }

    @Test fun anAddressWithAnAccountIsSignedInAndTheFileOpens() = runBlocking {
        val p = phone(signedIn = false)
        val done = Joined()
        assertFalse(SharedJoin(link, p, this) {}.view.value.canSend)
        val j = join(p, "Mika@acme.example", done)
        assertEquals(SharedJoin.Step.CODE, j.view.value.step)
        server.open = { b ->
            assertNull(b["remember"])
            201 to buildJsonObject { put("token", "nk_mika"); put("account", server.inner.me()) }
        }
        j.code("000000")
        assertNotNull(j.view.value.error)
        assertEquals("cleared for the next try", "", j.view.value.code)
        assertEquals(SharedJoin.Step.CODE, j.view.value.step)
        j.code("12 34x56")
        assertEquals(1, done.count)
        assertTrue(p.view.value.signedIn)
        server.admits = setOf("Bearer nk_mika")
        assertEquals(vectorBlob, p.fetchShare(link.id).blob)
    }

    @Test fun someoneNewChoosesAnAccountOrJustTheFile() = runBlocking {
        val visitor = "visitor_" + "v".repeat(43)
        val p = phone(signedIn = false)
        val done = Joined()
        server.open = { b ->
            when (b.s("as")) {
                null -> 200 to json("""{"choose":true,"email":"mika@acme.example"}""")
                "guest" -> 200 to json("""{"token":"$visitor"}""")
                else -> { assertEquals(ShareTerms.SHOWN, b.s("terms")); 403 to json("""{"error":"account-not-available"}""") }
            }
        }
        val j = join(p, "mika@acme.example", done)
        j.code("123456")
        assertEquals(SharedJoin.Step.CHOOSE, j.view.value.step)
        j.choose(account = true)
        assertEquals("still theirs to choose", SharedJoin.Step.CHOOSE, j.view.value.step)
        assertNotNull(j.view.value.error)
        j.choose(account = false)
        assertEquals(1, done.count)
        assertFalse("no account was made", p.view.value.signedIn)
        server.admits = setOf("Bearer $visitor")
        p.fetchShare(link.id)
        // Run out: forgotten, and it asks for the address again.
        server.admits = emptySet()
        try { p.fetchShare(link.id); fail("refused") } catch (e: CloudError) { assertEquals("sign-in" to "people", e.code to e.access) }
        assertNull(secrets.items["cloud.visitor"])
    }

    @Test fun theFileItselfCanComeWithTheJoin() = runBlocking {
        val done = Joined()
        server.open = { 200 to buildJsonObject { put("blob", vectorBlob); put("revision", 4) } }
        join(phone(signedIn = false), "mika@acme.example", done).code("123456")
        assertEquals(4L, done.blob?.revision)
    }

    @Test fun anotherAddressIsToldApartFromAStoppedShare() = runBlocking {
        val j = join(phone(signedIn = false), "dana@studio.example")
        server.open = { 403 to json("""{"error":"no-access","access":"people"}""") }
        j.code("123456")
        assertEquals(SharedJoin.Step.WRONG, j.view.value.step)
        j.useAnother()
        assertEquals(SharedJoin.Step.EMAIL, j.view.value.step)
        j.sendCode()
        server.open = { 410 to json("""{"error":"no-longer-shared"}""") }
        j.code("123456")
        assertEquals(SharedJoin.Step.GONE, j.view.value.step)
    }

    @Test fun joiningWithAnotherAddressNeverReplacesTheAccountSignedIn() = runBlocking {
        val visitor = "visitor_" + "w".repeat(43)
        val p = phone()
        val account = p.view.value.account
        val done = Joined()
        server.open = { b ->
            // Asked for a name first: the app has no use for one, so it asks again without.
            if (b["remember"] != null) 200 to json("""{"profile":true,"email":"mika@acme.example"}""") else 201 to json("""{"token":"$visitor"}""")
        }
        join(p, "mika@acme.example", done).code("123456")
        assertEquals(1, done.count)
        assertEquals(account, p.view.value.account)
        server.admits = setOf("Bearer $visitor")
        assertEquals("the account is refused, the proven address is not", vectorBlob, p.fetchShare(link.id).blob)
    }

    @Test fun theBrowsersTicketNeedsNoSecondCode() = runBlocking {
        val p = phone(signedIn = false)
        val ticket = "t".repeat(43)
        assertEquals(ticket, SharedLink.parse("nekko-agent://library/shared?id=${link.id}&k=${link.key}&ticket=$ticket")?.ticket)
        assertNull(SharedLink.parse("nekko-agent://library/shared?id=${link.id}&k=${link.key}&ticket=short")?.ticket)
        assertEquals(vectorBlob, p.fetchShare(link.id, ticket).blob)
        try { p.fetchShare(link.id, "spent"); fail("asks for the address") } catch (e: CloudError) { assertEquals("sign-in", e.code) }
    }
}
