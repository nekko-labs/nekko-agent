package com.nekko.android.beyond

import com.nekko.android.data.Caller
import com.nekko.android.previews.PreviewLoader
import com.nekko.protocol.Channels
import com.nekko.protocol.RelayException
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.WaitingAutomation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

data class WaitingState(
    val runs: List<WaitingAutomation> = emptyList(),
    val loaded: Boolean = false,
    /** False on a computer that can't be answered from a phone yet: the question is answered there. */
    val supported: Boolean = true,
    val error: String? = null,
)

/**
 * One computer's automations that wait for the owner's yes (#5806), and the
 * answer. The iPhone's `WaitingAutomationsModel`. [caller] and [change] must
 * both refuse once another computer is the active one.
 */
class WaitingAutomationsController(
    private val caller: Caller,
    private val online: () -> Boolean,
    /** A signed change on the same computer, with the step-up when it asked for one. */
    private val change: suspend (String, List<JsonElement>, StepUpProof?) -> JsonElement,
) {
    private val _state = MutableStateFlow(WaitingState())
    val state: StateFlow<WaitingState> = _state.asStateFlow()
    private val reads = java.util.concurrent.atomic.AtomicInteger()

    suspend fun load() {
        val read = reads.incrementAndGet()
        // A slow, older read must not bring back a question that is gone.
        fun set(f: (WaitingState) -> WaitingState) = _state.update { if (read == reads.get()) f(it) else it }
        try {
            val runs = WaitingAutomation.list(caller.call(Channels.AUTOMATIONS_WAITING))
            set { WaitingState(runs, loaded = true) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if ((e as? RelayException)?.refusal?.code == "channel-denied") set { WaitingState(loaded = true, supported = false) }
            else set { it.copy(loaded = true, error = e.message.orEmpty()) }
        }
    }

    /** Send the owner's answer to exactly [question]: signed, never queued for later. */
    suspend fun answer(question: WaitingAutomation, yes: Boolean, text: String? = null, stepUp: StepUpProof? = null): WaitingAutomation.Reply {
        if (!online()) throw RelayException(ANSWER_OFFLINE)
        if (yes && question.block != null) throw RelayException(NOT_SHOWN)
        val reply = WaitingAutomation.Reply.from(change(Channels.WORKFLOW_ANSWER, listOf(question.answer(yes, text)), stepUp))
        load()
        return reply
    }

    /** Reads for the preview window: only this question's own files. */
    fun files(question: WaitingAutomation): PreviewLoader {
        val index = question.files.associate { it.path to it.index }
        return PreviewLoader(read = { r ->
            // A page in the question can't pull in another file: that one was never asked about.
            val i = index[(r.args.lastOrNull() as? JsonPrimitive)?.content].takeIf { r.channel == Channels.ARTIFACT_READ }
                ?: throw RelayException("Only the files in this question open here.")
            caller.call(Channels.AUTOMATIONS_FILE, JsonPrimitive(question.runId), JsonPrimitive(question.hash), JsonPrimitive(i))
        })
    }

    companion object {
        const val ANSWER_OFFLINE = "Reconnect to answer. An answer is never sent later."
        const val NOT_SHOWN = "This phone can’t show all of it. Answer it on the computer."
    }
}
