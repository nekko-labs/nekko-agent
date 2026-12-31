package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * An automation the agent drafted in a chat, as a phone receives it in `toolResult.automation` (#5804).
 * `draft` holds only what `workflow:create` takes from a phone, so it is sent back as it came. A `change`
 * is laid over the automation the phone reads with `automations:flow`, unless its `updatedAt` is another by then.
 */
sealed interface AutomationProposal {
    val at: Long

    /** Something in it was left out or hidden: it is answered on the computer. */
    val atComputer: Boolean

    data class New(override val at: Long, val draft: JsonObject, val refused: String?, override val atComputer: Boolean) : AutomationProposal {
        val name: String get() = (draft["name"] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
    }

    data class Change(
        override val at: Long, val workflowId: String, val name: String, val updatedAt: Long?, val patch: JsonObject, override val atComputer: Boolean,
    ) : AutomationProposal

    companion object {
        fun from(v: JsonElement?): AutomationProposal? {
            val o = v.obj() ?: return null
            val at = o.long("at") ?: 0
            val atComputer = o.bool("atComputer")
            return when (o.str("kind")) {
                "new" -> New(at, o["draft"].obj() ?: return null, o.str("refused")?.takeIf { it.isNotBlank() }, atComputer)
                "change" -> Change(at, o.str("workflowId") ?: return null, o.str("name").orEmpty(), o.long("updatedAt"), o["patch"].obj() ?: return null, atComputer)
                else -> null
            }
        }

        /** Whether a later proposal in the chat stands in for this one (`replacedLater`). */
        fun replacedLater(messages: List<ChatMessage>, callId: String, proposal: AutomationProposal): Boolean {
            fun key(p: AutomationProposal) = when (p) {
                is Change -> "id:${p.workflowId}"
                is New -> "name:${p.name.trim().lowercase()}"
            }
            val at = messages.indexOfFirst { it.toolResult?.toolCallId == callId }
            return at >= 0 && messages.drop(at + 1).any { m -> m.toolResult?.automation?.let { key(it) == key(proposal) } == true }
        }
    }
}

/** What the person did with a draft: written on the chat so every device shows the same. */
data class AutomationAnswer(val did: String, val workflowId: String? = null) {
    fun json(): JsonObject = buildJsonObject {
        put("did", did)
        workflowId?.let { put("workflowId", it) }
    }

    companion object {
        const val KEPT = "kept"
        const val ON = "on"
        const val DISMISSED = "dismissed"

        fun map(v: JsonElement?): Map<String, AutomationAnswer> = v.obj()?.mapNotNull { (call, a) ->
            val o = a.obj() ?: return@mapNotNull null
            val did = o.str("did")?.takeIf { it == KEPT || it == ON || it == DISMISSED } ?: return@mapNotNull null
            call to AutomationAnswer(did, o.str("workflowId"))
        }?.toMap().orEmpty()

        /** `session:setOptions [chatId, { automationAnswers: { [callId]: answer } }]`'s options: only this one. */
        fun options(callId: String, answer: AutomationAnswer): JsonObject = buildJsonObject {
            put("automationAnswers", buildJsonObject { put(callId, answer.json()) })
        }
    }
}

/** `automations:flow [workflowId]`: one automation to draw, and its newest runs. */
data class AutomationFlow(val workflow: JsonObject, val runs: List<JsonObject>) {
    val id: String get() = workflow.str("id").orEmpty()
    val updatedAt: Long? get() = workflow.long("updatedAt")
    val name: String get() = workflow.str("name").orEmpty()
    /** One that only waits its turn has nothing to tell yet. */
    val newestRun: JsonObject? get() = runs.firstOrNull { it.str("status") != "queued" }

    companion object {
        /** Null when the computer has no such automation (`null`) or answers something else. */
        fun from(v: JsonElement?): AutomationFlow? {
            val o = v.obj() ?: return null
            val w = o["workflow"].obj() ?: return null
            return AutomationFlow(w, o["runs"].arr().orEmpty().mapNotNull { it as? JsonObject })
        }
    }
}

/** What Keep does with a change and the automation as it is now. */
sealed interface KeepResult {
    /** The `workflow:update` patch: only what the change touches. */
    data class Patch(val patch: JsonObject) : KeepResult

    /** It was changed after this was proposed (or a step the change keeps is gone): ask again. */
    data object Stale : KeepResult
}

object FlowChange {
    private fun JsonObject.objects(k: String) = this[k].arr().orEmpty().mapNotNull { it as? JsonObject }

    /**
     * Keep (`keepProposal`): lay the change over [live]. Only the fields that change; `triggers` replacing the
     * starts that `replacedByStart` names; `steps` the whole new list, each hidden marker sent back untouched.
     */
    fun keep(p: AutomationProposal.Change, live: AutomationFlow): KeepResult {
        if (live.updatedAt != p.updatedAt) return KeepResult.Stale
        val steps = p.patch["steps"].arr()?.map { e ->
            FlowModel.editedStep(live.workflow.objects("steps"), e as? JsonObject ?: return KeepResult.Stale) ?: return KeepResult.Stale
        }
        val triggers = p.patch["triggers"].arr()?.let { added ->
            live.workflow.objects("triggers").filter { !FlowModel.replacedByStart(it) } + added.mapNotNull { it as? JsonObject }
        }
        val out = JsonObject(
            p.patch.filterKeys { it != "steps" && it != "triggers" } +
                (triggers?.let { mapOf("triggers" to JsonArray(it)) } ?: emptyMap()) +
                (steps?.let { mapOf("steps" to JsonArray(it)) } ?: emptyMap()),
        )
        return KeepResult.Patch(out)
    }

    /** Turn on: the draft as it came, on. */
    fun turnOn(p: AutomationProposal.New): JsonObject = JsonObject(p.draft + ("enabled" to JsonPrimitive(true)))

    /** `workflow:update`'s arguments. */
    fun updateArgs(p: AutomationProposal.Change, patch: JsonObject): List<JsonElement> = listOf(JsonPrimitive(p.workflowId), patch)

    /** `workflow:create`'s arguments. */
    fun createArgs(p: AutomationProposal.New): List<JsonElement> = listOf(turnOn(p))

    /** The reply of `workflow:create`: the new automation's id, when it says one. */
    fun createdId(reply: JsonElement?): String? = reply.obj()?.let { it.str("id") ?: it["workflow"].obj()?.str("id") }

    /** `workflow:create` or `workflow:update` was answered with nothing: it was not saved. */
    fun saved(reply: JsonElement?): Boolean = reply != null && reply !is JsonNull
}

/**
 * The reply bubble: only the words since the last tool, without the marks a short bubble has no use for
 * (`plain` in kittChat.ts).
 */
fun plainReply(s: String): String =
    s.replace("**", "").replace("__", "").replace("`", "").lines().joinToString("\n") { it.replace(Regex("^#+\\s*"), "") }.trim()
