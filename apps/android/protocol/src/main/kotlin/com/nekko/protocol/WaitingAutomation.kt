package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * One run that waits for the owner's yes, as `automations:waiting` sends it
 * (#5806): all of the question, or [block] with why the phone was not sent all
 * of it. The iPhone's `WaitingAutomation`.
 */
data class WaitingAutomation(
    val runId: String,
    val workflowId: String,
    val name: String,
    val step: String,
    /** Names this exact question. An answer carries it, so a yes never covers another one. */
    val hash: String,
    val text: String,
    val askedAt: Long,
    val expiresAt: Long?,
    val files: List<File>,
    val editable: Boolean,
    /** It asks again because a file changed after it asked. */
    val changed: Boolean,
    /** Why there is no yes from this phone, or null. */
    val block: Block?,
) {
    /** Why this phone can't show all of what it asks. A yes covers all of it, so none is offered then. */
    sealed interface Block {
        /** Part of it looks like a password or key, so it stayed on the computer. */
        data object Hidden : Block

        /** A file is too large to send. */
        data object Size : Block

        /** This app can't open that kind of file. */
        data class Kind(val name: String) : Block

        /** A reason from a newer computer. */
        data object Other : Block
    }

    /** [index] is its place in the question: what `automations:file` is asked for. */
    data class File(val index: Int, val name: String, val size: Long, val block: Block?) {
        /** The path the preview window opens it by; only the question's own files have one. */
        val path: String get() = "/$index/$name"
        val link: ChatPreviewLink get() = ChatPreviewLink(ChatPreviewLink.Target.Artifact(path), name, "", ArtifactKind.ofPath(name))
    }

    /** `workflow:answer`'s argument. [edited] goes along with a yes only when the owner may change the text and did. */
    fun answer(yes: Boolean, edited: String? = null): JsonObject = buildJsonObject {
        put("runId", runId)
        put("hash", hash)
        put("yes", yes)
        if (yes && editable && edited != null && edited.trim() != text) put("text", edited)
    }

    /** What became of an answer. The first one counts, from the computer or any phone. */
    enum class Reply {
        COUNTED, ANSWERED, EXPIRED, CHANGED;

        companion object {
            fun from(v: JsonElement?): Reply {
                val o = v.obj()
                return when {
                    o?.bool("ok") == true -> COUNTED
                    o?.str("why") == "expired" -> EXPIRED
                    o?.str("why") == "changed" -> CHANGED
                    else -> ANSWERED
                }
            }
        }
    }

    companion object {
        private fun block(o: JsonObject): Block? = when {
            !o.isSet("blocked") -> null
            o.str("blocked") == "hidden" -> Block.Hidden
            o.str("blocked") == "size" -> Block.Size
            else -> Block.Other
        }

        fun from(v: JsonElement?): WaitingAutomation? {
            val o = v.obj() ?: return null
            val hash = o.str("hash")?.ifEmpty { null } ?: return null
            val files = o["files"].arr().orEmpty().mapIndexed { i, e ->
                val f = e.obj() ?: JsonObject(emptyMap())
                val name = f.str("name").orEmpty()
                File(i, name, f.long("size") ?: 0, block(f) ?: if (ArtifactKind.ofPath(name) == null) Block.Kind(name) else null)
            }
            val whole = o.str("text") != null && o["files"] is JsonArray
            return WaitingAutomation(
                runId = o.str("runId") ?: return null, workflowId = o.str("workflowId").orEmpty(), name = o.str("name").orEmpty(),
                step = o.str("step").orEmpty(), hash = hash, text = o.str("text").orEmpty(), askedAt = o.long("askedAt") ?: 0,
                expiresAt = o.long("expiresAt"), files = files, editable = o.bool("editable"), changed = o.bool("changed"),
                block = block(o) ?: files.firstNotNullOfOrNull { it.block } ?: if (whole) null else Block.Other,
            )
        }

        fun list(v: JsonElement?): List<WaitingAutomation> = v.arr().orEmpty().mapNotNull(::from)
    }
}
