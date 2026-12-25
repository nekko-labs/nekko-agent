package com.nekko.android.data

import com.nekko.android.chat.ChatController
import com.nekko.android.chat.TURN_TIMEOUT_MS
import com.nekko.protocol.AgentEvent
import com.nekko.protocol.Channels
import com.nekko.protocol.Draft
import com.nekko.protocol.DraftStore
import com.nekko.protocol.Effort
import com.nekko.protocol.ModelEffort
import com.nekko.protocol.supportedOverride
import com.nekko.protocol.NewChatStart
import com.nekko.protocol.OfflineFiles
import com.nekko.protocol.RelayException
import com.nekko.protocol.RemoteDefaults
import com.nekko.protocol.SavedModes
import com.nekko.protocol.Session
import com.nekko.protocol.SkillSummary
import com.nekko.protocol.json
import com.nekko.protocol.queuePrompt
import com.nekko.protocol.sendOptions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.util.UUID

/** The model, folder, tool policy and effort of a chat started while the computer was out of reach. */
data class NewChatSpec(
    val providerId: String,
    val modelId: String,
    val workspaceId: String? = null,
    val mode: String? = null,
    val effort: String? = null,
    /** The saved configuration picked for it; null for the computer's starred one. */
    val savedModeId: String? = null,
    /** The chat's other folders, beside [workspaceId]. */
    val supportingWorkspaceIds: List<String> = emptyList(),
    /** Its Advanced settings, by their `session:setOptions` key ([NewChatStart.toSend]). */
    val options: Map<String, JsonElement> = emptyMap(),
) {
    /**
     * Some of it can only be set with the fingerprint or screen lock: the prompt waits for that rather than go out in
     * a chat that may touch or read more than was chosen.
     */
    val needsConfirming: Boolean get() = supportingWorkspaceIds.isNotEmpty() || NewChatStart.needsConfirming(options)

    fun json(): JsonObject = buildJsonObject {
        put("providerId", providerId)
        put("modelId", modelId)
        workspaceId?.let { put("workspaceId", it) }
        mode?.let { put("mode", it) }
        effort?.let { put("effort", it) }
        savedModeId?.let { put("savedModeId", it) }
        if (supportingWorkspaceIds.isNotEmpty()) put("supportingWorkspaceIds", JsonArray(supportingWorkspaceIds.map(::JsonPrimitive)))
        if (options.isNotEmpty()) put("options", JsonObject(options))
    }

    companion object {
        fun from(e: JsonElement?): NewChatSpec? {
            val o = e as? JsonObject ?: return null
            val p = o.string("providerId") ?: return null
            val m = o.string("modelId") ?: return null
            return NewChatSpec(
                p, m, o.string("workspaceId"), o.string("mode"), o.string("effort"), o.string("savedModeId"),
                (o["supportingWorkspaceIds"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }.orEmpty(),
                NewChatStart.known((o["options"] as? JsonObject).orEmpty()),
            )
        }
    }
}

/**
 * A prompt written while the computer was out of reach (or whose send
 * dropped), waiting to be delivered. Its [id] is the `clientMessageId` the
 * computer remembers, so sending it again after a lost answer never runs it
 * twice. The iPhone's `OutboxItem`, same file shape.
 */
data class OutboxItem(
    val id: String,
    /** The chat it goes to: its id, or `new-<id>` for a chat started offline until the computer creates it. */
    val chatKey: String,
    /** The chat's id on the computer; null only for a new chat not created yet. */
    val chatId: String?,
    val text: String,
    val skill: SkillSummary? = null,
    val images: List<String> = emptyList(),
    /** Set for a chat started offline: what to create it with. */
    val newChat: NewChatSpec? = null,
    val createdAt: Long,
    /** Why the last try didn't get through (it is tried again); null before any try. */
    val lastError: String? = null,
) {
    /** The prompt as one line, as the transcript and the chat list show it. */
    val preview: String
        get() {
            val t = text.replace('\n', ' ').trim()
            if (skill != null) return "/${skill.name}" + if (t.isEmpty()) "" else " $t"
            if (t.isEmpty()) return if (images.size == 1) "1 photo" else "${images.size} photos"
            return t
        }

    /** The draft this prompt becomes when it is taken back (Edit) or refused. */
    fun asDraft(refusal: String? = null): Draft {
        val n = newChat.takeIf { startsOver }
        return Draft(text, skill, images, n?.providerId, n?.modelId, n?.workspaceId, n?.mode, n?.effort, refusal, n?.savedModeId, n?.supportingWorkspaceIds.orEmpty(),
            foldersChosen = n != null, options = n?.options.orEmpty())
    }

    /**
     * Taken back or refused, it goes to New chat: its chat doesn't exist, or may not have its settings yet (they wait
     * for the fingerprint), and the prompt must not land in that chat's box without them.
     */
    private val startsOver: Boolean get() = chatId == null || newChat?.needsConfirming == true

    /** Where that draft goes: the chat's message box, or New chat's ([startsOver]). */
    val draftKey: String get() = chatId?.takeUnless { startsOver } ?: DraftStore.NEW_CHAT

    fun json(): JsonObject = buildJsonObject {
        put("id", id)
        put("chatKey", chatKey)
        put("text", text)
        put("createdAt", createdAt)
        chatId?.let { put("chatId", it) }
        skill?.let { put("skill", it.json()) }
        if (images.isNotEmpty()) put("images", JsonArray(images.map(::JsonPrimitive)))
        newChat?.let { put("newChat", it.json()) }
        lastError?.let { put("lastError", it) }
    }

    companion object {
        fun from(e: JsonElement?): OutboxItem? {
            val o = e as? JsonObject ?: return null
            val item = OutboxItem(
                id = o.string("id") ?: return null,
                chatKey = o.string("chatKey") ?: return null,
                chatId = o.string("chatId"),
                text = o.string("text") ?: "",
                skill = SkillSummary.from(o["skill"]),
                images = (o["images"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } ?: emptyList(),
                newChat = NewChatSpec.from(o["newChat"]),
                createdAt = (o["createdAt"] as? JsonPrimitive)?.longOrNull ?: 0,
                lastError = o.string("lastError"),
            )
            // Nowhere to deliver it: kept out rather than tried forever.
            return item.takeUnless { it.chatId == null && it.newChat == null }
        }
    }
}

private fun JsonObject.string(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

/** What the outbox shows: what waits, which one is going now, and chats started offline the computer created. */
data class OutboxState(
    val items: List<OutboxItem> = emptyList(),
    /** Prompts an open chat is sending itself right now: on disk, but not shown as waiting. */
    val direct: Set<String> = emptySet(),
    /** The prompt being delivered now: its Edit and Delete wait until it is settled. */
    val sendingId: String? = null,
    /** Chats started offline that the computer has created: their `chatKey` → the chat's id. */
    val created: Map<String, String> = emptyMap(),
    /** Prompts waiting for the fingerprint or screen lock, which their chat's settings need. */
    val unconfirmed: Set<String> = emptySet(),
) {
    /** What waits to be delivered (not what an open chat is sending right now). */
    val waiting: List<OutboxItem> get() = items.filter { it.id !in direct }

    /** The prompts waiting for one chat (its id, or a new chat's key), oldest first. */
    fun waitingFor(chat: String): List<OutboxItem> = waiting.filter { it.chatKey == chat || it.chatId == chat }

    /** Chats started offline that the computer hasn't created yet, one item each. */
    val pendingNewChats: List<OutboxItem> get() = items.filter { it.chatId == null }.distinctBy { it.chatKey }
}

/**
 * One computer's outbox: prompts written offline (or whose send dropped),
 * saved to disk the moment they are added and delivered in order, one at a
 * time, when the computer is reachable again (on connect, on return to the
 * foreground, on a network change). A chat that is running gets the prompt in
 * its queue. Each prompt carries its `clientMessageId`, and it leaves the
 * outbox only when the computer's copy of the chat lists that id, so a
 * connection lost mid-send means "send again", never "maybe lost" or "twice".
 * When the computer refuses one (chat deleted, no model, …) it goes back to its
 * draft with the reason. Approvals and question answers are never queued. The
 * iPhone's `Outbox` (NekkoKit/Outbox.swift).
 */
class Outbox(
    private val files: OfflineFiles?,
    private val drafts: DraftStore,
    /** The live connection to the active computer, or null while it isn't online. */
    private val caller: () -> Caller?,
    private val defaults: () -> RemoteDefaults,
    private val scope: CoroutineScope,
    private val newId: () -> String = { UUID.randomUUID().toString() },
    private val now: () -> Long = System::currentTimeMillis,
    private val pollMs: Long = 500,
    private val confirmTimeoutMs: Long = 45_000,
    private val modelEffort: (Caller, ModelPick) -> ModelEffort? = { _, _ -> null },
) {
    private val _state = MutableStateFlow(OutboxState())
    val state: StateFlow<OutboxState> = _state.asStateFlow()

    /** Called after each delivery, with the chat's id. */
    @Volatile var onDelivered: ((OutboxItem, String) -> Unit)? = null

    /** Sends a call signed by this phone, asking for the fingerprint or screen lock; null when it can't sign. */
    @Volatile var sign: (suspend (channel: String, args: List<JsonElement>) -> JsonElement)? = null

    /** Whether the person can be asked now: nobody answers while the app is in the background or locked. */
    @Volatile var canAsk: () -> Boolean = { true }

    /** The ones the person said no to: asked again only by Send now (`flush(asking = true)`). */
    private val declined = HashSet<String>()

    private var computerId: String? = null
    @Volatile private var flushing = false
    /** The last `error` event per chat: the reason a `chat:send` the computer answered was not taken. */
    private val lastErrors = HashMap<String, String>()
    /** Per chat with a send waiting to be confirmed: woken by the computer's first event for it. */
    private val firstEvent = HashMap<String, Channel<Unit>>()

    fun newId(): String = newId.invoke()

    /** Show [computerId]'s outbox. */
    @Synchronized
    fun load(computerId: String?) {
        this.computerId = computerId
        lastErrors.clear()
        declined.clear()
        val v = computerId?.let { files?.load(it, FILE) } as? JsonObject
        val items = if (v != null && (v["v"] as? JsonPrimitive)?.longOrNull == VERSION) {
            (v["items"] as? JsonArray)?.mapNotNull { OutboxItem.from(it) } ?: emptyList()
        } else {
            emptyList()
        }
        _state.value = OutboxState(items = items)
    }

    /**
     * Put a prompt in the outbox, saved before this returns. [chatId] null with
     * [newChat] starts a chat there once the computer is back. [direct]: an
     * open chat is sending it itself; the outbox leaves it alone unless that
     * send drops ([endDirect]).
     */
    @Synchronized
    fun add(
        chatId: String?,
        text: String,
        skill: SkillSummary? = null,
        images: List<String> = emptyList(),
        newChat: NewChatSpec? = null,
        id: String = newId(),
        direct: Boolean = false,
    ): OutboxItem {
        val s = _state.value
        s.items.firstOrNull { it.id == id }?.let { existing ->
            if (!direct) _state.update { it.copy(direct = it.direct - id) }
            return existing
        }
        val item = OutboxItem(id, chatId ?: "new-$id", chatId, text, skill, images, newChat.takeIf { chatId == null }, now())
        _state.update { it.copy(items = it.items + item, direct = if (direct) it.direct + id else it.direct - id) }
        save()
        return item
    }

    /** The open chat's send of [id] got no answer: it waits like any other now. */
    @Synchronized
    fun endDirect(id: String) = _state.update { it.copy(direct = it.direct - id) }

    /** The computer's copy of [chatId] lists these ids: those prompts were delivered. */
    @Synchronized
    fun confirm(chatId: String, ids: List<String>) {
        val done = ids.toSet()
        val s = _state.value
        if (s.items.none { it.chatId == chatId && it.id in done && it.id != s.sendingId }) return
        _state.update { st ->
            st.copy(items = st.items.filterNot { it.chatId == chatId && it.id in done && it.id != st.sendingId }, direct = st.direct - done)
        }
        save()
    }

    /** The computer refused (or took) the open chat's send: it is settled there, not here. */
    @Synchronized
    fun drop(id: String) {
        val had = _state.value.items.any { it.id == id }
        _state.update { s -> s.copy(items = s.items.filterNot { it.id == id }, direct = s.direct - id) }
        if (had) save()
    }

    /** Delete: the prompt is dropped. False while it is being delivered. */
    @Synchronized
    fun remove(id: String): Boolean {
        val s = _state.value
        if (s.sendingId == id || id in s.direct || s.items.none { it.id == id }) return false
        _state.update { st -> st.copy(items = st.items.filterNot { it.id == id }) }
        save()
        return true
    }

    /**
     * Edit: the prompt goes back to its message box's draft (in front of
     * anything typed there). Returns the draft's key, or null while it is
     * being delivered.
     */
    @Synchronized
    fun takeBack(id: String): String? {
        val s = _state.value
        if (s.sendingId == id || id in s.direct) return null
        val item = s.items.firstOrNull { it.id == id } ?: return null
        drafts.handBack(item.draftKey, item.asDraft())
        _state.update { st -> st.copy(items = st.items.filterNot { it.id == id }) }
        save()
        return item.draftKey
    }

    /**
     * The computer's events: an `error` for a chat is the reason a send was turned down, and the
     * first event of any kind for a chat a send is waiting on means the computer started the turn,
     * so it has the prompt: that send's confirmation wakes to re-read the chat once.
     */
    fun onEvent(e: AgentEvent) {
        val wake = synchronized(this) {
            if (e is AgentEvent.Error) lastErrors[e.sessionId] = e.message
            // Only the first: a streaming reply sends many, and one re-read is enough.
            firstEvent.remove(e.sessionId)
        }
        wake?.trySend(Unit)
    }

    // ---- delivering ----

    internal sealed interface Outcome {
        data class Delivered(val chatId: String) : Outcome
        data class Refused(val reason: String) : Outcome
        /** It didn't get through (no connection, no answer yet): try again later. */
        data class Later(val why: String) : Outcome
        /** Try again now (the chat started running: it goes in the queue). */
        data object Again : Outcome
        /** Its chat's settings need the fingerprint, which wasn't given: it waits, with any prompt after it in that chat. */
        data class Unconfirmed(val why: String) : Outcome
    }

    /** The person wasn't asked, or said no. */
    private class NotConfirmed(reason: String) : Exception(reason)

    /** Deliver in the background (connect, foreground, network change, a new prompt). */
    fun flushSoon(asking: Boolean = false) {
        scope.launch { flush(asking) }
    }

    /**
     * Deliver what is waiting, oldest first, one at a time. Stops at the first
     * prompt that can't get through now; the next connect, foreground or
     * network change tries again. One whose chat needs the fingerprint holds
     * back only its own chat. [asking] (Send now) asks again after a no.
     */
    suspend fun flush(asking: Boolean = false) {
        if (asking) synchronized(this) { declined.clear() }
        val c = caller() ?: return
        synchronized(this) {
            if (flushing || _state.value.waiting.isEmpty()) return
            flushing = true
        }
        try {
            var again = 0
            val held = HashSet<String>()
            while (true) {
                if (caller() !== c) return
                val item = _state.value.waiting.firstOrNull { it.chatKey !in held && it.chatId !in held } ?: return
                _state.update { it.copy(sendingId = item.id) }
                when (val outcome = deliver(item, c)) {
                    is Outcome.Delivered -> {
                        val current = _state.value.items.firstOrNull { it.id == item.id } ?: item
                        synchronized(this) {
                            _state.update { s -> s.copy(items = s.items.filterNot { it.id == item.id }) }
                            save()
                        }
                        onDelivered?.invoke(current, outcome.chatId)
                        again = 0
                    }
                    is Outcome.Refused -> {
                        val current = _state.value.items.firstOrNull { it.id == item.id } ?: item
                        synchronized(this) {
                            drafts.handBack(current.draftKey, current.asDraft(refusal = outcome.reason))
                            _state.update { s -> s.copy(items = s.items.filterNot { it.id == item.id }) }
                            save()
                        }
                        again = 0
                    }
                    Outcome.Again -> {
                        if (again < 2) {
                            again++
                        } else {
                            update(item.id) { it.copy(lastError = BUSY) }
                            return
                        }
                    }
                    is Outcome.Later -> {
                        update(item.id) { it.copy(lastError = outcome.why) }
                        return
                    }
                    is Outcome.Unconfirmed -> {
                        held += item.chatKey
                        _state.value.items.firstOrNull { it.id == item.id }?.chatId?.let { held += it }
                        _state.update { it.copy(unconfirmed = it.unconfirmed + item.id) }
                        update(item.id) { it.copy(lastError = outcome.why) }
                    }
                }
                if (item.chatKey !in held) _state.update { it.copy(unconfirmed = it.unconfirmed - item.id) }
            }
        } finally {
            synchronized(this) { flushing = false }
            _state.update { it.copy(sendingId = null) }
        }
    }

    /** A call the computer may want signed: plain first (unless it always is), then with the fingerprint. */
    private suspend fun ask(item: OutboxItem, c: Caller, channel: String, args: List<JsonElement>): JsonElement {
        if (channel != Channels.SESSION_SET_SUPPORTING_WORKSPACES) {
            try {
                return c.call(channel, *args.toTypedArray())
            } catch (e: RelayException) {
                if (!e.fromComputer || e.refusal?.code != "proof-required") throw e
            }
        }
        val signed = sign
        if (signed == null || !canAsk() || synchronized(this) { item.id in declined }) throw NotConfirmed(NEEDS_CONFIRMING)
        return try {
            signed(channel, args)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val refusal = (e as? RelayException)?.refusal
            // The connection dropped, or the computer failed: that is no answer from the person.
            if (caller() !== c || (e is RelayException && refusal == null && (e.fromComputer || e.afterSend))) throw e
            synchronized(this) { declined += item.id }
            // No refusal: the fingerprint was cancelled or failed, or this phone has no screen lock; the message says which.
            throw NotConfirmed(if (refusal?.asksForStepUp == true) NEEDS_STEP_UP else listOfNotNull(e.message, TRY_AGAIN).joinToString(" "))
        }
    }

    /** Sets up a chat started offline whose settings need the fingerprint: all of it as chosen, or nothing is sent. */
    private suspend fun setUp(spec: NewChatSpec, item: OutboxItem, id: String, c: Caller) {
        var chat = Session.from(c.call(Channels.SESSION_GET, JsonPrimitive(id))) ?: return
        // Sent before (the answer was lost): nothing left to confirm.
        if (item.id in chat.clientMessageIds) return
        spec.savedModeId?.takeIf { it != chat.savedModeId }?.let { mode ->
            ask(item, c, Channels.SAVED_MODES_APPLY, SavedModes.applyArgs(id, mode))
            chat = Session.from(c.call(Channels.SESSION_GET, JsonPrimitive(id))) ?: return
        }
        val options = NewChatStart.missing(spec.options, chat) + startOptions(spec, c)
        ask(item, c, Channels.SESSION_SET_OPTIONS, listOf(JsonPrimitive(id), JsonObject(options)))
        if (spec.supportingWorkspaceIds.sorted() != chat.supportingWorkspaceIds.sorted()) {
            ask(item, c, Channels.SESSION_SET_SUPPORTING_WORKSPACES, listOf(JsonPrimitive(id), JsonArray(spec.supportingWorkspaceIds.map(::JsonPrimitive))))
        }
    }

    /** A chat started offline: its model, tool policy and the effort that model takes. */
    private fun startOptions(spec: NewChatSpec, c: Caller): JsonObject = buildJsonObject {
        put("providerId", spec.providerId)
        put("modelId", spec.modelId)
        spec.mode?.let { put("mode", it) }
        modelEffort(c, ModelPick(spec.providerId, spec.modelId)).supportedOverride(Effort.parse(spec.effort))?.let { put("effort", it.wire) }
    }

    private suspend fun deliver(item: OutboxItem, c: Caller): Outcome {
        var chatId = item.chatId
        if (chatId == null) {
            val spec = item.newChat ?: return Outcome.Refused(NO_CHAT)
            // Nobody to ask: it stays a chat to start, with its settings.
            if (spec.needsConfirming && (sign == null || !canAsk())) return Outcome.Unconfirmed(NEEDS_CONFIRMING)
            try {
                val made = c.call(Channels.SESSION_CREATE, *listOfNotNull(spec.workspaceId?.let(::JsonPrimitive)).toTypedArray())
                val s = Session.from(made) ?: return Outcome.Refused("Your computer didn’t create the chat.")
                // Saved before anything else, so trying again never makes a second chat.
                synchronized(this) {
                    _state.update { st ->
                        st.copy(
                            items = st.items.map { if (it.chatKey == item.chatKey) it.copy(chatId = s.id) else it },
                            created = st.created + (item.chatKey to s.id),
                        )
                    }
                    save()
                    drafts.move(item.chatKey, s.id)
                }
                chatId = s.id
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                return outcome(e)
            }
        }
        val id = chatId ?: return Outcome.Refused(NO_CHAT)
        try {
            val spec = item.newChat
            if (spec != null && spec.needsConfirming) setUp(spec, item, id, c)
            else if (spec != null) {
                spec.savedModeId?.let { mode ->
                    // The configuration goes on first, so what was set on top of it still wins.
                    try {
                        c.call(Channels.SAVED_MODES_APPLY, *SavedModes.applyArgs(id, mode).toTypedArray())
                    } catch (e: RelayException) {
                        if (!e.fromComputer) throw e
                        // It needs the fingerprint or screen lock, or was deleted meanwhile: the prompt still goes, and says so.
                        update(item.id) { it.copy(lastError = if (e.refusal?.code == "proof-required") MODE_NOT_RAISED else e.message) }
                    }
                }
                // A chat started offline: its model and tool policy (again on a retry, which changes nothing).
                val withMode = JsonObject(spec.options + startOptions(spec, c))
                try {
                    c.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(id), withMode)
                } catch (e: RelayException) {
                    // A mode above the computer's default needs the fingerprint or screen lock, which a
                    // prompt sent from the queue can't ask for: it goes out under the default mode instead.
                    if (spec.mode == null || e.refusal?.code != "proof-required") throw e
                    c.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(id), JsonObject(withMode - "mode"))
                    update(item.id) { it.copy(lastError = MODE_NOT_RAISED) }
                }
            }
            val session = Session.from(c.call(Channels.SESSION_GET, JsonPrimitive(id))) ?: return Outcome.Refused(DELETED)
            // Never deliver a stale text-outbox prompt into an image chat (including a chat converted elsewhere).
            if (session.chatType == "image") return Outcome.Refused("Image prompts cannot use the text outbox. Reconnect and send from the image chat.")
            // Sent before (the answer was lost): delivered.
            if (item.id in session.clientMessageIds) return Outcome.Delivered(id)
            if (session.running) {
                val queued = Session.from(c.call(Channels.CHAT_QUEUE, JsonPrimitive(id), queuePrompt(item.text, item.skill, item.images, item.id)))
                if (queued != null && item.id in queued.clientMessageIds) return Outcome.Delivered(id)
                return Outcome.Refused(if (queued == null) DELETED else "Your computer didn’t take this prompt.")
            }
            // A chat started offline runs on the model picked for it; any other on its own, else the default.
            val (p, m) = item.newChat?.let { it.providerId to it.modelId } ?: ChatController.resolveModel(session, defaults())
            if (p == null || m == null) return Outcome.Refused("No model chosen for this chat. Set a default model on your computer.")
            synchronized(this) { lastErrors.remove(id) }
            // `chat:send` answers when the whole turn ends (maybe hours): the prompt counts as delivered once the chat lists its id.
            val send = CompletableDeferred<Throwable?>()
            // The chat is re-read when the computer's first event for it arrives (it has started the
            // turn, so it has the prompt), when `chat:send` answers, or else on a backoff
            // (pollMs, x2, x4, x8, then x8), not the whole chat twice a second.
            val wake = Channel<Unit>(Channel.CONFLATED)
            synchronized(this) { firstEvent[id] = wake }
            val job = scope.launch {
                try {
                    c.callWithTimeout(TURN_TIMEOUT_MS, Channels.CHAT_SEND, sendOptions(id, p, m, item.text, item.skill, item.images, item.id))
                    send.complete(null)
                } catch (e: CancellationException) {
                    send.complete(e)
                    throw e
                } catch (e: Exception) {
                    send.complete(e)
                } finally {
                    wake.trySend(Unit)
                }
            }
            var waited = 0L
            var step = pollMs
            try {
                while (true) {
                    withTimeoutOrNull(step) { wake.receive() }
                    waited += step
                    step = minOf(step * 2, pollMs * 8)
                    val finished = send.isCompleted
                    try {
                        val s = Session.from(c.call(Channels.SESSION_GET, JsonPrimitive(id))) ?: return Outcome.Refused(DELETED)
                        if (item.id in s.clientMessageIds) return Outcome.Delivered(id)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        if (!finished) return outcome(e)
                    }
                    if (finished) {
                        val error = send.await()
                            // Answered, and the chat doesn't have it: the computer turned it down.
                            ?: return Outcome.Refused(synchronized(this) { lastErrors[id] } ?: "Your computer didn’t start this prompt.")
                        if (error is RelayException && error.fromComputer && error.message.orEmpty().contains("already", ignoreCase = true)) return Outcome.Again
                        return outcome(error)
                    }
                    if (waited >= confirmTimeoutMs) {
                        return Outcome.Later("No answer from your computer yet.")
                    }
                }
            } finally {
                synchronized(this) { if (firstEvent[id] === wake) firstEvent.remove(id) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: NotConfirmed) {
            return Outcome.Unconfirmed(e.message.orEmpty())
        } catch (e: Exception) {
            return outcome(e)
        }
    }

    private fun update(id: String, change: (OutboxItem) -> OutboxItem) = synchronized(this) {
        if (_state.value.items.none { it.id == id }) return@synchronized
        _state.update { s -> s.copy(items = s.items.map { if (it.id == id) change(it) else it }) }
        save()
    }

    private fun save() {
        val id = computerId ?: return
        val f = files ?: return
        f.save(id, FILE, buildJsonObject {
            put("v", VERSION)
            put("items", JsonArray(_state.value.items.map { it.json() }))
        })
    }

    companion object {
        const val FILE = "outbox"
        const val VERSION = 1L

        /** A refusal when the computer answered with an error; otherwise try again later. */
        internal fun outcome(e: Throwable): Outcome {
            if (e is RelayException && e.fromComputer) return Outcome.Refused(if (e.refusedClientMessageId) NEEDS_UPDATE else e.message.orEmpty())
            return Outcome.Later(e.message ?: "Couldn’t reach your computer.")
        }

        private const val NO_CHAT = "This prompt has no chat to go to."
        private const val DELETED = "This chat was deleted on your computer."
        const val BUSY = "Your computer is busy with this chat. It will be sent when it’s free."

        /**
         * A computer from before exactly-once delivery: the outbox never sends
         * without the id (a resend could run twice), so the prompt goes back to
         * its draft, saying why.
         */
        const val NEEDS_UPDATE = "Update Nekko Agent on your computer to send prompts written offline. Send it again from here."

        /** A waiting chat's settings the computer takes only with the fingerprint or screen lock. */
        const val NEEDS_CONFIRMING = "This chat’s settings need your fingerprint or screen lock. Tap Send now to confirm them."

        const val TRY_AGAIN = "Tap Send now to try again."

        /** They also need the computer's second factor, which a waiting prompt has no sheet for. */
        const val NEEDS_STEP_UP = "Your computer wants a security key or code for this chat’s settings. Tap Edit to start it from New chat."

        /** A chat started offline asked for fewer approvals than the computer's default. */
        const val MODE_NOT_RAISED =
            "Sent with your computer’s default approvals: allowing fewer needs your fingerprint or screen lock, which a queued prompt can’t ask for. Change it in the chat."
    }
}
