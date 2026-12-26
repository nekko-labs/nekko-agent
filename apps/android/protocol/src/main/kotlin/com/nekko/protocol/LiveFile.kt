package com.nekko.protocol

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * One shared file being edited together (#5722): the live room's text, the copy on this phone and the versions stored
 * in Nekko Cloud, kept in step, as the desktop's liveFile.ts does. While it runs the copy's ordinary sending waits.
 * One editor's app, the keeper, stores versions for everyone. Nothing here runs unless Nekko Cloud hands out a ticket,
 * which it does only while `library-multiplayer` is on for the file's owner. Everything runs on [scope]'s one thread.
 */
class LiveFile private constructor(
    private val id: String,
    /** False for someone who only watches: nothing is kept or stored. */
    val writes: Boolean,
    private val edits: SharedEdits,
    private val scope: CoroutineScope,
    private val times: Times,
    private val on: (Change) -> Unit,
) {
    enum class Change {
        TEXT,
        /** People, carets or the connection. */
        PEOPLE,
        /** Editing together is over here; ordinary saving goes on. */
        OVER,
        /** The same, for want of a connection: worth another try in a while. */
        LOST,
        /** A version saved outside the room changed the same lines. The room's text was kept. */
        CONFLICT,
    }

    /** The waits: the copy after the last change; a stored version once changes pause, and at least this often; without a room. */
    class Times(val keep: Long = 900, val store: Long = 10_000, val storeMax: Long = 60_000, val lost: Long = 60_000, val retry: Long = 1_000)

    private lateinit var room: LiveShare
    private var closed = false
    /** The stored version the room's text is known to include. */
    private var baseRevision = 0L
    private var baseText = ""
    /** Texts this room has been through, so an older one saved by another app isn't taken for a new edit. */
    private val seen = object : LinkedHashSet<Int>() {}
    private var keeping: Job? = null
    private var storing: Job? = null
    private var losing: Job? = null
    private var storeBy = 0L
    private val work = Mutex()

    val text get() = room.text
    val status get() = room.status
    val me get() = room.me
    val editor get() = room.editor
    /** Everyone else here. */
    val peers get() = room.peers.filter { it.id != room.me }
    /** Everyone here in one order for all of them, so each person has one colour on every screen. */
    val people: List<String> get() = room.peers.map { it.person }.distinct().sorted()
    val carets get() = room.carets
    val canUndo get() = room.canUndo
    val canRedo get() = room.canRedo
    fun undo() = room.undo()
    fun redo() = room.redo()
    fun select(anchor: Int, head: Int) = room.select(anchor, head)
    fun retry() = room.retry()

    /** The field went from [before] to [next]. Someone's words may have arrived that it doesn't show yet. Answers the text now. */
    fun type(before: String, next: String): String {
        val now = room.text
        val c = LiveShare.changed(before, next)
        if (before == now) room.edit(next)
        else if (c != null) {
            val from = TextMerge.follow(before, now, c.at)
            val to = maxOf(from, TextMerge.follow(before, now, c.at + c.remove))
            room.edit(now.substring(0, from) + c.insert + now.substring(to))
        }
        return room.text
    }

    private fun heard(e: LiveEvent) {
        if (closed) return
        when (e) {
            is LiveEvent.Text -> {
                seen += room.text.hashCode()
                if (seen.size > 2_000) seen.iterator().run { next(); remove() }
                on(Change.TEXT)
                keepSoon()
                if (room.isKeeper) storeSoon()
            }
            is LiveEvent.Saved -> storedElsewhere(e.live)
            LiveEvent.Conflict -> on(Change.CONFLICT)
            LiveEvent.Role -> if (room.editor != writes) over(Change.OVER)
            LiveEvent.Status, LiveEvent.People -> {
                if (room.status == LiveStatus.ENDED) return over(Change.OVER)
                if (e == LiveEvent.Status) watch()
                if (room.isKeeper) storeSoon()
                on(Change.PEOPLE)
            }
        }
    }

    private fun watch() {
        losing?.cancel()
        if (!closed && room.status != LiveStatus.LIVE && room.status != LiveStatus.WAITING) losing = scope.launch { delay(times.lost); over(Change.LOST) }
    }

    /** Done or the app going away: the copy now, and a stored version from whoever keeps them. */
    suspend fun save() {
        work.withLock { keep() }
        if (room.isKeeper) work.withLock { quietly { store() } }
    }

    /** Leaves the room; the copy and the stored version catch up first. */
    suspend fun close() {
        if (closed) return
        closed = true
        stop()
        val keeper = room.isKeeper
        work.withLock {
            keep()
            if (keeper) quietly { store() }
        }
        val others = room.settled && peers.any { it.editor }
        room.leave()
        // Someone who is still there saves this text too; sending it from here as well would only be an echo.
        letGo(resume = !others)
    }

    private fun over(why: Change) {
        if (closed) return
        closed = true
        stop()
        // What was typed here stays in the copy, and ordinary saving says what became of it.
        val text = room.text
        // No longer allowed to edit, with every word already in the room: nothing is left to send.
        val done = writes && room.given && (!room.editor || room.ended == LiveEnd.DENIED)
        scope.launch {
            work.withLock {
                keep(text)
                if (done) edits.copies.read(id)?.let { edits.stored(id, baseRevision, it.bytes) }
            }
            room.leave()
            // Typing goes on meanwhile: the copy holds all of it before whoever listens goes on from there.
            var last = text
            letGo(resume = true)
            while (room.text != last) {
                last = room.text
                keep(last)
                letGo(resume = true)
            }
            on(why)
        }
    }

    private fun stop() { keeping?.cancel(); storing?.cancel(); losing?.cancel() }

    private suspend fun letGo(resume: Boolean) {
        if (!writes) return
        edits.hold(id, false)
        if (resume && edits.isUnsent(id)) edits.sendSoon(id, 0)
    }

    private fun keepSoon() {
        if (!writes || closed) return
        keeping?.cancel()
        keeping = scope.launch { delay(times.keep); keeping = null; work.withLock { keep() } }
    }
    private suspend fun keep(text: String = room.text) { if (writes) quietly { edits.keep(id, text) } }

    private fun storeSoon() {
        if (closed || !writes || room.text == baseText) return
        val now = System.nanoTime() / 1_000_000
        if (storeBy == 0L) storeBy = now + times.storeMax
        storing?.cancel()
        // Listed before it runs, or one with no wait left would be cut short by the next change.
        val job = scope.launch(start = CoroutineStart.LAZY) {
            delay(minOf(times.store, storeBy - now).coerceAtLeast(0))
            // From here a new change waits its turn; it never cuts a save short.
            storing = null
            work.withLock { quietly { store() } }
        }
        storing = job
        job.start()
    }

    private suspend fun store(tries: Int = 3) {
        storeBy = 0
        val text = room.text
        if (text == baseText || !room.isKeeper) return
        try {
            baseRevision = edits.store(id, text, baseRevision, room.epoch)
            baseText = text
        } catch (e: CloudError) {
            if (e.code != "conflict" || tries <= 0) return storeSoon()
            takeOutside()
            return store(tries - 1)
        }
        if (room.text != text) storeSoon()
    }

    /** A version someone stored without being in the room. */
    private suspend fun takeOutside() {
        val (revision, theirs) = edits.newest(id, edits.copies.read(id)?.copy?.key ?: return)
        if (revision <= baseRevision) return
        val text = TextMerge.lf(theirs)
        val merged = if (text.hashCode() in seen) TextMerge.Merged(room.text, false) else TextMerge.merge(baseText, room.text, text)
        baseRevision = revision
        baseText = text
        if (merged.conflict) on(Change.CONFLICT)
        if (merged.text != room.text) room.edit(merged.text)
    }

    private fun storedElsewhere(live: Boolean) {
        if (!writes) return
        scope.launch {
            work.withLock {
                quietly {
                    if (closed || room.revision <= baseRevision) return@quietly
                    if (!live) {
                        if (room.isKeeper) { takeOutside(); storeSoon() }
                        return@quietly
                    }
                    val (revision, text) = edits.newest(id, edits.copies.read(id)?.copy?.key ?: return@quietly)
                    if (revision != room.revision) return@quietly
                    baseRevision = revision
                    baseText = TextMerge.lf(text)
                    edits.stored(id, revision, text.toByteArray(Charsets.UTF_8))
                }
            }
        }
    }

    private suspend fun quietly(work: suspend () -> Unit) {
        try { work() } catch (c: CancellationException) { throw c } catch (_: Exception) { if (!closed && room.isKeeper) storeSoon() }
    }

    companion object {
        /**
         * Joins the room of share [id], or answers null: editing together is off, or this isn't the moment. With [writes]
         * this phone keeps a copy the account may edit; without, [saved] is what is shown until the room answers.
         */
        suspend fun open(
            id: String, key: String, writes: Boolean, saved: String, edits: SharedEdits, scope: CoroutineScope, transport: WsTransport,
            times: Times = Times(), on: (Change) -> Unit,
        ): LiveFile? {
            var first: LiveTicket? = try { edits.ticket(id, !writes, null) } catch (c: CancellationException) { throw c } catch (_: Exception) { return null }
            val me = LiveFile(id, writes, edits, scope, times, on)
            var text = TextMerge.lf(saved)
            if (writes) {
                edits.hold(id, true)
                var held = true
                try {
                    // Everyone starts from the same version: what is unsent goes first, and the newest comes in.
                    if (edits.sync(id) !in setOf(CopyCheck.Current, CopyCheck.Saved, CopyCheck.Updated)) return null
                    val (revision, newest) = edits.newest(id, key)
                    me.baseRevision = revision
                    me.baseText = TextMerge.lf(newest)
                    text = TextMerge.lf(edits.copies.read(id)?.text ?: return null)
                    held = false
                } catch (c: CancellationException) {
                    throw c
                } catch (_: Exception) {
                    return null
                } finally {
                    if (held) edits.hold(id, false)
                }
            }
            me.room = LiveShare(
                id, key, text, if (writes) me.baseText else text, scope, transport,
                connect = { resume -> first?.also { first = null } ?: edits.ticket(id, !writes, resume) },
                retryMs = times.retry, on = me::heard,
            )
            me.watch()
            me.room.start()
            return me
        }
    }
}
