package com.nekko.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/*
 * What an automation needs from its person, and every step in full (spec/automation/flow-map.md): the
 * iPhone's twin (`AutomationMapFacts.swift`), ported from the desktop's `AutomationRunNotes.tsx` and
 * `FlowDetails.tsx`. Plain data: the screen owns the words.
 */

enum class NeedKind(val id: String) { CONNECTOR("connector"), HYPERGATE("hypergate"), MODEL("model") }

/** One thing an automation is missing. From a list it has only its kind and app; the opened automation names it. */
data class FlowNeed(
    val kind: NeedKind,
    val label: String? = null,
    val app: String? = null,
    /** It exists, and is not allowed to be used yet. */
    val access: Boolean = false,
    val stepIds: List<String> = emptyList(),
) {
    companion object {
        private fun kind(id: String?) = NeedKind.entries.firstOrNull { it.id == id }

        fun from(v: JsonElement?): FlowNeed? {
            val o = v.obj() ?: return null
            return FlowNeed(kind(o.str("kind")) ?: return null, o.str("label"), FlowApps.of(o.str("app")), o.bool("access"), o["stepIds"].strings())
        }

        /** `needs:connector:gmail`, as a list says it. */
        fun fromWord(word: String): FlowNeed? {
            val p = word.split(':')
            if (p.size < 2 || p[0] != "needs") return null
            return FlowNeed(kind(p[1]) ?: return null, app = FlowApps.of(p.getOrNull(2)))
        }
    }
}

private fun JsonElement?.strings(): List<String> = arr().orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }

/** Why a run stopped, when that is something a person can act on in a known way. */
enum class StopReason(val id: String) { SETUP("setup"), SIGN_IN("signIn"), NETWORK("network"), CIRCLES("circles"), BUSY("busy"), INTERRUPTED("interrupted") }

/** What the open automation needs its person for: one or two of these, in the order to say them. */
sealed interface FlowProblem {
    data class PausedItself(val failures: Int, val since: Long?, val worked: Boolean) : FlowProblem
    data class Needs(val needs: List<FlowNeed>) : FlowProblem
    data class Stopped(val reason: StopReason?, val step: Stop?, val need: FlowNeed?, val restDidNotRun: Boolean) : FlowProblem
}

enum class FactLabel { INSTRUCTIONS, SKILL, COMMAND, FOLDER, ACTION, AUTOMATION, SHOWS_YOU, FILES, ALSO_TOLD, MODEL, MAY_DO, ONLY_WHEN, RETRIES, GIVES_UP, IF_FAILS, IF_NO, FIELD }

enum class Access(val id: String) { NONE("none"), READ("read"), ALLOWLIST("allowlist"), WORKSPACE("workspace"), WORKSPACE_ASKS("") }

sealed interface FactValue {
    /** [code]: a command or a folder, exactly as it is written. */
    data class Text(val text: String, val code: Boolean = false) : FactValue
    data class Hidden(val host: String?) : FactValue
    data class May(val access: Access) : FactValue
    data class Tools(val tools: List<String>) : FactValue
    data class Count(val n: Int) : FactValue
    data class Seconds(val n: Int) : FactValue
    data object GoesOn : FactValue
    data object Ends : FactValue
    data object Stops : FactValue
    data class Back(val step: String) : FactValue
}

/** One line of what a step does. [field] names an action's own field: `to`, `channel`. */
data class Fact(val label: FactLabel, val value: FactValue, val field: String? = null)

/** How a step went the last time, with all the computer kept of what it made. */
data class StepRan(val status: String, val startedAt: Long?, val seconds: Int?, val attempt: Int, val output: String?, val error: String?, val sessionId: String?)

object FlowFacts {
    private fun shown(v: JsonElement?): FactValue? = when {
        v is JsonObject && v.bool("hidden") -> FactValue.Hidden(v.str("hint"))
        v is JsonPrimitive && v.isString && v.content.isNotEmpty() -> FactValue.Text(v.content)
        else -> null
    }

    private fun JsonObject.objects(k: String): List<JsonObject> = this[k].arr().orEmpty().mapNotNull { it as? JsonObject }

    /** Marks an agent leaves for the engine; never for a person. */
    private fun clean(s: String?): String? = s?.replace("⟦PASS⟧", "")?.replace("⟦FAIL⟧", "")?.trim()?.takeIf { it.isNotEmpty() }

    private fun step(f: AutomationFlow, id: String?): JsonObject? = id?.let { f.workflow.objects("steps").firstOrNull { s -> s.str("id") == it } }
    private fun nameOf(f: AutomationFlow, id: String?): String? = (shown(step(f, id)?.get("name")) as? FactValue.Text)?.text

    fun needs(f: AutomationFlow): List<FlowNeed> = f.workflow.objects("needs").mapNotNull { FlowNeed.from(it) }

    /** What is wrong, when the row says the automation needs its person. A question it asks has its own place. */
    fun problems(f: AutomationFlow): List<FlowProblem> {
        val run = f.newestRun
        val status = run?.str("status")
        if (status == "waiting" || status == "running") return emptyList()
        val out = ArrayList<FlowProblem>()
        if (!f.workflow.bool("enabled")) {
            val paused = f.workflow["autoPaused"].obj() ?: return emptyList()
            out += FlowProblem.PausedItself(paused.long("failures")?.toInt() ?: 0, paused.long("since"), worked = status == "success")
        }
        val needs = needs(f)
        if (needs.isNotEmpty()) return out + FlowProblem.Needs(needs)
        if (status != "failure") return out
        val reason = run["reason"].obj()
        val failed = run.objects("steps").lastOrNull { it.str("status") == "failure" }?.str("stepId")
        return out + FlowProblem.Stopped(
            StopReason.entries.firstOrNull { it.id == reason?.str("kind") }, step(f, failed)?.let { FlowModel.stepStop(it) }, FlowNeed.from(reason?.get("need")),
            restDidNotRun = failed != null && f.workflow.objects("steps").lastOrNull()?.str("id") != failed,
        )
    }

    /** What a step does, field by field, uncut. [shows] says an earlier step's result by that step's name. */
    fun facts(f: AutomationFlow, id: String?, shows: (String) -> String): List<Fact> {
        val s = step(f, id) ?: return emptyList()
        val kind = s.str("kind") ?: return emptyList()
        val steps = f.workflow.objects("steps")
        fun said(t: String): String = if (kind != "approve") t else steps.fold(t) { text, other ->
            val oid = other.str("id")
            nameOf(f, oid)?.let { text.replace("{{steps.$oid.output}}", shows(it)) } ?: text
        }
        val out = ArrayList<Fact>()
        fun add(label: FactLabel, v: FactValue?, field: String? = null) { if (v != null) out += Fact(label, if (v is FactValue.Text && !v.code) v.copy(text = said(v.text)) else v, field) }
        fun code(k: String) = shown(s[k])?.let { if (it is FactValue.Text) it.copy(code = true) else it }
        when (kind) {
            "prompt" -> add(FactLabel.INSTRUCTIONS, shown(s["run"]))
            "skill" -> { add(FactLabel.SKILL, shown(s["run"])); add(FactLabel.ALSO_TOLD, shown(s["args"])) }
            "shell" -> { add(FactLabel.COMMAND, code("run")); add(FactLabel.FOLDER, code("cwd")) }
            "action" -> {
                add(FactLabel.ACTION, shown(s["run"]))
                s["params"].obj()?.toSortedMap()?.forEach { (k, v) -> add(FactLabel.FIELD, shown(v), k) }
            }
            "workflow" -> add(FactLabel.AUTOMATION, shown(s["name"]) ?: shown(s["run"]))
            "approve" -> add(FactLabel.SHOWS_YOU, shown(s["run"]))
        }
        s["files"].strings().takeIf { it.isNotEmpty() }?.let { add(FactLabel.FILES, FactValue.Text(it.joinToString("\n"))) }
        add(FactLabel.ALSO_TOLD, shown(s["with"]))
        if (kind == "prompt" || kind == "skill") {
            add(FactLabel.MODEL, shown(s["modelId"]) ?: shown(f.workflow["modelId"]))
            add(FactLabel.MAY_DO, mayDo(f, s))
        }
        val hiddenWhen = shown(s["when"]) as? FactValue.Hidden
        if (hiddenWhen != null) add(FactLabel.ONLY_WHEN, hiddenWhen)
        else s.objects("when").mapNotNull { c -> c.str("value")?.let { "$it: ${c["in"].strings().joinToString(", ")}" } }.takeIf { it.isNotEmpty() }
            ?.let { add(FactLabel.ONLY_WHEN, FactValue.Text(it.joinToString("\n"))) }
        s.long("retries")?.takeIf { it > 0 }?.let { add(FactLabel.RETRIES, FactValue.Count(it.toInt())) }
        s.long("timeoutSec")?.takeIf { it > 0 }?.let { add(FactLabel.GIVES_UP, FactValue.Seconds(it.toInt())) }
        add(if (kind == "approve") FactLabel.IF_NO else FactLabel.IF_FAILS, failure(f, s, kind))
        return out
    }

    private fun mayDo(f: AutomationFlow, s: JsonObject): FactValue {
        if (s.str("tools") == "none") return FactValue.May(Access.NONE)
        val access = Access.entries.firstOrNull { it.id == f.workflow.str("toolAccess") } ?: Access.WORKSPACE
        if (access == Access.ALLOWLIST) {
            (shown(s["allowedTools"]) as? FactValue.Hidden)?.let { return it }
            s["allowedTools"].strings().takeIf { it.isNotEmpty() }?.let { return FactValue.Tools(it) }
        }
        val asks = access == Access.WORKSPACE && f.workflow.objects("steps").any { it.str("kind") == "approve" }
        return FactValue.May(if (asks) Access.WORKSPACE_ASKS else access)
    }

    private fun failure(f: AutomationFlow, s: JsonObject, kind: String): FactValue? {
        val to = s["onFailure"].obj()
        val back = if (to?.str("goto") == "step") nameOf(f, to.str("stepId"))?.let { FactValue.Back(it) } else null
        return when {
            kind == "approve" -> back ?: FactValue.Stops
            s.bool("continueOnError") || to?.str("goto") == "next" -> FactValue.GoesOn
            to?.str("goto") == "end" -> FactValue.Ends
            else -> back
        }
    }

    /** How the step went in the last run; null when it was not part of it. */
    fun ran(f: AutomationFlow, id: String?): StepRan? {
        val r = f.newestRun?.objects("steps")?.lastOrNull { id != null && it.str("stepId") == id } ?: return null
        val start = r.long("startedAt")
        val end = r.long("endedAt")
        return StepRan(
            r.str("status").orEmpty(), start, if (start != null && end != null) ((end - start) / 1000).toInt().coerceAtLeast(0) else null,
            r.long("attempt")?.toInt() ?: 1, clean(r.str("output")), clean(r.str("error")), r.str("sessionId"),
        )
    }

    /** `dueDate` reads "Due date": the computer sends an action's fields by their names in the file. */
    fun fieldWords(key: String): String =
        buildString { key.forEach { c -> if (c.isUpperCase()) append(' ').append(c.lowercaseChar()) else append(if (c == '_') ' ' else c) } }.replaceFirstChar { it.uppercaseChar() }
}
