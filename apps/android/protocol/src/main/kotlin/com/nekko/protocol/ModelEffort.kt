package com.nekko.protocol

import kotlinx.serialization.json.JsonElement

/** On-device model servers: a chat on one runs on that computer's hardware, so New chat offers *Run on*. */
object LocalProviders {
    val KINDS = setOf("llamacpp", "ollama", "lmstudio", "vllm")

    fun isLocal(kind: String?): Boolean = kind in KINDS
}

/**
 * How hard a model works per turn (`EffortLevel`, packages/shared/src/settings.ts)
 * and which levels a model takes (`modelEffortLevels`, model-capabilities.ts),
 * as the iPhone's ModelEffort.swift.
 */
enum class Effort(val wire: String) {
    LOW("low"), MEDIUM("medium"), NORMAL("normal"), HIGH("high"), XHIGH("xhigh"), MAX("max");

    companion object {
        fun parse(s: String?): Effort? = entries.firstOrNull { it.wire == s }

        /** Provider order, restricted to the phone's wire values. Never guess a ladder. */
        @Suppress("UNUSED_PARAMETER")
        fun levels(modelId: String?, effort: ModelEffort? = null): List<Effort> = effort?.levels.orEmpty()

        private val CLAUDE = Regex("""^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2})(?!\d))?""")
        private val OPENAI = Regex("""(?:^|[-_/ .])(?:o[134](?:-|$)|gpt-?(?:[5-9]|\d{2,})(?:[.\-]|$)|gpt-oss|codex)""", RegexOption.IGNORE_CASE)

        /** Anthropic's `output_config.effort`: Claude from the 4.7 generation on, Fable and Mythos always. */
        internal fun usesNativeEffort(modelId: String): Boolean {
            val m = claudeVersion(modelId) ?: return false
            val family = m.groupValues[1]
            if (family == "fable" || family == "mythos") return true
            val major = m.groupValues[2].toIntOrNull() ?: return false
            val minor = m.groupValues[3].toIntOrNull() ?: 0
            return major > 4 || (major == 4 && minor >= 7)
        }

        internal fun claudeVersion(modelId: String): MatchResult? {
            var id = modelId.lowercase().trim()
            id = id.substringAfterLast('/')
            val at = id.indexOf("anthropic.")
            if (at >= 0 && id.startsWith("claude-", at + 10)) id = id.substring(at + 10)
            return CLAUDE.find(id)
        }

        /** Compatibility fallback for old saved settings, not a published recommendation. */
        fun recommended(modelId: String?): Effort {
            if (!usesNativeEffort(modelId.orEmpty())) return NORMAL
            val version = claudeVersion(modelId.orEmpty()) ?: return HIGH
            val major = version.groupValues[2].toIntOrNull() ?: return NORMAL
            val minor = version.groupValues[3].toIntOrNull() ?: 0
            // Anthropic's effort guide (checked 2026-12-22); mirrors `model_default_effort` in claude.rs.
            val mediumFrom = when (version.groupValues[1]) {
                "opus", "haiku" -> 5
                "sonnet" -> 6
                else -> return HIGH
            }
            return if (major > 5 || major == 5 && minor >= mediumFrom) MEDIUM else HIGH
        }

        fun effective(setting: Effort?, modelId: String?, effort: ModelEffort? = null): Effort {
            val level = setting ?: NORMAL
            if (effort != null) return if (level in effort.levels) level else effort.default ?: NORMAL
            if (usesNativeEffort(modelId.orEmpty())) return if (level == NORMAL) recommended(modelId) else level
            if (isOpenAIReasoning(modelId.orEmpty())) return level
            return when (level) {
                MAX, XHIGH -> HIGH
                MEDIUM -> NORMAL
                else -> level
            }
        }

        internal fun isOpenAIReasoning(modelId: String): Boolean = OPENAI.containsMatchIn(modelId)
    }
}

/** Catalog metadata; null is distinct from a published empty ladder. */
data class ModelEffort private constructor(val levels: List<Effort>, val default: Effort?) {
    companion object {
        fun from(value: JsonElement?): ModelEffort? {
            val wire = value.obj() ?: return null
            val levels = wire["levels"].arr()?.mapNotNull { Effort.parse(it.obj()?.str("effort")) } ?: return null
            return of(levels, Effort.parse(wire.str("default")))
        }

        fun of(levels: List<Effort>, default: Effort? = null): ModelEffort {
            val offered = levels.filterNot { it == Effort.NORMAL }.distinct()
            return ModelEffort(offered, default?.takeIf { it in offered })
        }
    }
}

/** Look up capabilities by both provider account and model ID; aliases can be shared. */
fun Map<String, List<ModelInfo>>.catalogEffort(providerId: String?, modelId: String?): ModelEffort? =
    if (providerId == null || modelId == null) null else get(providerId)?.firstOrNull { it.id == modelId }?.effort

/** A wire override is allowed only if the exact catalog entry offers it. */
fun ModelEffort?.supportedOverride(setting: Effort?): Effort? = setting?.takeIf { it in this?.levels.orEmpty() }
