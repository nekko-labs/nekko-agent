package com.nekko.protocol

import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** One kept copy with what is on disk for it. */
class KeptCopy(
    val copy: SharedCopy,
    val bytes: ByteArray,
    /** For a copy of a file this phone shared: the synced file it was last brought together with. */
    val base: ByteArray? = null,
) {
    val text: String get() = bytes.toString(Charsets.UTF_8)
    /** The same copy holding [bytes], changed at [now]. */
    fun with(bytes: ByteArray, now: Double) = KeptCopy(copy.copy(size = bytes.size.toLong(), keptAt = now), bytes, base)
    fun with(copy: SharedCopy) = KeptCopy(copy, bytes, base)
}

/** Where copies of shared files are kept on this phone. Every change is whole: a crash leaves the last good copy. */
interface SharedCopies {
    suspend fun all(): List<SharedCopy>
    suspend fun read(id: String): KeptCopy?
    /** Changes a copy from what it holds now; null from [step] leaves it, and answers false. */
    suspend fun change(id: String, step: (KeptCopy) -> KeptCopy?): Boolean
    suspend fun put(kept: KeptCopy)
    suspend fun remove(id: String)
}

/** What looking at a copy found, or what sending an edit came to (the desktop's `CopyCheck`). */
sealed interface CopyCheck {
    data object Current : CopyCheck
    /** An edit here is on its way. */
    data object Sending : CopyCheck
    /** What was changed here is the newest version now. */
    data object Saved : CopyCheck
    /** Both changed the same lines: whoever is here picks which stays. Nothing was sent. */
    data object Conflict : CopyCheck
    /** Can edit was taken away while changes here were unsent; they stay on this phone. */
    data object Refused : CopyCheck
    data object Updated : CopyCheck
    data object Gone : CopyCheck
    data class Unchecked(val problem: SharedProblem) : CopyCheck
}

enum class Keep { MINE, THEIRS }

/**
 * Changing a file someone shared, with Can edit (#5727): the desktop's sharedEdit.ts, rule for rule. What is typed is
 * kept in the copy on this phone first, then sealed here and sent as the share's next version. If someone saved in
 * between, the two are merged by line; when both changed the same lines nothing is sent until a version is picked. The
 * copy says which version it came from ([SharedCopy.revision]) and what Nekko Cloud has ([SharedCopy.sent]), so an edit
 * made offline or cut short goes out later. Call it from [CloudSync]'s own thread.
 */
class SharedEdits(private val cloud: CloudSync, val copies: SharedCopies, private val scope: CoroutineScope, private val now: () -> Long = System::currentTimeMillis) {
    /** A copy changed because someone else's edit arrived: [read] was here, [written] is now. */
    data class Arrival(val copy: SharedCopy, val read: String, val written: String,
        /** From someone else, rather than put back or taken out here. */
        val theirs: Boolean = true)

    private val found = MutableStateFlow<Map<String, CopyCheck>>(emptyMap())
    /** What is known about each copy, by share id. */
    val results: StateFlow<Map<String, CopyCheck>> = found.asStateFlow()
    private val arrived = MutableSharedFlow<Arrival>(extraBufferCapacity = 32)
    /** An open file takes these in under what is being typed. */
    val arrivals: SharedFlow<Arrival> = arrived.asSharedFlow()
    private val turn = Mutex()
    private val timers = mutableMapOf<String, Job>()
    private val checkedAt = mutableMapOf<String, Long>()
    /** Files being edited together right now: their room saves for everyone, so nothing is sent from here meanwhile. */
    private val held = mutableSetOf<String>()

    /** Holds (or lets go of) a file's ordinary sending while it is edited together (#2751). */
    fun hold(id: String, on: Boolean) {
        if (on) { held += id; timers.remove(id)?.cancel() } else held -= id
    }

    internal fun note(id: String, result: CopyCheck) {
        checkedAt[id] = now()
        found.update { it + (id to result) }
    }

    /** Keeps what was typed on this phone. It is sent by [sync] or [sendSoon]. */
    suspend fun keep(id: String, text: String): Boolean = copies.change(id) { k ->
        val bytes = TextMerge.endingsLike(text, k.text).toByteArray(Charsets.UTF_8)
        if (bytes.contentEquals(k.bytes)) null else k.with(bytes, now().toDouble())
    }

    /**
     * Keeps what an open editor holds, which started from [from]. When someone's edit reached the copy in between, both
     * stay: the editor hears of theirs through [arrivals]. Answers what the copy holds now.
     */
    suspend fun type(id: String, text: String, from: String): String? {
        var held = text
        copies.change(id) { k ->
            val here = TextMerge.lf(k.text)
            held = if (here == from) text else TextMerge.merge(from, text, here).text
            val bytes = TextMerge.endingsLike(held, k.text).toByteArray(Charsets.UTF_8)
            if (bytes.contentEquals(k.bytes)) null else k.with(bytes, now().toDouble())
        }
        return held.takeIf { copies.read(id) != null }
    }

    /** The copy was fetched just now, so opening it need not look again. */
    fun fetched(id: String) = note(id, CopyCheck.Current)

    suspend fun isUnsent(id: String): Boolean = copies.read(id)?.let { unsent(it) } == true
    private suspend fun unsent(k: KeptCopy) = k.copy.sent.isNotEmpty() && digestOf(k.bytes) != k.copy.sent

    /** Sends once typing has paused for [wait] ms: each version sent is kept for 30 days, so not one per pause. */
    fun sendSoon(id: String, wait: Long) {
        if (id in held) return
        timers.remove(id)?.cancel()
        // What has to be settled stays on screen while more is typed.
        found.update { if (it[id] == CopyCheck.Conflict || it[id] == CopyCheck.Refused) it else it + (id to CopyCheck.Sending) }
        // Listed before it runs: on the main thread a send with no wait would otherwise run first and be listed for good.
        val job = scope.launch(start = CoroutineStart.LAZY) {
            delay(wait)
            timers.remove(id)
            sync(id)
        }
        timers[id] = job
        job.start()
    }

    /** Sends every edit an earlier run could not: made offline, or cut short. */
    suspend fun sendUnsent() {
        for (c in copies.all()) if (canEdit(c) && c.id !in timers && c.id !in held && found.value[c.id] != CopyCheck.Conflict && isUnsent(c.id)) sync(c.id)
    }

    /** Looks for a newer version, at most once in [every] ms, so moving between files stays quiet. */
    suspend fun look(id: String, every: Long = CHECK_EVERY_MS) {
        if (now() - (checkedAt[id] ?: Long.MIN_VALUE / 2) < every || id in timers || id in held) return
        sync(id)
    }

    /** Sends an unsent edit, or looks for a newer version when there is none. [choose] settles a conflict. */
    suspend fun sync(id: String, choose: Keep? = null): CopyCheck {
        val result = try {
            turn.withLock { run(id, choose) }
        } catch (c: CancellationException) {
            throw c
        } catch (_: Exception) {
            CopyCheck.Unchecked(SharedProblem.UNAVAILABLE)
        }
        // Typed again meanwhile: that send is still to come.
        if (id in timers && result !is CopyCheck.Conflict && result !is CopyCheck.Refused) return result
        note(id, result)
        return result
    }

    /** Puts [text] in the copy as an edit made here, showing it in an open file, and sends it. */
    suspend fun replace(id: String, text: String) {
        val before = copies.read(id) ?: return
        if (!keep(id, text)) return
        arrived.tryEmit(Arrival(before.copy, before.text, copies.read(id)?.text ?: text, theirs = false))
        sendSoon(id, 0)
    }

    /** Takes [a] back out, keeping whatever changed elsewhere in the file since. */
    suspend fun undo(a: Arrival) {
        val now = TextMerge.lf(copies.read(a.copy.id)?.text ?: return)
        replace(a.copy.id, TextMerge.merge(TextMerge.lf(a.written), TextMerge.lf(a.read), now).text)
    }

    internal suspend fun seal(file: SharedFile, key: String) = withContext(Dispatchers.Default) { ShareSeal.seal(file, SyncCrypto.fromBase64url(key)) }
    internal suspend fun open(blob: String, key: String): SharedFile? = withContext(Dispatchers.Default) { runCatching { ShareSeal.open(blob, key) }.getOrNull() }

    private suspend fun send(kept: KeptCopy, bytes: ByteArray, revision: Long): CopyCheck {
        val c = kept.copy
        val blob = seal(SharedFile(c.name, ShareableFile.type(c.name) ?: c.type, bytes), c.key)
        val made = cloud.shareCall("PUT", "/v1/shares/${c.id}", buildJsonObject { put("blob", blob); put("revision", revision) })
        val sent = digestOf(bytes)
        copies.change(c.id) { it.with(it.copy.copy(revision = (made["revision"] as? JsonPrimitive)?.longOrNull ?: (revision + 1), sent = sent)) }
        return CopyCheck.Saved
    }

    /** The newest version, unlocked. */
    internal suspend fun newest(id: String, key: String): Pair<Long, String> = cloud.fetchShare(id).let { b ->
        b.revision to (open(b.blob, key) ?: throw SharedLinkError(SharedProblem.DAMAGED)).bytes.toString(Charsets.UTF_8)
    }

    /** Stores [text] on top of [revision] for everyone in the live room [epoch]; the copy then says it is what Nekko Cloud has. */
    internal suspend fun store(id: String, text: String, revision: Long, epoch: String): Long {
        val kept = copies.read(id) ?: throw SharedLinkError(SharedProblem.GONE)
        val bytes = TextMerge.endingsLike(text, kept.text).toByteArray(Charsets.UTF_8)
        val blob = seal(SharedFile(kept.copy.name, ShareableFile.type(kept.copy.name) ?: kept.copy.type, bytes), kept.copy.key)
        val made = cloud.shareCall("PUT", "/v1/shares/$id", buildJsonObject { put("blob", blob); put("revision", revision); put("live", epoch) })
        return ((made["revision"] as? JsonPrimitive)?.longOrNull ?: (revision + 1)).also { stored(id, it, bytes) }
    }

    /** Remembers that Nekko Cloud holds [bytes] as [revision]. */
    internal suspend fun stored(id: String, revision: Long, bytes: ByteArray) {
        val sent = digestOf(bytes)
        copies.change(id) { it.with(it.copy.copy(revision = revision, sent = sent)) }
    }

    internal suspend fun ticket(id: String, view: Boolean, resume: LiveResume?) = cloud.liveTicket(id, view, resume)

    /** The version [revision] of a share, unlocked, or null when it is not kept any more. */
    internal suspend fun version(id: String, key: String, revision: Long): SharedFile? = try {
        (cloud.shareCall("GET", "/v1/shares/$id/versions/$revision")["blob"] as? JsonPrimitive)?.content?.let { open(it, key) }
    } catch (e: CloudError) {
        if (e.status != 404) throw e
        null
    }

    private suspend fun run(id: String, choose: Keep?, tries: Int = 3): CopyCheck {
        val kept = copies.read(id) ?: return CopyCheck.Gone
        val copy = kept.copy
        if (!unsent(kept)) return refresh(kept, tries)
        val mine = kept.text
        if (choose == null && copy.role == EDITOR) try {
            return send(kept, kept.bytes, copy.revision)
        } catch (e: CloudError) {
            // Only a newer version or a changed role is worth a second look; the rest waits for the next try.
            if (e.code !in setOf("conflict", "not-found", "no-longer-shared")) return CopyCheck.Unchecked(SharedLinks.problemOf(e))
        }
        try {
            val newest = cloud.fetchShare(id)
            if (newest.role != EDITOR && choose != Keep.THEIRS) {
                copies.change(id) { it.with(it.copy.copy(role = VIEWER)) }
                return CopyCheck.Refused
            }
            val theirs = open(newest.blob, copy.key) ?: return CopyCheck.Unchecked(SharedProblem.DAMAGED)
            val other = TextMerge.endingsLike(theirs.bytes.toString(Charsets.UTF_8), mine)
            if (choose == null && newest.revision == copy.revision) {
                if (copy.role == EDITOR) return CopyCheck.Unchecked(SharedProblem.UNAVAILABLE)
                // Can edit was given back.
                copies.change(id) { it.with(it.copy.copy(role = EDITOR)) }
                return send(kept, kept.bytes, copy.revision)
            }
            val text = if (choose == Keep.THEIRS) theirs.bytes.toString(Charsets.UTF_8) else {
                // An editor's own version goes on top whole; the owner keeps what the others changed elsewhere in the file.
                val merged = if (choose == Keep.MINE && copy.own == null) TextMerge.Merged(mine, true) else {
                    val base = version(id, copy.key, copy.revision)?.let { TextMerge.endingsLike(it.bytes.toString(Charsets.UTF_8), mine) }
                    if (base == null) TextMerge.Merged(mine, other != mine) else withContext(Dispatchers.Default) { TextMerge.merge(base, mine, other) }
                }
                if (merged.conflict && choose == null) return CopyCheck.Conflict
                merged.text
            }
            val bytes = text.toByteArray(Charsets.UTF_8)
            val has = digestOf(theirs.bytes)
            val took = copies.change(id) { k ->
                if (!k.bytes.contentEquals(kept.bytes)) null
                else k.with(bytes, now().toDouble()).let { it.with(it.copy.copy(revision = newest.revision, role = newest.role, sent = has)) }
            }
            // Typed since: start over from what is there now.
            if (!took) return if (tries > 0) run(id, choose, tries - 1) else CopyCheck.Unchecked(SharedProblem.UNAVAILABLE)
            if (text != mine) arrived.tryEmit(Arrival(copy, mine, text))
            if (choose == Keep.THEIRS) return CopyCheck.Current
            if (digestOf(bytes) == has) return CopyCheck.Saved
            return send(copies.read(id) ?: return CopyCheck.Gone, bytes, newest.revision)
        } catch (e: CloudError) {
            // Someone saved again while this merged: the next try merges with that.
            if (e.code == "conflict" && tries > 0) return run(id, choose, tries - 1)
            return SharedLinks.problemOf(e).let { if (it == SharedProblem.GONE) CopyCheck.Gone else CopyCheck.Unchecked(it) }
        }
    }

    /** Fetches the share again and keeps the newer version, or the changed role, when there is one. */
    private suspend fun refresh(kept: KeptCopy, tries: Int): CopyCheck {
        val copy = kept.copy
        // An editor may ask which version is newest without fetching the file; anything unexpected takes the full look.
        if (canEdit(copy)) try {
            val v = cloud.shareCall("GET", "/v1/shares/${copy.id}/versions")
            if (((v["current"] as? JsonObject)?.get("revision") as? JsonPrimitive)?.longOrNull == copy.revision) return CopyCheck.Current
        } catch (_: CloudError) { /* the full look says why */ }
        val newest = try {
            cloud.fetchShare(copy.id)
        } catch (e: CloudError) {
            return SharedLinks.problemOf(e).let { if (it == SharedProblem.GONE) CopyCheck.Gone else CopyCheck.Unchecked(it) }
        }
        val role = if (newest.role == EDITOR) EDITOR else VIEWER
        if (newest.revision <= copy.revision && role == copy.role.ifEmpty { VIEWER } && copy.sent.isNotEmpty()) return CopyCheck.Current
        val file = open(newest.blob, copy.key) ?: return CopyCheck.Unchecked(SharedProblem.DAMAGED)
        val sent = digestOf(file.bytes)
        val same = file.bytes.contentEquals(kept.bytes)
        val took = copies.change(copy.id) { k ->
            if (!k.bytes.contentEquals(kept.bytes)) return@change null
            val next = if (same) k else k.with(file.bytes, now().toDouble())
            next.with(next.copy.copy(name = SharedLinks.displayName(file.name), type = file.type, revision = newest.revision, role = role, sent = sent))
        }
        if (!took) return if (tries > 0) run(copy.id, null, tries - 1) else CopyCheck.Unchecked(SharedProblem.UNAVAILABLE)
        if (!same && ShareableFile.isText(copy.name)) arrived.tryEmit(Arrival(copy, kept.text, file.bytes.toString(Charsets.UTF_8)))
        return if (newest.revision > copy.revision) CopyCheck.Updated else CopyCheck.Current
    }

    companion object {
        const val EDITOR = "editor"
        const val VIEWER = "viewer"
        /** A pause in typing before an edit is kept on the phone, and before it is sent. */
        const val KEEP_MS = 700L
        const val SEND_MS = 10_000L
        /** A file you may edit is looked at this often while it is open, for what others saved. */
        const val LOOK_EVERY_MS = 30_000L
        const val CHECK_EVERY_MS = 60_000L

        /** Text you were given Can edit on. A design changes by a new version beside it, so it stays view-only. */
        fun canEdit(c: SharedCopy) = c.role == EDITOR && editable(c.name, SharedLinks.kindOf(c.name))
        /** Whether people a file is shared with can change it: text, never a picture (replaced whole) or a design. */
        fun editable(name: String, kind: String) = ShareableFile.isText(name) && kind != "design" && SharedLinks.kindOf(name) != "design"

        suspend fun digestOf(bytes: ByteArray): String = withContext(Dispatchers.Default) { SyncCrypto.base64url(MessageDigest.getInstance("SHA-256").digest(bytes)) }
    }
}
