package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/**
 * New chat's settings before the chat exists (#5724): the computer's starred configuration, the one picked over it,
 * and what was changed by hand. [session] is the chat they would make, so New chat shows the same Advanced rows an
 * open chat does; [toSend] is what the computer is asked for once it exists. The iPhone's twin is
 * `NewChatStart.swift`; change both together.
 */
data class NewChatStart(
    /** The configuration the computer starts every chat in. */
    val starred: SavedMode? = null,
    /** The one picked for this chat, applied over it; the starred one counts as none. */
    private val pick: SavedMode? = null,
    /** The model picked runs in the cloud: a configuration can't then block the internet. */
    val cloudModel: Boolean = false,
    /** The settings changed by hand, by their `session:setOptions` key. */
    val options: Map<String, JsonElement> = emptyMap(),
    val mode: String? = null,
    val effort: String? = null,
    val workspaceId: String? = null,
    val supportingWorkspaceIds: List<String> = emptyList(),
) {
    val picked: SavedMode? get() = pick?.takeIf { it.id != starred?.id }
    val configuration: SavedMode? get() = picked ?: starred

    /** The chat as the configurations alone would start it. */
    private fun base(): MutableMap<String, JsonElement> {
        // A chat that never chose starts on Fusion, in its own worktree.
        val o = mutableMapOf<String, JsonElement>(
            "id" to JsonPrimitive("new-chat"), "title" to JsonPrimitive(""), "executionMode" to JsonPrimitive("worktree"),
            "autoModel" to JsonPrimitive(true), "autoProviderSwitch" to JsonPrimitive(true),
        )
        starred?.let {
            put(it.options, o, cloudModel = false)
            // Incognito is a choice for one chat: no chat starts in it by itself.
            o["incognito"] = JsonPrimitive(false)
            // An offline chat stays on its model.
            if (it.options.offline && it.options.models != ModelScope.FUSION) o["autoModel"] = JsonPrimitive(false)
        }
        picked?.let {
            val place = o.getValue("executionMode")
            put(it.options, o, cloudModel)
            // A Sandbox is set up on the computer: a configuration picked here leaves where the chat runs.
            if (it.options.executionMode == "sandbox") o["executionMode"] = place
        }
        configuration?.let { o["savedModeId"] = JsonPrimitive(it.id) }
        return o
    }

    private fun made(o: Map<String, JsonElement>): Session = requireNotNull(Session.from(JsonObject(o)))

    /** The chat these choices make, with no messages yet. */
    val session: Session
        get() {
            val o = base()
            o += options
            // A Sandbox works on its own copy: there is no worktree to choose.
            val own = options["gitIsolation"].flag()
            if (own != null && o["executionMode"].text() != "sandbox") o["executionMode"] = JsonPrimitive(if (own) "worktree" else "unified")
            mode?.let { o["mode"] = JsonPrimitive(it) }
            effort?.let { o["effort"] = JsonPrimitive(it) }
            workspaceId?.let { o["workspaceId"] = JsonPrimitive(it) }
            if (supportingWorkspaceIds.isNotEmpty()) o["supportingWorkspaceIds"] = list(supportingWorkspaceIds)
            return made(o)
        }

    /** What was changed from the configuration, in words ("memory", "approvals"); empty for a chat with none. */
    val changed: List<String>
        get() {
            if (configuration == null) return emptyList()
            fun of(s: Session) = SavedModes.optionsOf(s, PcSettings.ChatMode.GUARDRAILS, null)
            return SavedModes.differences(of(made(base())), of(session))
        }

    /** The set choices no summary of a configuration names, in words, for Simple's last line: none is a surprise. */
    val alsoSet: List<String>
        get() {
            val s = session
            fun count(n: Int, one: String, many: String) = if (n == 0) null else "$n ${if (n == 1) one else many}"
            return listOfNotNull(
                "no worktree".takeIf { s.executionMode == "unified" },
                "other chats not read".takeIf { s.readOtherChats == false },
                count(s.approachSkills.orEmpty().size, "skill", "skills"),
                count(s.savedPromptIds.size, "saved prompt", "saved prompts"),
                count(s.disabledMcpServers.orEmpty().size, "MCP server off", "MCP servers off"),
                count(s.disabledConnectors.orEmpty().size, "connector off", "connectors off"),
                "orchestration".takeIf { "orchestrationMode" in options },
            )
        }

    /**
     * The choices, with a picked configuration's own privacy spelled out: were the computer to turn the
     * configuration down, the chat must not go ahead without it.
     */
    val toSend: Map<String, JsonElement>
        get() {
            val c = picked?.options ?: return options
            return buildMap {
                putAll(options)
                if (c.incognito && "incognito" !in this) put("incognito", JsonPrimitive(true))
                if (c.offline && !cloudModel && "offline" !in this) put("offline", JsonPrimitive(true))
            }
        }

    companion object {
        /** Settings that name something on one computer: they do not follow the draft to another. */
        internal val ofOneComputer = setOf("approachSkills", "savedPromptIds", "disabledTools", "disabledMcpServers", "disabledConnectors")

        /** Settings no configuration holds: picking one leaves them. */
        internal val ofNoConfiguration = setOf("readOtherChats", "savedPromptIds")

        /** Every setting New chat can change by hand, beside the model, effort and Approvals. */
        internal val keys = ofOneComputer + ofNoConfiguration +
            setOf("gitIsolation", "memory", "incognito", "offline", "orchestrationMode", "toolApproach", "autoModel", "cloudOnly")

        /** The ones the computer takes only with this phone's signature (`PHONE_GUARDED_OPTION_KEYS`). */
        internal val guarded = setOf(
            "gitIsolation", "memory", "incognito", "readOtherChats", "offline", "cloudOnly", "disabledTools", "disabledMcpServers", "disabledConnectors",
        )

        /** [options] without anything New chat does not set (a draft from another version). */
        fun known(options: Map<String, JsonElement>) = options.filterKeys { it in keys }

        /** What stays of the choices when a configuration is picked: only what it does not cover. */
        fun afterPicking(options: Map<String, JsonElement>) = options.filterKeys { it in ofNoConfiguration }

        /** What stays when the chat moves to another computer. */
        fun afterMoving(options: Map<String, JsonElement>) = options.filterKeys { it !in ofOneComputer }

        /** Whether any of these needs the fingerprint or screen lock. */
        fun needsConfirming(options: Map<String, JsonElement>) = options.keys.any { it in guarded }

        /**
         * The part of [options] the chat does not already have. Naming a guarded setting asks for the fingerprint
         * even when it changes nothing, so one already as chosen is left out.
         */
        fun missing(options: Map<String, JsonElement>, chat: Session): Map<String, JsonElement> {
            fun names(v: JsonElement) = SavedModeOptions.strings(v).orEmpty()
            fun same(v: JsonElement, list: List<String>?) = names(v).sorted() == list.orEmpty().sorted()
            return options.filter { (key, value) ->
                when (key) {
                    "gitIsolation" -> chat.executionMode.let { it == null || (it != "sandbox" && (it == "worktree") != (value.flag() == true)) }
                    "incognito", "offline", "cloudOnly" -> (chat.runOptions[key].flag() == true) != (value.flag() == true)
                    "readOtherChats" -> (chat.readOtherChats != false) != (value.flag() == true)
                    "memory" -> (chat.runOptions[key].text() ?: "all") != value.text()
                    "disabledTools" -> !same(value, chat.disabledTools)
                    "disabledMcpServers" -> !same(value, chat.disabledMcpServers)
                    "disabledConnectors" -> !same(value, chat.disabledConnectors)
                    // The order added is the order they run in.
                    "approachSkills" -> names(value) != chat.approachSkills.orEmpty()
                    "savedPromptIds" -> names(value) != chat.savedPromptIds
                    else -> true
                }
            }
        }

        private fun list(v: List<String>) = JsonArray(v.map(::JsonPrimitive))
        private fun JsonElement?.flag(): Boolean? = (this as? JsonPrimitive)?.booleanOrNull
        private fun JsonElement?.text(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

        /** `sessionPatchForMode`, for what the phone knows of a configuration. */
        private fun put(c: SavedModeOptions, o: MutableMap<String, JsonElement>, cloudModel: Boolean) {
            fun text(key: String, v: String?) { if (v != null) o[key] = JsonPrimitive(v) }
            fun names(key: String, v: List<String>?) { if (v != null) o[key] = list(v) }
            text("executionMode", c.executionMode)
            text("mode", c.mode.wire)
            if (!(cloudModel && c.offline)) o["offline"] = JsonPrimitive(c.offline)
            o["incognito"] = JsonPrimitive(c.incognito)
            names("disabledTools", c.disabledTools)
            text("effort", c.effort?.wire)
            names("disabledMcpServers", c.disabledMcpServers)
            names("disabledConnectors", c.disabledConnectors)
            names("approachSkills", c.approachSkills)
            text("memory", c.memory)
            text("guidance", c.guidance)
            text("orchestrationMode", c.orchestrationMode)
            text("toolApproach", c.toolApproach)
            when (c.models) {
                ModelScope.CLOUD -> o["cloudOnly"] = JsonPrimitive(true)
                ModelScope.FUSION -> { o["cloudOnly"] = JsonPrimitive(false); o["autoModel"] = JsonPrimitive(true); o["autoProviderSwitch"] = JsonPrimitive(true) }
                ModelScope.LOCAL -> o["cloudOnly"] = JsonPrimitive(false)
                null -> Unit
            }
        }
    }
}
