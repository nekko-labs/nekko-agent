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
    override fun online(): Boolean = repo.state.value.let { it.activeId == computerId && it.conn == RelayState.ONLINE }
    override val caller: Caller = repo.chatCaller(computerId)
    override fun computers(): List<MapComputer> = repo.state.value.computers.map { MapComputer(it.id, it.name, it.icon) }
    override fun peerCaller(id: String): Caller? = if (id == computerId) null else repo.callerFor(id)

    override suspend fun change(channel: String, args: List<JsonElement>, stepUp: StepUpProof?): JsonElement =
        repo.changeOn(computerId.orEmpty(), channel, args, stepUp)

    override suspend fun createChat(title: String): String {
        val defaults = repo.state.value.defaults
        val provider = defaults.defaultProviderId
        val model = defaults.defaultModelId
        if (provider == null || model == null) throw IllegalStateException("Choose a default model on your computer first.")
        val id = repo.createChat(NewChatSpec(provider, model, mode = "ask"), stillHere = { check(repo.state.value.activeId == computerId) { "This belongs to another computer." } })
        runCatching { repo.renameChat(id, title) }
        return id
    }

    override suspend fun send(chatId: String, text: String) {
        val defaults = repo.state.value.defaults
        val provider = defaults.defaultProviderId
        val model = defaults.defaultModelId
        if (provider == null || model == null) throw IllegalStateException("Choose a default model on your computer first.")
        caller.callWithTimeout(TURN_TIMEOUT_MS, Channels.CHAT_SEND, sendOptions(chatId, provider, model, text))
    }

    override suspend fun session(chatId: String): Session? = Session.from(caller.call(Channels.SESSION_GET, JsonPrimitive(chatId)))

    override suspend fun setOptions(chatId: String, options: JsonObject) {
        caller.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(chatId), options)
    }

    override val events: Flow<AgentEvent> get() = repo.events

    private companion object {
        const val TURN_TIMEOUT_MS = 30 * 60_000L
    }
}
