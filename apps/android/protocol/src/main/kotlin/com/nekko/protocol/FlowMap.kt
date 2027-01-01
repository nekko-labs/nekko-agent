package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.DayOfWeek
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.util.Locale

/*
 * What the Automations map shows (spec/automation/flow-map.md), as plain data: the port of the
 * desktop's `flowModel.ts`. Nothing here draws or reads the network. Words a person reads are
 * never built here: an item holds [Words] (a fixed phrase and what fills it) and the screen
 * says them in the app's languages.
 */

enum class FlowPage { FLEET, AUTOMATIONS }

enum class FlowKind(val id: String) { SCHEDULED("scheduled"), EVENT("event"), HAND("hand"), CI("ci"), BUILTIN("builtin") }

enum class FlowState(val id: String) { NEEDS("needs"), RUNNING("running"), WAITING("waiting"), OFF("off"), READY("ready") }

enum class StopRole { START, AGENT, APP, ASK, COMMAND, AUTOMATION }

/** The fixed phrases the map says on its own, never a person's words. */
enum class Say {
    // starts
    START_MANUAL, START_SCHEDULE, START_CLI, START_SLACK, START_GIT, START_CONNECTOR, START_WEBHOOK, START_APP,
    START_DAILY, START_WEEKDAYS, START_RANGE, START_DAYS, START_MONTHLY, START_ONCE, START_EVERY_MINUTE, START_EVERY_HOUR, START_EVERY_MINUTES, START_EVERY_HOURS,
    // steps
    STEP_PROMPT, STEP_SKILL, STEP_WORKFLOW, STEP_SHELL, STEP_ACTION, STEP_ACTION_APP, STEP_APPROVE,
    // what a row says about itself
    NOTE_RAN, NOTE_NOT_RUN, NOTE_STARTED, NOTE_RUNNING, NOTE_WAITS_YES, NOTE_STOPPED, NOTE_WAITS_AWAY, NOTE_OFF, NOTE_DONE, NOTE_NEXT, NOTE_PAUSED, NOTE_NEEDS,
}

/** A phrase and what fills it: names, a clock time, or a moment ([at], shown by the screen as "3h ago" or "Mon 09:00"). */
data class Words(val say: Say, val args: List<String> = emptyList(), val at: Long? = null, /** What [Say.NOTE_NEEDS] is about. */ val needs: List<FlowNeed> = emptyList())

enum class StopDid { RUNNING, DONE, FAILED, ASKS }

enum class StopChange { NEW, CHANGED, REMOVED }

/** One stop on an automation's line. */
data class Stop(
    val key: String,
    val role: StopRole,
    /** What the person called it, null when it has no name or the name is kept on the computer. */
    val name: String? = null,
    val words: Words? = null,
    val app: String? = null,
    val stepId: String? = null,
    /** The name is kept on the computer (a value that looks like a key or password). */
    val hidden: Boolean = false,
    /** What it does, in full, when tapped: an instruction, a command, an action. */
    val detail: String? = null,
    val detailHidden: Boolean = false,
    val did: StopDid? = null,
    val change: StopChange? = null,
    /** What it was, for a changed stop: a step's name... */
    val was: String? = null,
    /** ...or the starts it replaces. */
    val wasWords: List<Words> = emptyList(),
)

const val YOU = "you"

/** An app the map knows: its id (as `shape` writes it) and its name. `ghe` is GitHub to a person. */
object FlowApps {
    private val labels = mapOf(
        "github" to "GitHub", "gitlab" to "GitLab", "ghe" to "GitHub Enterprise Server", "gitea" to "Gitea", "forgejo" to "Forgejo",
        "bitbucket" to "Bitbucket Cloud", "azure" to "Azure DevOps", "linear" to "Linear", "slack" to "Slack", "discord" to "Discord", "jira" to "Jira",
        "teams" to "Microsoft Teams", "gmail" to "Gmail", "gdrive" to "Google Drive", "gdocs" to "Google Docs", "applenotes" to "Apple Notes",
        "gcal" to "Google Calendar", "outlook" to "Outlook mail", "outlookcal" to "Outlook calendar", "onedrive" to "OneDrive", "trello" to "Trello",
        "asana" to "Asana", "todoist" to "Todoist", "clickup" to "ClickUp", "tasksfile" to "Tasks file", "applereminders" to "Apple Reminders", "floop" to "Floop",
    )
    private val code = setOf("github", "gitlab", "bitbucket")

    fun name(id: String): String = labels[id] ?: id

    /** A known app by its id, or null. */
    fun of(id: String?): String? = when {
        id == null || !labels.containsKey(id) -> null
        id == "ghe" -> "github"
        else -> id
    }

    fun isCode(id: String?) = id != null && id in code
}

/** One row of the map: an automation of a computer, or a task it lists. */
data class FlowItem(
    val key: String,
    val id: String,
    val kind: FlowKind,
    val title: String,
    val computerId: String,
    val person: String = YOU,
    val state: FlowState,
    /** How the last run went, or what it is doing. */
    val note: Words,
    /** What starts it next. */
    val next: Words? = null,
    val stops: List<Stop> = emptyList(),
    val apps: List<String> = emptyList(),
    /** A saved task, not a workflow: it has no steps to read. */
    val task: Boolean = false,
    /** The computer it is on is not the one connected: only what it listed last is known. */
    val remote: Boolean = false,
    val enabled: Boolean = true,
    val sessionId: String? = null,
)

/** One computer's automations as this phone read them, live or last time. */
data class FlowComputer(
    val id: String,
    val name: String,
    val icon: String? = null,
    /** The connected computer, read now. */
    val active: Boolean = false,
    val online: Boolean = false,
    /** When the list was read, for one that is not live. */
    val asOf: Long? = null,
    val items: List<FlowItem> = emptyList(),
)

object FlowModel {
    private val STARTS = setOf("manual", "schedule", "cli", "slack", "git", "connector", "webhook")
    private val STEPS = setOf("prompt", "skill", "workflow", "shell", "action", "approve")
    const val SHAPE_MAX = 12

    private fun startSay(kind: String): Say = when (kind) {
        "manual" -> Say.START_MANUAL
        "schedule" -> Say.START_SCHEDULE
        "cli" -> Say.START_CLI
        "slack" -> Say.START_SLACK
        "git" -> Say.START_GIT
        "connector" -> Say.START_CONNECTOR
        else -> Say.START_WEBHOOK
    }

    private fun stepSay(kind: String): Say = when (kind) {
        "prompt" -> Say.STEP_PROMPT
        "skill" -> Say.STEP_SKILL
        "workflow" -> Say.STEP_WORKFLOW
        "shell" -> Say.STEP_SHELL
        "action" -> Say.STEP_ACTION
        else -> Say.STEP_APPROVE
    }

    private fun stepRole(kind: String): StopRole = when (kind) {
        "prompt", "skill" -> StopRole.AGENT
        "workflow" -> StopRole.AUTOMATION
        "shell" -> StopRole.COMMAND
        "action" -> StopRole.APP
        "approve" -> StopRole.ASK
        else -> StopRole.AGENT
    }

    /**
     * Another computer's automation from the fixed words it shares (`automationShape`). Words this
     * build does not know are left out, and so is anything that is not a string.
     */
    fun stopsOfShape(shape: JsonElement?): List<Stop> = shape.arr().orEmpty().mapIndexedNotNull { i, w ->
        val word = (w as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return@mapIndexedNotNull null
        val parts = word.split(':')
        val a = parts[0]
        val b = parts.getOrNull(1)
        val c = parts.getOrNull(2)
        if (a == "start") {
            if (b == null || b !in STARTS) return@mapIndexedNotNull null
            val app = if (b == "slack") "slack" else FlowApps.of(c)
            val say = if (b == "connector" && app != null) Say.START_APP else startSay(b)
            Stop("r:$i", StopRole.START, words = Words(say, listOfNotNull(app?.takeIf { b == "connector" })), app = app)
        } else {
            if (a !in STEPS) return@mapIndexedNotNull null
            val app = FlowApps.of(b)
            val say = if (a == "action" && app != null) Say.STEP_ACTION_APP else stepSay(a)
            Stop("r:$i", stepRole(a), words = Words(say, listOfNotNull(app.takeIf { a == "action" })), app = app)
        }
    }

    fun shapeWords(shape: JsonElement?): List<String> =
        shape.arr().orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }

    /** The apps a line touches, once each, in order; a removed stop touches none. */
    fun appsOf(stops: List<Stop>): List<String> = stops.filter { it.change != StopChange.REMOVED }.mapNotNull { it.app }.distinct()

    // ---- a saved automation as stops ----

    private fun JsonObject.text(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** A value or its hidden marker (`{ "hidden": true }`): the text, or null with [hidden]. */
    private fun shown(v: JsonElement?): Pair<String?, Boolean> = when {
        v is JsonObject && v.bool("hidden") -> null to true
        v is JsonPrimitive && v.isString -> v.content to false
        else -> null to false
    }

    private fun clock(hour: Int, minute: Int, locale: Locale): String =
        LocalTime.of(hour, minute).format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale))

    private fun listed(parts: List<String>): String = parts.joinToString(", ")

    /** A cron with plain hours and one minute, in words; null for any other. */
    fun cronWords(cron: String, locale: Locale = Locale.getDefault()): Words? {
        val f = cron.trim().split(Regex("\\s+"))
        if (f.size != 5) return null
        val (minute, hours, day, month, week) = f
        if (month != "*" || !Regex("\\d+").matches(minute) || !Regex("\\d+(,\\d+)*").matches(hours)) return null
        val m = minute.toInt()
        if (m !in 0..59 || hours.split(',').any { it.toInt() !in 0..23 }) return null
        val time = listed(hours.split(',').map { clock(it.toInt(), m, locale) })
        return when {
            day == "*" && week == "*" -> Words(Say.START_DAILY, listOf(time))
            day == "*" && week == "1-5" -> Words(Say.START_WEEKDAYS, listOf(time))
            day == "*" && Regex("[0-7](,[0-7])*").matches(week) -> {
                // Monday first, 0 and 7 are Sunday: a week reads Monday to Sunday, and Saturday sits with Sunday.
                val days = week.split(',').map { if (it == "0") 7 else it.toInt() }.toSortedSet().toList()
                fun name(d: Int) = DayOfWeek.of(d).getDisplayName(TextStyle.FULL, locale)
                when {
                    days.size == 7 -> Words(Say.START_DAILY, listOf(time))
                    days.size > 2 && days.last() - days.first() == days.size - 1 -> Words(Say.START_RANGE, listOf(name(days.first()), name(days.last()), time))
                    else -> Words(Say.START_DAYS, listOf(listed(days.map(::name)), time))
                }
            }
            week == "*" && Regex("\\d+").matches(day) -> Words(Say.START_MONTHLY, listOf(day, time))
            else -> null
        }
    }

    private fun startWords(t: JsonObject, locale: Locale): Words {
        val kind = t.text("kind").orEmpty()
        if (kind == "schedule") {
            t["runAt"]?.let { (it as? JsonPrimitive)?.takeIf { p -> !p.isString }?.content?.toDoubleOrNull() }?.let { return Words(Say.START_ONCE, at = it.toLong()) }
            t.text("cron")?.let { c -> cronWords(c, locale)?.let { return it } }
            val minutes = Math.round(((t["intervalMs"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull() ?: 0.0) / 60_000.0).toInt()
            return when {
                minutes == 1 -> Words(Say.START_EVERY_MINUTE)
                minutes == 60 -> Words(Say.START_EVERY_HOUR)
                minutes > 0 && minutes % 60 == 0 -> Words(Say.START_EVERY_HOURS, listOf((minutes / 60).toString()))
                minutes > 0 -> Words(Say.START_EVERY_MINUTES, listOf(minutes.toString()))
                else -> Words(Say.START_SCHEDULE)
            }
        }
        val app = triggerApp(t)
        return if (kind == "connector" && app != null) Words(Say.START_APP, listOf(app)) else Words(startSay(kind))
    }

    private fun triggerApp(t: JsonObject): String? = when (t.text("kind")) {
        "connector" -> FlowApps.of(t.text("connector"))
        "git" -> FlowApps.of(t.text("provider"))
        "slack" -> "slack"
        else -> null
    }

    /** What one start is, as a stop. A start that is off is not drawn: [stopsOf] filters. */
    fun startStop(t: JsonObject, locale: Locale = Locale.getDefault()): Stop {
        val id = t.text("id").orEmpty()
        return Stop("t:$id", StopRole.START, words = startWords(t, locale), app = triggerApp(t))
    }

    fun stepStop(step: JsonObject): Stop {
        val id = step.text("id").orEmpty()
        val kind = step.text("kind").orEmpty()
        val (name, nameHidden) = shown(step["name"])
        val (run, runHidden) = shown(step["run"])
        val app = if (kind == "action") FlowApps.of(run?.substringBefore('.')) else null
        val say = if (kind == "action" && app != null) Say.STEP_ACTION_APP else stepSay(kind)
        return Stop(
            key = "s:$id", role = stepRole(kind), name = name?.takeIf { it.isNotBlank() }, hidden = nameHidden,
            words = Words(say, listOfNotNull(app)), app = app, stepId = id, detail = run, detailHidden = runHidden,
        )
    }

    private fun JsonObject.objects(k: String): List<JsonObject> = this[k].arr().orEmpty().mapNotNull { it as? JsonObject }

    private fun enabledStarts(w: JsonObject): List<JsonObject> = w.objects("triggers").filter { (it["enabled"] as? JsonPrimitive)?.content != "false" }

    /** A saved automation as stops, with how its newest run left each one. */
    fun stopsOf(w: JsonObject, run: JsonObject? = null, locale: Locale = Locale.getDefault()): List<Stop> {
        val starts = enabledStarts(w).map { startStop(it, locale) }
        val stepRuns = run?.objects("steps").orEmpty()
        val status = run?.text("status")
        val live = status == "running" || status == "waiting"
        val failed = if (status == "failure") stepRuns.lastOrNull { it.text("status") == "failure" }?.text("stepId") else null
        return starts.ifEmpty { listOf(Stop("t:hand", StopRole.START, words = Words(Say.START_MANUAL))) } + w.objects("steps").map { s ->
            val stop = stepStop(s)
            val last = stepRuns.lastOrNull { it.text("stepId") == stop.stepId }
            val did = when {
                failed != null && failed == stop.stepId -> StopDid.FAILED
                status == "waiting" && stop.role == StopRole.ASK && last?.text("status") == "running" -> StopDid.ASKS
                live && last?.text("status") == "running" -> StopDid.RUNNING
                live && last?.text("status") == "success" -> StopDid.DONE
                else -> null
            }
            if (did != null) stop.copy(did = did) else stop
        }
    }

    // ---- the state of a row ----

    fun kindOf(starts: List<Pair<String, String?>>): FlowKind = when {
        starts.any { FlowApps.isCode(it.second) } -> FlowKind.CI
        starts.any { it.first == "schedule" } -> FlowKind.SCHEDULED
        starts.any { it.first != "manual" && it.first != "cli" } -> FlowKind.EVENT
        else -> FlowKind.HAND
    }

    /** Stops that are nobody's to put right: the next run tries again. */
    private val PASSING = setOf("run:network", "run:interrupted", "run:busy")

    /** What a list says about one automation, with [why] it needs its person in the computer's fixed words (`automationWhy`). */
    fun stateOf(enabled: Boolean, lastStatus: String?, lastRunAt: Long?, waitingSince: Long?, why: List<String> = emptyList()): Pair<FlowState, Words> {
        val needs = why.mapNotNull { FlowNeed.fromWord(it) }
        val ran = if (lastRunAt != null) Words(Say.NOTE_RAN, at = lastRunAt) else Words(Say.NOTE_NOT_RUN)
        return when {
            lastStatus == "running" || lastStatus == "queued" -> FlowState.RUNNING to Words(Say.NOTE_RUNNING)
            lastStatus == "waiting" -> FlowState.NEEDS to Words(Say.NOTE_WAITS_YES)
            !enabled -> if ("paused" in why) FlowState.NEEDS to Words(Say.NOTE_PAUSED) else FlowState.OFF to Words(Say.NOTE_OFF)
            needs.isNotEmpty() -> FlowState.NEEDS to Words(Say.NOTE_NEEDS, needs = needs)
            lastStatus == "failure" && why.none { it in PASSING } -> FlowState.NEEDS to (if (lastRunAt != null) Words(Say.NOTE_STOPPED, at = lastRunAt) else Words(Say.NOTE_STOPPED))
            waitingSince != null -> FlowState.WAITING to Words(Say.NOTE_WAITS_AWAY)
            else -> FlowState.READY to ran
        }
    }

    /** One entry of `workflows:list`, as a row. [saved] is the whole automation when the line is drawn from it. */
    fun itemOfListed(e: JsonObject, computerId: String, remote: Boolean): FlowItem? {
        val id = e.text("id") ?: return null
        val name = e.text("name") ?: return null
        val enabled = if (e["enabled"] == null) true else e.bool("enabled")
        val waitingSince = e.long("waitingSince")
        val (state, note) = stateOf(enabled, e.text("lastStatus"), e.long("lastRunAt"), waitingSince, shapeWords(e["why"]))
        val stops = stopsOfShape(e["shape"])
        val shape = shapeWords(e["shape"])
        val starts = shape.filter { it.startsWith("start:") }.map { it.split(':').let { p -> p[1] to p.getOrNull(2) } }
        val nextAt = e.long("nextRunAt")
        val next = when {
            !enabled -> null
            nextAt != null -> Words(Say.NOTE_NEXT, at = nextAt)
            starts.any { it.first != "manual" } -> stops.firstOrNull { it.role == StopRole.START }?.words
            else -> null
        }
        // A list that says nothing of its starts, from an older computer: a time to run at is a schedule.
        val kind = if (starts.isNotEmpty()) kindOf(starts) else if (nextAt != null || waitingSince != null) FlowKind.SCHEDULED else FlowKind.HAND
        return FlowItem(
            key = "$computerId/$id", id = id, kind = kind, title = name, computerId = computerId, state = state, note = note, next = next,
            stops = stops, apps = appsOf(stops), remote = remote, enabled = enabled,
        )
    }

    /** A task a computer lists: what the app set up for the person, and chat tasks. */
    fun itemOfTask(e: JsonObject, computerId: String, remote: Boolean): FlowItem? {
        val id = e.text("id") ?: return null
        val title = e.text("title") ?: return null
        val status = e.text("status") ?: "active"
        val lastRunAt = e.long("lastRunAt")
        val nextAt = e.long("nextRunAt")
        val waitingSince = e.long("waitingSince")
        val running = status == "active" && nextAt == null && lastRunAt != null
        val state = when {
            status == "error" -> FlowState.NEEDS
            status == "paused" || status == "done" -> FlowState.OFF
            running -> FlowState.RUNNING
            waitingSince != null -> FlowState.WAITING
            else -> FlowState.READY
        }
        val note = when {
            state == FlowState.RUNNING -> Words(Say.NOTE_RUNNING)
            lastRunAt != null && state == FlowState.NEEDS -> Words(Say.NOTE_STOPPED, at = lastRunAt)
            lastRunAt != null -> Words(Say.NOTE_RAN, at = lastRunAt)
            else -> Words(Say.NOTE_NOT_RUN)
        }
        val stops = listOf(
            Stop("t:time", StopRole.START, words = Words(Say.START_SCHEDULE)),
            Stop("s:agent", StopRole.AGENT, words = Words(Say.STEP_PROMPT)),
        )
        return FlowItem(
            key = "$computerId/$id", id = id, kind = FlowKind.SCHEDULED, title = title, computerId = computerId, state = state, note = note,
            next = if (status == "active" && nextAt != null) Words(Say.NOTE_NEXT, at = nextAt) else null,
            stops = stops, apps = emptyList(), task = true, remote = remote, enabled = status == "active",
            sessionId = if (remote) null else e.text("lastSessionId"),
        )
    }

    /** One computer's list: its automations, then the tasks it does not already list as one. */
    fun itemsOf(workflows: JsonElement?, tasks: JsonElement?, computerId: String, remote: Boolean): List<FlowItem> {
        val flows = workflows.arr().orEmpty().mapNotNull { (it as? JsonObject)?.let { o -> itemOfListed(o, computerId, remote) } }
        val known = flows.map { it.id }.toSet()
        val rest = tasks.arr().orEmpty().mapNotNull { (it as? JsonObject)?.let { o -> itemOfTask(o, computerId, remote) } }.filter { it.id !in known }
        return flows + rest
    }

    // ---- a draft on the line ----

    private fun editedStepOf(saved: List<JsonObject>, edit: JsonObject): JsonObject? {
        edit["add"]?.let { return it as? JsonObject }
        val keep = edit.text("keep") ?: return null
        val was = saved.firstOrNull { it.text("id") == keep } ?: return null
        val unset = edit["unset"].arr().orEmpty().mapNotNull { (it as? JsonPrimitive)?.content }.toSet()
        val set = edit["set"] as? JsonObject ?: JsonObject(emptyMap())
        return JsonObject(was.filterKeys { it !in unset } + set)
    }

    /** `editedStep`: one edit laid over the saved steps; null when the step it keeps is gone. */
    fun editedStep(saved: List<JsonObject>, edit: JsonObject): JsonObject? = editedStepOf(saved, edit)

    /** The starts a proposed start takes the place of: times and GitHub events. */
    fun replacedByStart(t: JsonObject): Boolean = t.text("kind") == "schedule" || (t.text("kind") == "connector" && t.text("connector") == "github")

    /** The stops with a proposed change laid over them. A new automation's stops are all new. */
    fun stopsWith(proposal: AutomationProposal, saved: JsonObject?, locale: Locale = Locale.getDefault()): List<Stop> {
        when (proposal) {
            is AutomationProposal.New -> {
                val w = JsonObject(mapOf("triggers" to (proposal.draft["triggers"] ?: JsonArray(emptyList())), "steps" to (proposal.draft["steps"] ?: JsonArray(emptyList()))))
                return stopsOf(w, null, locale).map { it.copy(change = StopChange.NEW) }
            }
            is AutomationProposal.Change -> {
                if (saved == null) return emptyList()
                val now = stopsOf(saved, null, locale)
                val patchTriggers = proposal.patch["triggers"].arr()?.mapNotNull { it as? JsonObject }
                val patchSteps = proposal.patch["steps"].arr()?.mapNotNull { it as? JsonObject }
                var starts = now.filter { it.role == StopRole.START }
                if (patchTriggers != null) {
                    val live = enabledStarts(saved)
                    val gone = live.filter { replacedByStart(it) }
                    val kept = live.filter { !replacedByStart(it) }.map { startStop(it, locale) }
                    val was = gone.mapNotNull { startStop(it, locale).words }
                    starts = kept + patchTriggers.mapIndexed { i, t ->
                        startStop(t, locale).copy(change = if (was.isNotEmpty()) StopChange.CHANGED else StopChange.NEW, wasWords = if (i == 0) was else emptyList())
                    }
                }
                if (patchSteps == null) return starts + now.filter { it.role != StopRole.START }
                val savedSteps = saved.objects("steps")
                val keptIds = patchSteps.mapNotNull { it.text("keep") }.toSet()
                val next = patchSteps.mapNotNull { e ->
                    val step = editedStepOf(savedSteps, e) ?: return@mapNotNull null
                    if (e["add"] != null) return@mapNotNull stepStop(step).copy(change = StopChange.NEW)
                    val set = e["set"] as? JsonObject
                    val unset = e["unset"].arr().orEmpty()
                    if ((set == null || set.isEmpty()) && unset.isEmpty()) return@mapNotNull stepStop(step)
                    val old = savedSteps.firstOrNull { it.text("id") == e.text("keep") }
                    val oldName = old?.let { shown(it["name"]).first }
                    val newName = shown(step["name"]).first
                    stepStop(step).copy(change = StopChange.CHANGED, was = if (oldName != null && oldName != newName) oldName else null)
                }
                val removed = savedSteps.filter { it.text("id") !in keptIds }.map { stepStop(it).copy(change = StopChange.REMOVED) }
                return starts + next + removed
            }
        }
    }

}

/** What the person tapped: one per kind of thing. A person and a computer never stand together. */
data class Tags(
    val person: String? = null,
    val computer: String? = null,
    val app: String? = null,
    val state: FlowState? = null,
    val kind: FlowKind? = null,
) {
    val any: Boolean get() = person != null || computer != null || app != null || state != null || kind != null

    fun hits(i: FlowItem): Boolean = (person == null || i.person == person) && (computer == null || i.computerId == computer) &&
        (app == null || app in i.apps) && (state == null || i.state == state) && (kind == null || i.kind == kind)

    companion object {
        /**
         * Tapping adds to what is tagged while something still matches; otherwise it starts again from what was
         * tapped. Tapping a tag again takes it away.
         */
        fun tap(tags: Tags, kind: TagKind, value: Any, items: List<FlowItem>): Tags {
            if (tags.get(kind) == value) return tags.set(kind, null)
            var next = tags.set(kind, value)
            if (kind == TagKind.PERSON) next = next.set(TagKind.COMPUTER, null)
            if (kind == TagKind.COMPUTER) next = next.set(TagKind.PERSON, null)
            return if (items.any { next.hits(it) }) next else Tags().set(kind, value)
        }
    }

    fun get(kind: TagKind): Any? = when (kind) {
        TagKind.PERSON -> person
        TagKind.COMPUTER -> computer
        TagKind.APP -> app
        TagKind.STATE -> state
        TagKind.KIND -> this.kind
    }

    fun set(kind: TagKind, value: Any?): Tags = when (kind) {
        TagKind.PERSON -> copy(person = value as String?)
        TagKind.COMPUTER -> copy(computer = value as String?)
        TagKind.APP -> copy(app = value as String?)
        TagKind.STATE -> copy(state = value as FlowState?)
        TagKind.KIND -> copy(kind = value as FlowKind?)
    }
}

enum class TagKind { PERSON, COMPUTER, KIND, APP, STATE }

/** The scope a message is sent with (`withScope`): what the person had open or tagged, in words, before what they said. */
data class ScopeWords(
    val about: (name: String, id: String) -> String,
    val aboutAt: (name: String, id: String, step: String) -> String,
    val looking: (what: String) -> String,
    /** What starts a message with nothing tagged or open: a chat does not know where it was said. */
    val onMap: () -> String,
)

object FlowScope {
    fun withScope(text: String, tags: Tags, item: FlowItem?, step: String?, computerName: (String) -> String?, appName: (String) -> String, kindName: (FlowKind) -> String, stateName: (FlowState) -> String, words: ScopeWords): String {
        if (item != null) {
            val about = if (step != null) words.aboutAt(item.title, item.id, step) else words.about(item.title, item.id)
            return "$about\n\n$text"
        }
        val picked = listOfNotNull(
            tags.computer?.let(computerName), tags.app?.let(appName), tags.kind?.let(kindName), tags.state?.let(stateName),
        )
        return "${if (picked.isEmpty()) words.onMap() else words.looking(picked.joinToString(", "))}\n\n$text"
    }
}
