package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Saved modes on the phone (#5135, decision 0187): the paired computer's one list of named bundles of a
 * chat's settings, its star, and what a chat's settings say about the mode it is in. Mirrors
 * `packages/shared/src/saved-modes.ts` and the desktop's `chatModeState` / `modeButtonLabel`; nothing
 * is stored on the phone, every change goes through [Channels.SAVED_MODES_APPLY] and [Channels.SAVED_MODES_EDIT].
 */

/** Where a chat's models run (`ModelScope`). */
enum class ModelScope(val wire: String) {
    CLOUD("cloud"), FUSION("fusion"), LOCAL("local");

    companion object { fun of(s: String?) = entries.firstOrNull { it.wire == s } }
}

/**
 * A chat's settings in saved-mode form (`SavedModeOptions`). A field the computer left unset (a mode
 * saved before it was per chat) or the phone cannot see (skills, MCP servers, connectors, orchestration:
 * the computer may not send them) is null and matches any value.
 */
data class SavedModeOptions(
    /** `worktree`, `unified` or `sandbox`. */
    val executionMode: String,
    val mode: PcSettings.ChatMode,
    val offline: Boolean,
    val incognito: Boolean,
    val disabledTools: List<String> = emptyList(),
    val effort: Effort? = null,
    val models: ModelScope? = null,
    val memory: String? = null,
    val guidance: String? = null,
    val toolApproach: String? = null,
    val approachSkills: List<String>? = null,
    val disabledMcpServers: List<String>? = null,
    val disabledConnectors: List<String>? = null,
    val orchestrationMode: String? = null,
) {
    companion object {
        fun from(o: JsonObject): SavedModeOptions = SavedModeOptions(
            executionMode = o.str("executionMode") ?: "worktree",
            mode = PcSettings.ChatMode.of(o.str("mode")) ?: PcSettings.ChatMode.GUARDRAILS,
            offline = o.bool("offline"),
            incognito = o.bool("incognito"),
            disabledTools = strings(o["disabledTools"]).orEmpty().sorted(),
            effort = Effort.parse(o.str("effort")),
            models = ModelScope.of(o.str("models")),
            memory = o.str("memory"),
            guidance = o.str("guidance"),
            toolApproach = o.str("toolApproach"),
            approachSkills = strings(o["approachSkills"]),
            disabledMcpServers = strings(o["disabledMcpServers"])?.sorted(),
            disabledConnectors = strings(o["disabledConnectors"])?.sorted(),
            orchestrationMode = o.str("orchestrationMode"),
        )

        internal fun strings(e: JsonElement?): List<String>? =
            e.arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
    }
}

/** One saved mode (`SavedMode`): [icon] is the computer's glyph name (`bolt`, `cloud`, `box`...). */
data class SavedMode(val id: String, val name: String, val icon: String, val options: SavedModeOptions) {
    companion object {
        /** The computer's list in its own order, or null when the computer sent none (an older one). */
        fun list(e: JsonElement?): List<SavedMode>? = e.arr()?.mapNotNull { m ->
            val o = m.obj() ?: return@mapNotNull null
            val id = o.str("id") ?: return@mapNotNull null
            SavedMode(id, o.str("name") ?: id, o.str("icon") ?: "bolt", SavedModeOptions.from(o["options"].obj() ?: JsonObject(emptyMap())))
        }
    }
}

/** One item of a mode's summary: which setting, its value, and the words for it (`SavedModeSummaryPart`). */
data class SavedModeSummaryPart(val key: String, val value: String, val label: String)

/** What a chat's settings say about the saved mode it is in. */
data class ModeState(
    /** False when the computer sends no saved modes (an older one): the line reads "Custom" and the sheet has no list. */
    val supported: Boolean,
    val modes: List<SavedMode>,
    val current: SavedModeOptions,
    /** The mode the chat is in while its settings still match it. */
    val active: SavedMode? = null,
    /** The mode the chat was put in and has since moved away from, for Update and Revert. */
    val edited: SavedMode? = null,
    /** The settings that moved away from [edited], in words ("effort", "approvals"). */
    val changed: List<String> = emptyList(),
) {
    /** The mode line's name: the mode, "Name (edited)", or Custom. */
    val name: String? get() = active?.name ?: edited?.name?.let { "$it (edited)" }

    /** The mode this chat is named by, edited or not. */
    val named: SavedMode? get() = active ?: edited

    /** One icon per setting that differs from the baseline, as the desktop's Mode button draws them. */
    val parts: List<SavedModeSummaryPart> get() = SavedModes.summaryParts(current)
}

object SavedModes {
    /** A chat's current settings in saved-mode form (`sessionModeOptions`). */
    fun optionsOf(session: Session, defaultMode: PcSettings.ChatMode, defaultEffort: Effort?): SavedModeOptions {
        val ro = session.runOptions
        fun on(key: String) = (ro[key] as? JsonPrimitive)?.booleanOrNull == true
        val execution = session.executionMode ?: if ((ro["gitIsolation"] as? JsonPrimitive)?.booleanOrNull == false) "unified" else "worktree"
        val models = when {
            on("offline") -> ModelScope.LOCAL
            on("cloudOnly") -> ModelScope.CLOUD
            // The phone is not always told `autoProviderSwitch`: Auto alone then reads as Fusion.
            on("autoModel") && session.autoProviderSwitch != false -> ModelScope.FUSION
            else -> null
        }
        fun text(key: String) = (ro[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        return SavedModeOptions(
            executionMode = execution,
            // The computer forces Ask in a sandbox; read it the way the engine runs it.
            mode = if (execution == "sandbox") PcSettings.ChatMode.ASK else session.mode ?: defaultMode,
            offline = on("offline"),
            incognito = on("incognito"),
            disabledTools = session.disabledTools.sorted(),
            effort = Effort.parse(session.effort) ?: defaultEffort,
            models = models,
            memory = text("memory") ?: "all",
            guidance = text("guidance") ?: "rules",
            toolApproach = text("toolApproach"),
            approachSkills = session.approachSkills,
            disabledMcpServers = session.disabledMcpServers,
            disabledConnectors = session.disabledConnectors,
            orchestrationMode = session.orchestrationMode,
        )
    }

    private fun same(a: List<String>?, b: List<String>?) = a == null || b == null || a.sorted() == b.sorted()

    /** Whether two option sets would run a chat the same way (`sameModeOptions`); a field either side leaves unset matches any. */
    fun sameOptions(a: SavedModeOptions, b: SavedModeOptions): Boolean = differences(a, b).isEmpty()

    /** The settings in which [a] and [b] differ, in words; the rules of `sameModeOptions`. */
    fun differences(a: SavedModeOptions, b: SavedModeOptions): List<String> {
        val sandboxed = a.executionMode == "sandbox"
        val out = mutableListOf<String>()
        if (a.executionMode != b.executionMode) out += "where it runs"
        if (a.incognito != b.incognito) out += "incognito"
        // In a sandbox the approvals are always Ask and the container has no network.
        if (!sandboxed && a.mode != b.mode) out += "approvals"
        if (!sandboxed && a.offline != b.offline) out += "offline"
        if (a.models != b.models) out += "models"
        if (a.effort != null && b.effort != null && a.effort != b.effort) out += "effort"
        if (!same(a.disabledMcpServers, b.disabledMcpServers)) out += "MCP servers"
        if (!same(a.disabledConnectors, b.disabledConnectors)) out += "connectors"
        if (!same(a.approachSkills, b.approachSkills)) out += "skills"
        if (a.memory != null && b.memory != null && a.memory != b.memory) out += "memory"
        if (a.guidance != null && b.guidance != null && a.guidance != b.guidance) out += "project rules"
        if (a.orchestrationMode != null && b.orchestrationMode != null && a.orchestrationMode != b.orchestrationMode) out += "orchestration"
        if (a.toolApproach != null && b.toolApproach != null && a.toolApproach != b.toolApproach) out += "code mode"
        if (a.disabledTools.sorted() != b.disabledTools.sorted()) out += "tools"
        return out
    }

    /** [m]'s options with what it leaves unset filled in from the chat, so it compares only on what it pins. */
    private fun filled(m: SavedMode, c: SavedModeOptions): SavedModeOptions = m.options.copy(
        effort = m.options.effort ?: c.effort,
        disabledMcpServers = m.options.disabledMcpServers ?: c.disabledMcpServers,
        disabledConnectors = m.options.disabledConnectors ?: c.disabledConnectors,
        models = m.options.models ?: c.models,
        approachSkills = m.options.approachSkills ?: c.approachSkills,
        memory = m.options.memory ?: c.memory,
        guidance = m.options.guidance ?: c.guidance,
        toolApproach = m.options.toolApproach ?: c.toolApproach,
        orchestrationMode = m.options.orchestrationMode ?: c.orchestrationMode,
    )

    private fun pinned(m: SavedMode): Int = listOf(
        m.options.effort, m.options.models, m.options.memory, m.options.guidance, m.options.toolApproach,
        m.options.approachSkills, m.options.disabledMcpServers, m.options.disabledConnectors, m.options.orchestrationMode,
    ).count { it != null } + 5

    /**
     * The saved mode a chat's settings match, when several fit the one that pins the most (ties keep the
     * list's order). Only the fallback for a chat with no recorded mode (`matchSavedMode`).
     */
    fun match(modes: List<SavedMode>, current: SavedModeOptions): SavedMode? =
        modes.filter { sameOptions(filled(it, current), current) }
            .fold(null as SavedMode?) { best, m -> if (best == null || pinned(m) > pinned(best)) m else best }

    /**
     * The saved mode a chat is in (`active`), or the one it was put in and has since moved away from
     * (`edited`). A chat is named by the mode it was put in ([Session.savedModeId]), never by whichever
     * mode its settings happen to fit; only a chat with no recorded mode (or whose mode was deleted)
     * falls back to matching (`chatModeState`).
     */
    fun state(session: Session, modes: List<SavedMode>?, defaultMode: PcSettings.ChatMode, defaultEffort: Effort?): ModeState {
        val current = optionsOf(session, defaultMode, defaultEffort)
        if (modes == null) return ModeState(false, emptyList(), current)
        val own = session.savedModeId?.let { id -> modes.firstOrNull { it.id == id } }
            ?: return ModeState(true, modes, current, active = match(modes, current))
        val ownMatches = sameOptions(filled(own, current), current)
        return if (ownMatches) ModeState(true, modes, current, active = own)
        else ModeState(true, modes, current, edited = own, changed = differences(filled(own, current), current))
    }

    private val MODEL_SCOPE_LABEL = mapOf(ModelScope.CLOUD to "cloud models", ModelScope.FUSION to "local + cloud", ModelScope.LOCAL to "local models")

    /** Where it runs, then anything unusual, as parts (`savedModeSummaryParts`). */
    fun summaryParts(o: SavedModeOptions): List<SavedModeSummaryPart> {
        val where = when (o.executionMode) { "sandbox" -> "sandbox"; "worktree" -> "worktree"; else -> "local" }
        // Local models are offline by definition, and a sandbox has no network.
        val offline = if (o.offline && o.models != ModelScope.LOCAL) (if (o.executionMode == "sandbox") "no network" else "offline") else ""
        val approvals = if (o.mode == PcSettings.ChatMode.GUARDRAILS) "" else when (o.mode) {
            PcSettings.ChatMode.ASK -> "always ask"
            PcSettings.ChatMode.YOLO -> "no restrictions"
            else -> ""
        }
        return listOfNotNull(
            SavedModeSummaryPart("where", where, where),
            o.models?.let { SavedModeSummaryPart("models", it.wire, MODEL_SCOPE_LABEL.getValue(it)) },
            approvals.takeIf { it.isNotEmpty() }?.let { SavedModeSummaryPart("approvals", o.mode.wire, it) },
            offline.takeIf { it.isNotEmpty() }?.let { SavedModeSummaryPart("offline", it, it) },
            if (o.incognito) SavedModeSummaryPart("incognito", "on", "incognito") else null,
            o.effort?.takeIf { it != Effort.NORMAL }?.let { SavedModeSummaryPart("effort", it.wire, it.wire) },
            o.memory?.takeIf { it != "all" }?.let { SavedModeSummaryPart("memory", it, "memory $it") },
            o.guidance?.takeIf { it != "rules" }?.let { SavedModeSummaryPart("guidance", it, "rules $it") },
            if (o.toolApproach == "code") SavedModeSummaryPart("code", "code", "code mode") else null,
        )
    }

    /** The parts the mode line draws as icons: running locally is the baseline and has none. */
    fun iconParts(o: SavedModeOptions): List<SavedModeSummaryPart> =
        summaryParts(o).filter { !(it.key == "where" && it.value == "local") }

    // ---- the calls ----

    /** `savedModes:apply` args: put the chat in the mode. */
    fun applyArgs(sessionId: String, modeId: String): List<JsonElement> = listOf(JsonPrimitive(sessionId), JsonPrimitive(modeId))

    /** `savedModes:edit` ops (always a signed Change). */
    fun saveFromChat(chatId: String, name: String, star: Boolean): JsonObject = buildJsonObject {
        put("kind", "saveFromChat"); put("chatId", chatId); put("name", name); if (star) put("star", true)
    }
    fun updateFromChat(chatId: String, modeId: String): JsonObject = buildJsonObject { put("kind", "updateFromChat"); put("chatId", chatId); put("modeId", modeId) }
    fun rename(modeId: String, name: String): JsonObject = buildJsonObject { put("kind", "rename"); put("modeId", modeId); put("name", name) }
    fun duplicate(modeId: String): JsonObject = buildJsonObject { put("kind", "duplicate"); put("modeId", modeId) }
    fun delete(modeId: String): JsonObject = buildJsonObject { put("kind", "delete"); put("modeId", modeId) }
    /** Star a mode as the start of new chats; null clears the star. */
    fun star(modeId: String?): JsonObject = buildJsonObject { put("kind", "star"); put("modeId", modeId?.let { JsonPrimitive(it) } ?: JsonNull) }
}

/** What `savedModes:apply` answers: the updated chat, and what it could not do on a phone. */
data class ApplyResult(val session: Session?, /** `sandbox` when the mode would move the chat into Sandbox: set on the computer. */ val needsComputer: String?) {
    companion object {
        fun from(e: JsonElement?): ApplyResult {
            val o = e.obj() ?: return ApplyResult(null, null)
            val nested = o["session"].obj()
            return ApplyResult(Session.from(nested ?: o), o.str("needsComputer"))
        }
    }
}

/** What `savedModes:edit` answers: the list as it is now. */
data class SavedModeList(val modes: List<SavedMode>, val defaultId: String?) {
    companion object {
        fun from(e: JsonElement?): SavedModeList? {
            val o = e.obj() ?: return null
            return SavedMode.list(o["savedModes"])?.let { SavedModeList(it, o.str("defaultSavedModeId")) }
        }
    }
}
