package com.nekko.android

import com.nekko.android.data.SharedLinkOpener
import com.nekko.protocol.CloudError
import com.nekko.protocol.SharedBlob
import com.nekko.protocol.SharedLink
import com.nekko.protocol.SharedOpening
import com.nekko.protocol.SharedProblem
import com.nekko.protocol.SharedStage
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The loader card's states while a share link opens (#4729), against the pinned v1 vector. */
class SharedLinkOpenerTest {
    private val vector = Json.parseToJsonElement(File("../../../scripts/fixtures/share-v1-vector.json").readText()) as JsonObject
    private val blob = vector["blob"]!!.jsonPrimitive.content
    private val link = SharedLink("AbCdEfGhIjKlMnOpQrSt_-", vector["key"]!!.jsonPrimitive.content)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private fun SharedLinkOpener.settled(): SharedOpening = runBlocking {
        withTimeout(5_000) { opening.first { it != null && (it.opened != null || it.problem != null) }!! }
    }

    @Test fun `the card goes download, unlock, open, then names the kept copy`() = runBlocking {
        val release = CompletableDeferred<Unit>()
        var kept: String? = null
        val opener = SharedLinkOpener(scope, fetch = { release.await(); SharedBlob(it.id, 2, blob, "link", "viewer") }, keep = { l, _, f, _ ->
            kept = f.bytes.toString(Charsets.UTF_8)
            "shared:${l.id}"
        }, pace = 0)
        opener.open(link)
        assertEquals(SharedStage.DOWNLOAD, opener.opening.value!!.stage)
        release.complete(Unit)
        val done = opener.settled()
        assertEquals("shared:${link.id}", done.opened)
        assertEquals("checkout-design.html", done.name)
        assertEquals(SharedStage.OPEN, done.stage)
        assertEquals(vector["text"]!!.jsonPrimitive.content, kept)
        opener.dismiss()
        assertNull(opener.opening.value)
    }

    @Test fun `a refusal stays on the card`() {
        val opener = SharedLinkOpener(scope, fetch = { throw CloudError("no-longer-shared", 410, "no-longer-shared") }, keep = { _, _, _, _ -> error("kept") }, pace = 0)
        opener.open(link)
        assertEquals(SharedProblem.GONE, opener.settled().problem)
    }

    @Test fun `a key that does not open the file is damaged, and nothing is kept`() {
        val opener = SharedLinkOpener(scope, fetch = { SharedBlob(it.id, 1, blob, "link", "viewer") }, keep = { _, _, _, _ -> error("kept") }, pace = 0)
        opener.open(SharedLink(link.id, "A".repeat(43)))
        assertEquals(SharedProblem.DAMAGED, opener.settled().problem)
    }

    @Test fun `a copy that can't be kept says it couldn't open`() {
        val opener = SharedLinkOpener(scope, fetch = { SharedBlob(it.id, 1, blob, "link", "viewer") }, keep = { _, _, _, _ -> throw java.io.IOException("disk full") }, pace = 0)
        opener.open(link)
        assertEquals(SharedProblem.UNAVAILABLE, opener.settled().problem)
    }

    @Test fun `a file joining already handed over is not fetched again`() {
        val opener = SharedLinkOpener(scope, fetch = { error("fetched") }, keep = { l, _, _, _ -> "shared:${l.id}" }, pace = 0)
        opener.open(link, SharedBlob(link.id, 1, blob, "people", "viewer"))
        assertEquals("shared:${link.id}", opener.settled().opened)
    }

    @Test fun `a second link replaces the first`() {
        val never = CompletableDeferred<SharedBlob>()
        val other = SharedLink("ZZZZZZZZZZZZZZZZZZZZZZ", link.key)
        val opener = SharedLinkOpener(scope, fetch = { if (it.id == link.id) never.await() else SharedBlob(it.id, 1, blob, "link", "viewer") }, keep = { l, _, _, _ -> "shared:${l.id}" }, pace = 0)
        opener.open(link)
        opener.open(other)
        assertEquals("shared:${other.id}", opener.settled().opened)
    }
}
