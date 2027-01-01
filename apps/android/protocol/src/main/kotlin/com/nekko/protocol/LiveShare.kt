package com.nekko.protocol

import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/**
 * Seals what goes through a live room (docs/library-live-protocol.md): AES-256-GCM with a key made from the link's own,
 * bound to the share, the room and the kind of frame. Nekko Cloud passes frames on and can read none of them.
 */
class LiveCipher(private val share: String, linkKey: String) {
    private val key = SecretKeySpec(SealedBox.hkdf(Base64.getUrlDecoder().decode(linkKey), share.toByteArray(), "nekko-live-v1".toByteArray(), 32), "AES")

    fun seal(kind: String, epoch: String, plain: ByteArray, nonce: ByteArray = SyncCrypto.randomBytes(NONCE)): String =
        SyncCrypto.base64url(nonce + run(Cipher.ENCRYPT_MODE, kind, epoch, nonce, plain))

    /** What was sealed, or null for a frame that was changed or belongs elsewhere. */
    fun open(kind: String, epoch: String, data: String): ByteArray? = try {
        val raw = Base64.getUrlDecoder().decode(data)
        run(Cipher.DECRYPT_MODE, kind, epoch, raw.copyOf(NONCE), raw.copyOfRange(NONCE, raw.size))
    } catch (_: Exception) {
        null
    }

    private fun run(mode: Int, kind: String, epoch: String, nonce: ByteArray, bytes: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(mode, key, GCMParameterSpec(128, nonce))
        updateAAD("nekko-live-v1:$kind:$share:$epoch".toByteArray())
        doFinal(bytes)
    }

    companion object {
        const val DOC = "doc"
        const val CURSOR = "cursor"
        private const val NONCE = 12
    }
}

/** Someone in the room. [person] is the same on all of one person's devices; the name comes from Nekko Cloud, never from an app. */
data class LivePeer(val id: String, val person: String, val name: String, val editor: Boolean)

/** Where someone is in the text now, and when they last moved there. */
data class LiveCaret(val peer: LivePeer, val anchor: Int, val head: Int, val at: Long)

enum class LiveStatus {
    CONNECTING,
    /** Connected, and nobody who can edit has opened the text yet: whoever only views sees the saved version. */
    WAITING,
    LIVE,
    /** Trying again. */
    OFFLINE,
    ENDED,
}

enum class LiveEnd { OFF, GONE, DENIED, SIGN_IN, TOO_LARGE, ERROR, LEFT }

sealed interface LiveEvent {
    data class Text(val mine: Boolean) : LiveEvent
    /** Who is here, or where they are. */
    data object People : LiveEvent
    data object Status : LiveEvent
    data object Role : LiveEvent
    /** A new version is stored in Nekko Cloud; [live] when it was saved from this room. */
    data class Saved(val live: Boolean) : LiveEvent
    /** What was typed here while away and the room's text changed the same lines. */
    data object Conflict : LiveEvent
}

class LiveTicket(val ticket: String, val url: String, val protocol: String)
class LiveResume(val epoch: String, val seq: Long)
/** The service's answer to asking for a ticket, when it isn't one. */
class LiveRefused(val status: Int) : Exception("live editing answered $status")

/**
 * The client half of a live room (#5722): the desktop's live-share.ts, rule for rule. The text is a [LiveText] whose
 * edits are sealed here and passed around by a room in Nekko Cloud. Everything runs on [scope]'s one thread.
 */
class LiveShare(
    share: String,
    key: String,
    /** This phone's text now, and the saved version it started from, both with `\n`. */
    text: String,
    base: String,
    private val scope: CoroutineScope,
    private val transport: WsTransport,
    /** `POST /v1/s/:id/live`; throws [LiveRefused] for an answer that isn't a ticket. */
    private val connect: suspend (LiveResume?) -> LiveTicket,
    private val merge: (String, String, String) -> TextMerge.Merged = TextMerge::merge,
    private val retryMs: Long = 1_000,
    private val batchMs: Long = 40,
    private val now: () -> Long = System::currentTimeMillis,
    private val on: (LiveEvent) -> Unit,
) {
    var status = LiveStatus.CONNECTING
        private set
    var ended: LiveEnd? = null
        private set
    var editor = false
        private set
    var me = ""
        private set
    var keeper = ""
        private set
    var peers: List<LivePeer> = emptyList()
        private set
    /** The newest stored version the room has told this phone about. */
    var revision = 0L
        private set
    /** The room, for the save that says it came from here. */
    var epoch = ""
        private set

    private val cipher = LiveCipher(share, key)
    private var doc: LiveText? = null
    private var lineage: ByteArray? = null
    /** The text while there is no document yet. */
    private var loose = text
    /** The text both sides last had, to merge from when this phone meets a room with other history. */
    private var agreed = base

    private inner class Link {
        var ws: WsConnection? = null
            private set
        private var early: MutableList<Heard>? = mutableListOf()
        /** Nothing is read until there is a connection to answer on. Called from any thread. */
        fun hear(h: Heard) { synchronized(this) { early?.add(h) } ?: inbox.trySend(h) }
        fun opened(on: WsConnection) {
            ws = on
            while (true) {
                val some = synchronized(this) { early!!.toList().also { if (it.isEmpty()) early = null else early!!.clear() } }
                if (some.isEmpty()) return
                some.forEach { inbox.trySend(it) }
            }
        }
    }
    private sealed interface Heard {
        val link: Link
        class Message(override val link: Link, val text: String) : Heard
        class Closed(override val link: Link, val code: Int) : Heard
    }
    private var link: Link? = null
    private val inbox = Channel<Heard>(Channel.UNLIMITED)
    private val outgoing = Channel<suspend () -> Unit>(Channel.UNLIMITED)
    private var seq = 0L
    private var roomLineage: ByteArray? = null
    /** Frames that came before `ready`. */
    private var replay: MutableList<ByteArray>? = null
    private var seeding = false
    private var nextId = 1
    private val sent = LinkedHashMap<Int, ByteArray>()
    private var outbox = mutableListOf<ByteArray>()
    /** Typed here and not sent: from this many of this phone's characters on, and what was deleted. */
    private var typedFrom: Int? = null
    private var typedOut = LiveText.Ranges()
    private class Place(val a: ByteArray, val h: ByteArray, val at: Long)
    private val places = LinkedHashMap<String, Place>()
    private var selection: Pair<Int, Int>? = null
    private var flushing: Job? = null
    private var pointing: Job? = null
    private var retrying: Job? = null
    private var quiet: Job? = null
    private var heardAt = 0L
    private var tries = 0
    private class Step(val changes: MutableList<LiveText.Change>, var at: Long)
    private var undone = ArrayDeque<Step>()
    private var done = ArrayDeque<Step>()

    private val reading = scope.launch {
        for (h in inbox) if (h.link === link) when (h) {
            // One frame that can't be read is one person's broken app: the room goes on.
            is Heard.Message -> try { hear(h.link, h.text) } catch (c: CancellationException) { throw c } catch (_: Exception) { }
            is Heard.Closed -> lost(h.code)
        }
    }
    private val writing = scope.launch { for (send in outgoing) send() }

    /** Joins, once whoever listens is ready to. */
    fun start() { scope.launch { open() } }

    val text: String get() = doc?.toString() ?: loose
    /** Whether the room has everything typed here, connected or not. */
    val given get() = doc != null && sent.isEmpty() && outbox.isEmpty() && typedFrom == null && !seeding
    val settled get() = status == LiveStatus.LIVE && given
    val isKeeper get() = status == LiveStatus.LIVE && me.isNotEmpty() && keeper == me

    /** The field's new contents. */
    fun edit(next: String) {
        if (!editor && doc != null) return
        val c = changed(text, next) ?: return
        val doc = doc
        if (doc == null) {
            loose = next
            return
        }
        val typed = typed { doc.edit(c.at, c.remove, c.insert) }
        undone.clear()
        val last = done.lastOrNull()
        // One pause, one undo.
        if (last != null && now() - last.at < STEP_MS) { last.changes += typed; last.at = now() } else done += Step(mutableListOf(typed), now())
        on(LiveEvent.Text(mine = true))
    }

    val canUndo get() = editor && done.isNotEmpty()
    val canRedo get() = editor && undone.isNotEmpty()
    /** Takes back only what was typed here, never someone else's words. */
    fun undo() = step(done, undone)
    fun redo() = step(undone, done)
    private fun step(from: ArrayDeque<Step>, to: ArrayDeque<Step>) {
        val doc = doc ?: return
        if (!editor) return
        while (true) {
            val before = doc.toString()
            val s = from.removeLastOrNull() ?: return
            to += Step(s.changes.asReversed().map { c -> typed { doc.revert(c) } }.toMutableList(), 0)
            // Someone else may have deleted all of it already: then the step before is what is meant.
            if (doc.toString() != before) break
        }
        on(LiveEvent.Text(mine = true))
    }

    private fun typed(work: () -> LiveText.Change): LiveText.Change {
        val doc = doc!!
        val from = doc.state()[doc.client] ?: 0
        val c = work()
        if (!c.isEmpty) {
            typedFrom = minOf(typedFrom ?: from, from)
            typedOut.addAll(c.deleted)
            flushSoon()
        }
        return c
    }

    fun select(anchor: Int, head: Int) {
        selection = anchor to head
        if (pointing?.isActive != true) pointing = scope.launch { delay(CURSOR_MS); pointing = null; point() }
    }

    val carets: List<LiveCaret> get() {
        val doc = doc ?: return emptyList()
        return places.mapNotNull { (id, place) ->
            val peer = peers.firstOrNull { it.id == id } ?: return@mapNotNull null
            LiveCaret(peer, doc.index(place.a) ?: return@mapNotNull null, doc.index(place.h) ?: return@mapNotNull null, place.at)
        }
    }

    /** Leaves, after sending what is still waiting. */
    suspend fun leave() {
        if (status == LiveStatus.ENDED) return
        flush()
        val last = CompletableDeferred<Unit>()
        outgoing.trySend { last.complete(Unit) }
        last.await()
        end(LiveEnd.LEFT)
    }

    /** Tries again now, for a phone that just woke or came back online. */
    fun retry() {
        if (status != LiveStatus.OFFLINE || retrying?.isActive != true) return
        retrying?.cancel()
        scope.launch { open() }
    }

    private fun set(next: LiveStatus) {
        if (status == next) return
        status = next
        on(LiveEvent.Status)
    }

    private fun end(why: LiveEnd) {
        if (status == LiveStatus.ENDED) return
        ended = why
        disconnect()
        retrying?.cancel()
        pointing?.cancel()
        peers = emptyList()
        places.clear()
        set(LiveStatus.ENDED)
        writing.cancel()
        reading.cancel()
    }

    private suspend fun open() {
        set(if (tries > 0) LiveStatus.OFFLINE else LiveStatus.CONNECTING)
        try {
            val t = connect(if (epoch.isEmpty()) null else LiveResume(epoch, seq))
            if (ended != null) return
            val l = Link()
            link = l
            heardAt = now()
            quiet = scope.launch {
                while (true) {
                    delay(SILENT_MS / 4)
                    if (now() - heardAt > SILENT_MS) { lost(0); break }
                }
            }
            val ws = transport.open(t.url, listOf(t.protocol, "ticket.${t.ticket}"), object : WsListener {
                override fun onOpen() {}
                override fun onMessage(text: String) = l.hear(Heard.Message(l, text))
                // What arrived before the close is read first: it may say why.
                override fun onClosed(code: Int, reason: String) = l.hear(Heard.Closed(l, code))
            })
            l.opened(ws)
        } catch (c: CancellationException) {
            throw c
        } catch (e: Exception) {
            val why = (e as? LiveRefused)?.let { ENDS[it.status] }
            if (why != null) end(why) else again()
        }
    }

    private fun lost(code: Int) {
        disconnect()
        if (ended != null) return
        ENDS[code]?.let { return end(it) }
        again()
    }

    private fun disconnect() {
        val l = link
        link = null
        quiet?.cancel()
        flushing?.cancel()
        l?.ws?.close(1000, "")
        // Not acknowledged is not sent. Applying one twice changes nothing.
        outbox = (sent.values + outbox).toMutableList()
        sent.clear()
        seeding = false
        replay = null
    }

    private fun again() {
        if (ended != null) return
        val wait = minOf(30_000L, retryMs shl minOf(tries, 5))
        tries++
        set(LiveStatus.OFFLINE)
        retrying = scope.launch {
            delay((wait * (0.75 + Math.random() / 2)).toLong())
            retrying = null
            open()
        }
    }

    private fun send(to: Link?, message: JsonObjectBuilder.() -> Unit) {
        if (to != null && to === link) to.ws?.send(buildJsonObject(message).toString())
    }

    /** Seals and sends in order; dropped when the connection it was meant for is gone. */
    private fun seal(kind: String, plain: ByteArray, message: JsonObjectBuilder.() -> Unit) {
        val to = link
        val room = epoch
        outgoing.trySend {
            val data = if (plain.size < SMALL) cipher.seal(kind, room, plain) else withContext(Dispatchers.Default) { cipher.seal(kind, room, plain) }
            send(to) { message(); put("data", data) }
        }
    }

    private fun framed(update: ByteArray) = lineage!! + update

    private suspend fun unsealed(kind: String, data: String): ByteArray? {
        val room = epoch
        return if (data.length < SMALL) cipher.open(kind, room, data) else withContext(Dispatchers.Default) { cipher.open(kind, room, data) }
    }

    private suspend fun hear(from: Link, raw: String) {
        heardAt = now()
        val f = runCatching { Json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return
        fun s(k: String) = (f[k] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
        fun n(k: String) = (f[k] as? JsonPrimitive)?.longOrNull ?: 0
        fun yes(k: String) = (f[k] as? JsonPrimitive)?.booleanOrNull == true
        when (s("t")) {
            "welcome" -> {
                if (s("epoch") != epoch || !yes("resumed")) { roomLineage = null; seq = 0 }
                epoch = s("epoch")
                me = s("me")
                editor = s("role") == SharedEdits.EDITOR
                if (n("revision") > 0) revision = n("revision")
                replay = mutableListOf()
                meet(f)
                on(LiveEvent.Role)
            }
            "peers" -> meet(f)
            "update" -> {
                seq = maxOf(seq, n("seq"))
                val plain = unsealed(LiveCipher.DOC, s("data")) ?: return
                if (plain.size <= LINEAGE || link !== from) return
                replay?.add(plain) ?: take(listOf(plain))
            }
            "ready" -> ready(n("seq"))
            "cursor" -> {
                val plain = unsealed(LiveCipher.CURSOR, s("data")) ?: return
                val v = Json.parseToJsonElement(plain.toString(Charsets.UTF_8)) as? JsonObject ?: return
                fun at(k: String) = Base64.getUrlDecoder().decode((v[k] as? JsonPrimitive)?.content.orEmpty())
                if (link !== from) return
                val place = Place(at("a"), at("h"), now())
                // Bytes that are not a place are never kept: they would fail each time the carets are drawn.
                doc?.let { it.index(place.a); it.index(place.h) }
                places[s("from")] = place
                on(LiveEvent.People)
            }
            "ack" -> {
                sent.remove(n("id").toInt())
                seq = maxOf(seq, n("seq"))
                if (seeding) { seeding = false; roomLineage = lineage; nowLive() }
                agree()
                flushSoon()
            }
            "refused" -> {
                sent.remove(n("id").toInt())
                when (s("error")) {
                    "seeded" -> {
                        // Someone else's text got in first. Same history: the room only needs what it lacks.
                        seeding = false
                        doc?.takeIf { same(lineage, roomLineage) }?.let { outbox += it.update(); flushSoon() }
                        nowLive()
                    }
                    "too-large", "full" -> end(LiveEnd.TOO_LARGE)
                }
            }
            "role" -> {
                editor = s("role") == SharedEdits.EDITOR
                on(LiveEvent.Role)
                if (!editor && ended == null && (sent.isNotEmpty() || outbox.isNotEmpty() || typedFrom != null)) {
                    // Words the room will never take: the listener above has seen them, and the text goes back to the room's.
                    disconnect()
                    drop()
                    lineage = null
                    epoch = ""
                    scope.launch { open() }
                }
            }
            "compact" -> doc?.takeIf { lineage != null && editor }?.let {
                val id = nextId++
                val upto = seq
                seal(LiveCipher.DOC, framed(it.update())) { put("t", "snapshot"); put("id", id); put("upto", upto) }
            }
            "saved" -> {
                if (n("revision") > 0) revision = n("revision")
                on(LiveEvent.Saved(yes("live")))
            }
            "ping" -> send(from) { put("t", "pong") }
        }
    }

    private fun meet(f: JsonObject) {
        keeper = (f["keeper"] as? JsonPrimitive)?.content.orEmpty()
        peers = (f["peers"] as? JsonArray).orEmpty().mapNotNull { p ->
            fun s(k: String) = ((p as? JsonObject)?.get(k) as? JsonPrimitive)?.content
            LivePeer(s("id") ?: return@mapNotNull null, s("person").orEmpty(), s("name").orEmpty(), s("role") == SharedEdits.EDITOR)
        }
        places.keys.retainAll { id -> peers.any { it.id == id && it.editor } }
        on(LiveEvent.People)
    }

    private fun ready(at: Long) {
        val frames = replay.orEmpty()
        replay = null
        tries = 0
        if (at == 0L) return if (editor) seed() else set(LiveStatus.WAITING)
        val whole = roomLineage == null
        take(frames)
        val doc = doc
        if (whole && doc != null && same(lineage, roomLineage)) {
            // The whole log came. If it lacks something this phone has, send all of it once.
            val room = LiveText()
            frames.filter { same(it.copyOf(LINEAGE), roomLineage) }.forEach { room.take(it) }
            val lacking = doc.update(room.state())
            val before = room.toString()
            room.apply(lacking)
            if (editor && (outbox.isNotEmpty() || typedFrom != null || room.toString() != before)) {
                drop()
                outbox += lacking
            }
        }
        if (!editor) drop()
        nowLive()
    }

    private fun drop() {
        outbox.clear()
        typedFrom = null
        typedOut = LiveText.Ranges()
    }

    private fun nowLive() {
        if (doc == null) return set(LiveStatus.WAITING)
        set(LiveStatus.LIVE)
        flush()
        agree()
        point()
    }

    private fun seed() {
        val doc = doc ?: LiveText().also { it.edit(0, 0, loose); use(it, SyncCrypto.randomBytes(LINEAGE)) }
        seeding = true
        drop()
        val id = nextId++
        val state = doc.update()
        sent[id] = state
        seal(LiveCipher.DOC, framed(state)) { put("t", "seed"); put("id", id) }
    }

    private fun LiveText.take(frame: ByteArray) = try { apply(frame.copyOfRange(LINEAGE, frame.size)) } catch (_: IllegalArgumentException) { /* one person's broken app */ }

    /** Frames from the room, in order. */
    private fun take(frames: List<ByteArray>) {
        if (frames.isEmpty()) return
        val room = roomLineage ?: frames[0].copyOf(LINEAGE).also { roomLineage = it }
        val mine = frames.filter { same(it.copyOf(LINEAGE), room) }
        val before = text
        val known = doc?.takeIf { same(lineage, room) }
        if (known != null) {
            mine.forEach { known.take(it) }
            agree()
            if (text != before) on(LiveEvent.Text(mine = false))
            return
        }
        // Another history: the room's text is the text now, and what was typed here goes in on top.
        val doc = LiveText()
        mine.forEach { doc.take(it) }
        val theirs = doc.toString()
        drop()
        sent.clear()
        use(doc, room)
        val merged = if (editor && before != agreed) merge(agreed, before, theirs) else TextMerge.Merged(theirs, false)
        agreed = theirs
        if (merged.conflict) on(LiveEvent.Conflict)
        if (merged.text != theirs) edit(merged.text)
        if (status == LiveStatus.WAITING) nowLive()
        on(LiveEvent.Text(mine = false))
    }

    private fun agree() { if (sent.isEmpty() && outbox.isEmpty() && typedFrom == null) agreed = text }

    private fun use(next: LiveText, from: ByteArray) {
        doc = next
        lineage = from
        places.clear()
        done.clear()
        undone.clear()
    }

    private fun flushSoon() {
        if ((outbox.isNotEmpty() || typedFrom != null) && flushing?.isActive != true) flushing = scope.launch { delay(batchMs); flushing = null; flush() }
    }

    private fun flush() {
        val doc = doc ?: return
        if ((outbox.isEmpty() && typedFrom == null) || seeding || replay != null || !editor || !same(lineage, roomLineage) || link?.ws == null) return
        val out = outbox + listOfNotNull(typedFrom?.let { doc.update(it, typedOut) })
        drop()
        for (update in out) {
            val id = nextId++
            sent[id] = update
            seal(LiveCipher.DOC, framed(update)) { put("t", "update"); put("id", id) }
        }
    }

    private fun point() {
        val (anchor, head) = selection ?: return
        val doc = doc ?: return
        if (status != LiveStatus.LIVE || !editor) return
        fun at(i: Int) = SyncCrypto.base64url(doc.place(minOf(i, doc.length)))
        seal(LiveCipher.CURSOR, buildJsonObject { put("a", at(anchor)); put("h", at(head)) }.toString().toByteArray()) { put("t", "cursor") }
    }

    /** The one changed stretch between two texts. */
    class Changed(val at: Int, val remove: Int, val insert: String)

    companion object {
        private const val LINEAGE = 16
        private const val SILENT_MS = 60_000L
        private const val CURSOR_MS = 60L
        private const val STEP_MS = 500L
        /** Larger frames are sealed and opened off the main thread. */
        private const val SMALL = 64_000
        private val ENDS = mapOf(
            4404 to LiveEnd.OFF, 4410 to LiveEnd.GONE, 4403 to LiveEnd.DENIED, 4400 to LiveEnd.ERROR,
            404 to LiveEnd.OFF, 410 to LiveEnd.GONE, 403 to LiveEnd.DENIED, 401 to LiveEnd.SIGN_IN,
        )

        private fun same(a: ByteArray?, b: ByteArray?) = a != null && b != null && a.contentEquals(b)

        /** What changed between two texts, never splitting a surrogate pair. */
        fun changed(before: String, after: String): Changed? {
            if (before == after) return null
            var head = 0
            while (head < before.length && head < after.length && before[head] == after[head]) head++
            var tail = 0
            while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] == after[after.length - 1 - tail]) tail++
            fun high(s: String, i: Int) = i >= 0 && s[i].isHighSurrogate()
            if (head > 0 && high(before, head - 1)) head--
            if (tail > 0 && (high(before, before.length - tail - 1) || high(after, after.length - tail - 1))) tail--
            return Changed(head, before.length - tail - head, after.substring(head, after.length - tail))
        }
    }
}
