package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * What a composer holds before it is sent: a chat's, or New chat's (which also
 * keeps its model, folder, tool policy and effort). Photos are the
 * already-scaled JPEG data URLs the computer receives. The same shape as the
 * iPhone app's `Draft` (NekkoKit/Drafts.swift).
 */
data class Draft(
    val text: String = "",
    val skill: SkillSummary? = null,
    val images: List<String> = emptyList(),
    /** New chat only: the model, folder, tool policy and effort picked for it. */
    val providerId: String? = null,
    val modelId: String? = null,
    val workspaceId: String? = null,
    val mode: String? = null,
    val effort: String? = null,
    /** Why the computer turned this prompt down, when it came back from the outbox. */
    val refusal: String? = null,
    /** New chat only: the saved configuration picked for it; null for the computer's starred one. */
    val savedModeId: String? = null,
    /** New chat only: its other folders, beside [workspaceId]. */
    val supportingWorkspaceIds: List<String> = emptyList(),
    /** New chat only: its folders were picked by hand, so the starred ones don't join. "No folder" is a pick too. */
    val foldersChosen: Boolean = false,
    /** New chat only: the Advanced settings changed by hand, by their `session:setOptions` key ([NewChatStart]). */
    val options: Map<String, JsonElement> = emptyMap(),
    /**
     * New chat only: the skill picked on this computer for words that have since moved to another one
     * ([DraftStore.load]). It is picked again if they come back, and dropped if they were sent.
     */
    val parkedSkill: SkillSummary? = null,
) {
    /** Nothing worth keeping: no words, skill or photos, and no New chat choices. */
    val isEmpty: Boolean
        get() = text.isBlank() && skill == null && images.isEmpty() &&
            providerId == null && modelId == null && workspaceId == null && mode == null && effort == null && refusal == null &&
            savedModeId == null && supportingWorkspaceIds.isEmpty() && !foldersChosen && options.isEmpty() && parkedSkill == null

    /** Something to send: words, a skill or a photo. */
    val hasContent: Boolean get() = text.isNotBlank() || skill != null || images.isNotEmpty()

    /** [back] (a prompt the computer refused, or one taken back to edit) in front of what is typed now, so neither is lost. */
    fun merging(back: Draft): Draft = copy(
        text = if (text.isBlank()) back.text else back.text + "\n\n" + text,
        skill = skill ?: back.skill,
        images = (back.images + images).take(MAX_IMAGES),
        providerId = providerId ?: back.providerId,
        modelId = modelId ?: back.modelId,
        workspaceId = if (foldersChosen) workspaceId else workspaceId ?: back.workspaceId,
        mode = mode ?: back.mode,
        effort = effort ?: back.effort,
        refusal = back.refusal ?: refusal,
        savedModeId = savedModeId ?: back.savedModeId,
        supportingWorkspaceIds = if (foldersChosen) supportingWorkspaceIds else supportingWorkspaceIds.ifEmpty { back.supportingWorkspaceIds },
        foldersChosen = foldersChosen || back.foldersChosen,
        options = back.options + options,
    )

    /** Words or photos: what goes with the person when the active computer changes. */
    internal val travels: Boolean get() = text.isNotBlank() || images.isNotEmpty()

    /**
     * New chat's draft split for a move to another computer: the words and photos that go, and the
     * choices that stay, since the model, folder and skill are this computer's own.
     */
    internal fun parting(): Pair<Draft, Draft> =
        Draft(text = text, images = images, refusal = refusal) to
            copy(text = "", images = emptyList(), refusal = null, skill = null, parkedSkill = skill)

    /** [arriving] (the words from the computer just left, if any) put together with this computer's own choices. */
    internal fun receiving(arriving: Draft?): Draft {
        if (arriving == null) return copy(parkedSkill = null)
        val out = arriving.merging(copy(skill = skill ?: parkedSkill, parkedSkill = null))
        return out.copy(
            // An earlier copy of the same message is not a second one.
            text = if (arriving.text.startsWith(text)) arriving.text else if (text.startsWith(arriving.text)) text else out.text,
            images = (arriving.images + images).distinct().take(MAX_IMAGES),
        )
    }

    fun json(): JsonObject = buildJsonObject {
        parkedSkill?.let { put("parkedSkill", it.json()) }
        put("text", text)
        skill?.let { put("skill", it.json()) }
        if (images.isNotEmpty()) put("images", JsonArray(images.map(::JsonPrimitive)))
        providerId?.let { put("providerId", it) }
        modelId?.let { put("modelId", it) }
        workspaceId?.let { put("workspaceId", it) }
        mode?.let { put("mode", it) }
        effort?.let { put("effort", it) }
        refusal?.let { put("refusal", it) }
        savedModeId?.let { put("savedModeId", it) }
        if (supportingWorkspaceIds.isNotEmpty()) put("supportingWorkspaceIds", JsonArray(supportingWorkspaceIds.map(::JsonPrimitive)))
        if (foldersChosen) put("foldersChosen", true)
        if (options.isNotEmpty()) put("options", JsonObject(options))
    }

    companion object {
        /** As many photos as one prompt takes (the composer's limit). */
        const val MAX_IMAGES = 4

        /**
         * [words] handed to New chat (a shared text, a pull request's prompt), in front of what is already
         * [typed] there, so an unsent message is never replaced.
         */
        fun adding(words: String, typed: String): String = when {
            typed.isBlank() -> words
            words in typed -> typed
            else -> words + "\n\n" + typed
        }

        fun from(e: JsonElement?): Draft? {
            val o = e.obj() ?: return null
            return Draft(
                text = o.str("text") ?: "",
                skill = SkillSummary.from(o["skill"]),
                images = o["images"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } ?: emptyList(),
                providerId = o.str("providerId"),
                modelId = o.str("modelId"),
                workspaceId = o.str("workspaceId"),
                mode = o.str("mode"),
                effort = o.str("effort"),
                refusal = o.str("refusal"),
                savedModeId = o.str("savedModeId"),
                supportingWorkspaceIds = SavedModeOptions.strings(o["supportingWorkspaceIds"]).orEmpty(),
                foldersChosen = o.bool("foldersChosen"),
                options = NewChatStart.known(o["options"].obj().orEmpty()),
                parkedSkill = SkillSummary.from(o["parkedSkill"]),
            )
        }
    }
}

/** A skill as the phone keeps it in a draft: its name, description, category and source, never its instructions. */
fun SkillSummary.json(): JsonObject = buildJsonObject {
    put("name", name)
    put("description", description)
    put("category", category)
    put("source", source)
}
