package com.nekko.protocol

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Where the phone keeps what it must not lose while the computer is out of
 * reach: each computer's drafts and outbox, one small JSON file each. The app
 * keeps them in its no-backup directory, deleted with Forget; tests use memory.
 */
interface OfflineFiles {
    fun load(computerId: String, name: String): JsonElement?
    fun save(computerId: String, name: String, value: JsonElement)
    /** Forget: every file of this computer. */
    fun remove(computerId: String)
    /** One file of this computer (a saved chat that left the phone). */
    fun removeFile(computerId: String, name: String) {}
}

/**
 * The active computer's drafts: one per chat, plus New chat's under [NEW_CHAT].
 * Saved shortly after each edit (and at once when a photo is added or removed,
 * a draft is cleared or the app leaves the screen), so a draft survives leaving
 * the chat and Android ending the app. A draft is cleared only once its prompt is sent or in the outbox,
 * which is saved first. The iPhone's `DraftStore`, same file shape.
 *
 * New chat is one composer for the whole phone, so its words and photos follow the active computer
 * (opening a chat on another one makes that one active). They used to stay behind, out of sight until
 * that computer was active again.
 */
class DraftStore(
    private val files: OfflineFiles?,
    private val scope: CoroutineScope,
    private val debounceMs: Long = 500,
) {
    private val _drafts = MutableStateFlow<Map<String, Draft>>(emptyMap())
    val drafts: StateFlow<Map<String, Draft>> = _drafts.asStateFlow()

    /** Whose drafts these are; null before a computer is connected. */
    var computerId: String? = null
        private set
    private var saveJob: Job? = null

    /** Show [computerId]'s drafts, saving the previous computer's first and bringing New chat's unsent message along. */
    @Synchronized
    fun load(computerId: String?) {
        flush()
        val left = this.computerId
        val leftBehind = _drafts.value
        this.computerId = computerId
        if (computerId == null) {
            _drafts.value = emptyMap()
            return
        }
        val v = (files?.load(computerId, FILE) as? JsonObject)?.takeIf { it.long("v") == VERSION }
        val stored = v?.get("drafts").obj()?.mapNotNull { (key, d) -> Draft.from(d)?.takeUnless { it.isEmpty }?.let { key to it } }?.toMap().orEmpty()
        val moved = leftBehind[NEW_CHAT]?.takeIf { left != computerId && it.travels }?.parting()
        _drafts.value = stored.withNew((stored[NEW_CHAT] ?: Draft()).receiving(moved?.first))
        if (moved == null) return
        // Written here before it is taken from there, so ending the app in between never loses it.
        flush()
        left?.let { write(it, leftBehind.withNew(moved.second)) }
    }

    fun draft(key: String): Draft = _drafts.value[key] ?: Draft()

    /**
     * Keep what the composer holds now; saved after a short pause in typing.
     * Adding or removing a photo is a single edit, so it is written at once:
     * Android ending the app during the typing pause must not lose it (#2043).
     */
    @Synchronized
    fun set(key: String, draft: Draft) {
        val next = draft.takeUnless { it.isEmpty }
        val before = _drafts.value[key]
        if (before == next) return
        _drafts.value = if (next == null) _drafts.value - key else _drafts.value + (key to next)
        if (before?.images.orEmpty() != next?.images.orEmpty()) flush() else scheduleSave()
    }

    /** The prompt was sent (or is in the outbox now), or the user cleared it. */
    @Synchronized
    fun clear(key: String) {
        if (key !in _drafts.value) return
        _drafts.value = _drafts.value - key
        flush()
    }

    /** A prompt the computer refused (or one taken back to edit) comes back, in front of anything typed since. */
    @Synchronized
    fun handBack(key: String, back: Draft) {
        _drafts.value = _drafts.value + (key to draft(key).merging(back))
        flush()
    }

    /** Move a draft to another key (a chat created from New chat got its id). */
    @Synchronized
    fun move(from: String, to: String) {
        val d = _drafts.value[from] ?: return
        _drafts.value = _drafts.value - from + (to to (_drafts.value[to] ?: Draft()).merging(d))
        flush()
    }

    /** Write now: the app is going to the background, or the computer changes. */
    @Synchronized
    fun flush() {
        saveJob?.cancel()
        saveJob = null
        computerId?.let { write(it, _drafts.value) }
    }

    private fun write(id: String, drafts: Map<String, Draft>) {
        files?.save(id, FILE, buildJsonObject {
            put("v", VERSION)
            put("drafts", JsonObject(drafts.mapValues { it.value.json() }))
        })
    }

    private fun Map<String, Draft>.withNew(draft: Draft) = if (draft.isEmpty) this - NEW_CHAT else this + (NEW_CHAT to draft)

    private fun scheduleSave() {
        saveJob?.cancel()
        saveJob = scope.launch {
            if (debounceMs > 0) delay(debounceMs)
            flush()
        }
    }

    companion object {
        /** New chat's draft. */
        const val NEW_CHAT = "new"
        const val FILE = "drafts"
        /** Bumped when the shape changes; an older or newer file is ignored, not misread. */
        const val VERSION = 1L
    }
}
