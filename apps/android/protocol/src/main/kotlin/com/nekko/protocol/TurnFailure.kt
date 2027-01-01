package com.nekko.protocol

import java.time.DateTimeException
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Why the turn that ended a chat stopped, as the computer saved it (`turnFailure`): shown after the
 * transcript until the chat moves on, so a chat opened later still says what happened to it.
 * The iPhone's `TurnFailure`; the desktop's `savedTurnFailure` (agent-console/interruption.ts).
 */
data class TurnFailure(
    val message: String,
    /** The message the transcript ended on; a newer one retires the failure. */
    val afterMessageId: String? = null,
    /** The computer continues the chat by itself then (epoch ms), as someone asked on a computer. */
    val continueAt: Long? = null,
) {
    /** As [from] reads it back, for the phone's saved copy. */
    fun json(): JsonObject = buildJsonObject {
        put("message", message)
        afterMessageId?.let { put("afterMessageId", it) }
        continueAt?.let { put("continueAt", it) }
    }

    companion object {
        fun from(v: JsonElement?): TurnFailure? {
            val o = v.obj() ?: return null
            val message = o.str("message")?.takeIf { it.isNotEmpty() } ?: return null
            return TurnFailure(message, o.str("afterMessageId"), o.long("continueAt")?.takeIf { it > 0 })
        }
    }
}

/** A reply that ended early, in the words the chat shows. */
data class StoppedReply(
    val kind: Kind,
    /** The provider's own words, for [Kind.LIMIT] and [Kind.FAILED]. */
    val message: String = "",
    /** When the limit resets, if the message or the provider's windows say so and it is still ahead (epoch ms). */
    val resetAt: Long? = null,
    /** The time the message gave for the reset has come: Retry should work now. */
    val hasReset: Boolean = false,
    /** The computer will continue by itself then (epoch ms). */
    val continueAt: Long? = null,
    /** The transcript ends on the prompt: the reply stopped before it wrote anything. */
    val nothingWritten: Boolean = false,
) {
    enum class Kind {
        /** The plan's or provider's allowance is spent. */
        LIMIT,

        /** The person stopped it. */
        PAUSED,

        /** The app or computer went away while it ran. */
        INTERRUPTED,
        FAILED,
    }

    /** Nothing went wrong: the way on is Continue (or Edit message) rather than Retry. */
    val continues: Boolean get() = kind == Kind.PAUSED || kind == Kind.INTERRUPTED
}

/** The reply that ended this transcript, when it ended early; null while one runs or once anything newer was said. */
fun Session.stoppedReply(limits: ProviderLimits? = null, now: Long): StoppedReply? {
    if (running || chatType == "image" || chatType == "voice") return null
    val last = messages.lastOrNull() ?: return null
    val failure = turnFailure
    if (failure != null && failure.afterMessageId == last.id) {
        if (failure.message == "Stopped") {
            return StoppedReply(StoppedReply.Kind.PAUSED, continueAt = failure.continueAt, nothingWritten = last.role == "user")
        }
        if (!UsageLimit.isLimit(failure.message)) return StoppedReply(StoppedReply.Kind.FAILED, failure.message, continueAt = failure.continueAt)
        // "resets 7:50pm" means the first 7:50pm after it was said, not after the chat is opened again.
        val named = UsageLimit.resetTime(failure.message, last.createdAt ?: now)
        if (named != null && named <= now) return StoppedReply(StoppedReply.Kind.LIMIT, failure.message, hasReset = true, continueAt = failure.continueAt)
        return StoppedReply(
            StoppedReply.Kind.LIMIT, failure.message,
            resetAt = named ?: UsageLimit.resetAt(failure.message, limits, now), continueAt = failure.continueAt,
        )
    }
    // Dismissed on the computer (a saved null) stays dismissed here.
    if (turnFailureDismissed || last.role != "assistant" || !last.interrupted) return null
    return StoppedReply(StoppedReply.Kind.INTERRUPTED)
}

/** The prompt a stopped reply answered, for Edit message; null when a watch, not a person, sent it. */
val Session.promptToEdit: ChatMessage?
    get() = messages.lastOrNull { it.role == "user" }?.takeUnless { WATCH_WAKE.containsMatchIn(it.content) }

/** The first line of a watch's wake-up, which the computer sends as a user turn (`isWatchWake` on the desktop). */
private val WATCH_WAKE = Regex("""^\[Agent watch [^\]\n]+]\n""")

/**
 * What each chat's last turn began with, so a stopped reply's Continue can say the chat's settings
 * were changed since (`useChangedOptions` on the desktop). A turn that began on the computer, or
 * before the app started, counts from when this phone first saw it.
 */
class BegunTurns {
    private data class Began(val promptId: String?, val options: List<Any?>)

    /** Sent from here and not in the chat yet; [Began.promptId] is the prompt before it. */
    private val sent = HashMap<String, Began>()
    private val begun = HashMap<String, Began>()

    @Synchronized fun sending(chat: String, session: Session?, options: List<Any?>) {
        sent[chat] = Began(session?.lastPromptId, options)
    }

    @Synchronized fun notSent(chat: String) {
        sent.remove(chat)
    }

    @Synchronized fun resuming(chat: String, session: Session?, options: List<Any?>) {
        begun[chat] = Began(session?.lastPromptId, options)
    }

    /** The chat as just read; [live] while a turn runs in it or its last one stopped early. */
    @Synchronized fun read(chat: String, session: Session, options: List<Any?>, live: Boolean) {
        val prompt = session.lastPromptId
        if (!live || begun[chat]?.promptId == prompt) return
        val mine = sent[chat]
        if (mine != null && mine.promptId == prompt) return
        sent.remove(chat)
        begun[chat] = Began(prompt, mine?.options ?: options)
    }

    @Synchronized fun changed(chat: String, session: Session?, options: List<Any?>): Boolean =
        begun[chat]?.let { it.promptId == session?.lastPromptId && it.options != options } ?: false

    companion object {
        private val Session.lastPromptId: String? get() = messages.lastOrNull { it.role == "user" }?.id

        /**
         * The choices a turn runs with. Those the app makes for itself while one runs (tools allowed for
         * this chat, known recipients, attached files) are left out. Unset, off and empty are the same choice.
         */
        fun options(session: Session, providerId: String?, modelId: String?): List<Any?> = listOf(
            providerId, modelId, session.autoProviderSwitch.takeIf { it == true },
            session.effort, session.mode, session.savedModeId, session.orchestrationMode, session.executionMode,
            session.runOptions.filterValues { it.toString() !in setOf("null", "false", "\"\"") },
            session.disabledTools.toSet(), session.disabledMcpServers.orEmpty().toSet(), session.disabledConnectors.orEmpty().toSet(),
            session.approachSkills.orEmpty().toSet(), session.workspaceId, session.supportingWorkspaceIds.toSet(),
        )
    }
}

/**
 * When the usage limit that stopped a reply resets. The twin of packages/shared/src/limit-reset.ts
 * and the iPhone's `UsageLimit`: change them together.
 */
object UsageLimit {
    private val notLimit = Regex("""context (window|length)|output (token )?limit|max_tokens|too long""", RegexOption.IGNORE_CASE)
    private val limit = Regex(
        """\b(usage|session|weekly|5-hour|five-hour|rate) limit\b|\blimit (was )?reached\b|\bhit your [\w-]+(?: [\w-]+)? limit\b|\bout of (extra )?usage\b""",
        RegexOption.IGNORE_CASE,
    )
    private val epoch = Regex("""\|\s*(\d{10}|\d{13})\b""")
    private val relative = Regex(
        """\bresets?\s+in\s+(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:(?:ou)?rs?)?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?)?""",
        RegexOption.IGNORE_CASE,
    )
    private val months = listOf("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
    private val absolute = Regex(
        """\bresets?\s+(?:at\s+|on\s+)?(?:(${months.joinToString("|")})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?(?:\s*\(([^)]+)\))?""",
        RegexOption.IGNORE_CASE,
    )

    private const val MINUTE = 60_000L
    private const val DAY = 24 * 60 * MINUTE

    /** A plan's or provider's allowance is spent, not the context window or a reply's output cap. */
    fun isLimit(message: String): Boolean = !notLimit.containsMatchIn(message) && limit.containsMatchIn(message)

    /** The reset time the message names (epoch ms), or null when it names none. */
    fun resetTime(message: String, now: Long, local: ZoneId = ZoneId.systemDefault()): Long? {
        epoch.find(message)?.let { m ->
            val n = m.groupValues[1].toLong()
            return if (n < 1_000_000_000_000) n * 1000 else n
        }
        relative.find(message)?.groupValues?.drop(1)?.takeIf { g -> g.any { it.isNotEmpty() } }?.let { g ->
            val (d, h, m) = g.map { it.toLongOrNull() ?: 0L }
            return now + ((d * 24 + h) * 60 + m) * MINUTE
        }
        val g = absolute.find(message)?.groupValues ?: return null
        // A bare number ("resets 3") is too vague: it needs am/pm or minutes.
        if (g[4].isEmpty() && g[5].isEmpty()) return null
        var hour = g[3].toInt()
        val minute = g[4].toIntOrNull() ?: 0
        if (g[5].isNotEmpty()) {
            if (hour !in 1..12) return null
            hour = hour % 12 + if (g[5].startsWith("p", ignoreCase = true)) 12 else 0
        }
        if (hour > 23 || minute > 59) return null
        val zone = g[6].trim().takeIf { it.isNotEmpty() }?.let { try { ZoneId.of(it, ZoneId.SHORT_IDS) } catch (_: DateTimeException) { null } } ?: local
        val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        fun at(date: java.time.LocalDate) = ZonedDateTime.of(date, java.time.LocalTime.of(hour, minute), zone).toInstant().toEpochMilli()
        if (g[1].isNotEmpty()) {
            val month = months.indexOf(g[1].lowercase()) + 1
            // Counted from the 1st, so an impossible date rolls over as it does on the computer.
            fun named(year: Int) = at(java.time.LocalDate.of(year, month, 1).plusDays(g[2].toLong() - 1))
            // "resets Jan 2" read in late December is next year's.
            return named(today.year).let { if (it < now - 180 * DAY) named(today.year + 1) else it }
        }
        // A time already past today is tomorrow's (a few minutes' grace for a clock running ahead).
        return at(today).let { if (it < now - 5 * MINUTE) at(today.plusDays(1)) else it }
    }

    /**
     * When the limit behind [message] resets, if known and still ahead: the message's own time, else the
     * latest reset among the windows the provider marked as spent.
     */
    fun resetAt(message: String, limits: ProviderLimits?, now: Long): Long? {
        if (!isLimit(message)) return null
        val spent = limits?.windows.orEmpty().filter { it.limited || it.usedPercent >= 100 }.mapNotNull { it.resetAt }.filter { it > now }
        return (resetTime(message, now) ?: spent.maxOrNull())?.takeIf { it > now }
    }
}
