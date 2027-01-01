package com.nekko.android.beyond

import com.nekko.android.data.Caller
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.NewChatSpec
import com.nekko.protocol.AgentEvent
import com.nekko.protocol.Channels
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.Session
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.sendOptions
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The map's host on a real [ComputersRepository]: every call goes to the computer that was active when the
 * screen opened, and refuses once another one is, so a change never lands on the wrong computer.
 */
class RepoMapHost(private val repo: ComputersRepository, private val computerId: String?) : MapHost {
    override val activeId: String? get() = computerId
    override val linkEpoch: Long get() = repo.linkEpoch
    override fun online(): Boolean = repo.state.value.let { it.activeId == computerId && it.conn == RelayState.ONLINE }
    override val caller: Caller = repo.chatCaller(computerId)
    override fun computers(): List<MapComputer> = repo.state.value.computers.map { MapComputer(it.id, it.name, it.icon) }
    override fun peerCaller(id: String): Caller? = if (id == computerId) null else repo.callerFor(id)

    override suspend fun change(channel: String, args: List<JsonElement>, stepUp: StepUpProof?): JsonElement =
        repo.changeOn(computerId.orEmpty(), channel, args, stepUp)

    /** The model a chat here opens on, found once: the default one, or when that is an agent app, the first other one set up. */
    private var chosen: Pair<String, String>? = null

    private suspend fun brain(): Pair<String, String> {
        chosen?.let { return it }
        val s = repo.state.value
        val provider = s.defaults.defaultProviderId
        val model = s.defaults.defaultModelId
        // The kind is known only when the computer listed that provider; an unlisted one is used as it is, not guessed at.
        val kind = s.providers.firstOrNull { it.id == provider }?.kind
        if (provider != null && model != null && kind !in OWN_TOOLS) return (provider to model).also { chosen = it }
        for (p in s.providers) {
            if (!p.enabled || p.kind in OWN_TOOLS) continue
            val first = runCatching { repo.loadModels(p.id) }.getOrNull()?.firstOrNull() ?: continue
            return (p.id to first.id).also { chosen = it }
        }
        s.providers.firstOrNull { it.id == provider && it.kind in OWN_TOOLS }?.let { throw CannotDraft(it.label) }
        throw IllegalStateException("Choose a default model on your computer first.")
    }

    override suspend fun createChat(title: String): String {
        val (provider, model) = brain()
        val id = repo.createChat(NewChatSpec(provider, model, mode = "ask"), stillHere = { check(repo.state.value.activeId == computerId) { "This belongs to another computer." } })
        runCatching { repo.renameChat(id, title) }
        return id
    }

    override suspend fun send(chatId: String, text: String) {
        val (provider, model) = brain()
        caller.callWithTimeout(TURN_TIMEOUT_MS, Channels.CHAT_SEND, sendOptions(chatId, provider, model, text))
    }

    override suspend fun abort(chatId: String) {
        caller.call(Channels.CHAT_ABORT, JsonPrimitive(chatId))
    }

    override suspend fun session(chatId: String): Session? = Session.from(caller.call(Channels.SESSION_GET, JsonPrimitive(chatId)))

    override suspend fun setOptions(chatId: String, options: JsonObject) {
        caller.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(chatId), options)
    }

    override val events: Flow<AgentEvent> get() = repo.events

    private companion object {
        const val TURN_TIMEOUT_MS = 30 * 60_000L

        /** Agent apps bring their own tools, so their chats cannot draft an automation. */
        val OWN_TOOLS = setOf("claude-code", "acp-agent")
    }
}
