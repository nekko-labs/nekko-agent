package com.nekko.protocol

import java.util.Locale
import kotlin.math.ceil

/**
 * The composer's context ring and its breakdown, worked out as the desktop's `ContextGauge`
 * (ChatMetrics.tsx): what is in use, against which window, where that window's size comes
 * from, and a row per source, biggest first.
 */
data class ContextGauge(
    val used: Long,
    /** The window measured against; null when none is known. */
    val window: Long?,
    val provenance: Provenance,
    val rows: List<Row>,
) {
    /** A Claude Agent chat's context as Claude Code reported it after its last model call. */
    data class Reported(val used: Long, val window: Long?)

    /** One source's tokens and its share of the window (null without one). */
    data class Row(val source: String, val tokens: Long, val percent: Double?)

    /** Where the numbers come from: the breakdown's provenance line. */
    enum class Provenance {
        /** Claude Code reported usage and window. */
        CLAUDE_CODE,
        /** Claude Code reported usage; the window is the model family's guess. */
        CLAUDE_CODE_GUESSED_WINDOW,
        /** The model catalog gave the window; usage is the computer's estimate. */
        CATALOG,
        /** Both are estimates: the provider has not reported the window. */
        GUESSED,
    }

    /** Whether the window was reported rather than guessed; a guess shows `~` before it. */
    val windowKnown: Boolean get() = provenance == Provenance.CLAUDE_CODE || provenance == Provenance.CATALOG

    /** Percent of the window in use, 0..100; null without a window. */
    val percent: Double? get() = window?.takeIf { it > 0 }?.let { (used.toDouble() / it * 100).coerceAtMost(100.0) }

    /** The desktop's `fillTone`: a warning from 60%, danger from 85%. */
    val tone: MonitorTone get() = percent.let { p ->
        when {
            p == null -> MonitorTone.OK
            p >= 85 -> MonitorTone.HOT
            p >= 60 -> MonitorTone.WARN
            else -> MonitorTone.OK
        }
    }

    /** The window's room left; null without a window. */
    val free: Long? get() = window?.takeIf { it > 0 }?.let { (it - used).coerceAtLeast(0) }
    val freePercent: Double? get() = window?.takeIf { it > 0 }?.let { w -> free!!.toDouble() / w * 100 }

    /** `12k / 200k`, `12k / ~200k` for a guessed window, or `12k` without one. */
    val count: String get() = window?.takeIf { it > 0 }
        ?.let { "${tokens(used)} / ${if (windowKnown) "" else "~"}${tokens(it)}" } ?: tokens(used)

    companion object {
        /**
         * The gauge from the computer's estimate ([usage], `context:preview`), or Claude Code's
         * report ([reported]), which replaces it; [catalogWindow] is the chosen model's window
         * from the model list. [draftTokens] is the unsent message; [liveTokens] what the running
         * reply has added. Null when there is nothing to count yet.
         */
        fun of(
            usage: ContextUsage?,
            reported: Reported? = null,
            catalogWindow: Long? = null,
            draftTokens: Long = 0,
            liveTokens: Long = 0,
        ): ContextGauge? {
            if (usage == null && reported == null) return null
            val bySource = LinkedHashMap<String, Long>()
            if (reported != null) bySource["claude-code"] = reported.used else usage!!.sources.forEach { (s, n) -> bySource[s] = (bySource[s] ?: 0) + n }
            if (draftTokens > 0) bySource["draft"] = draftTokens
            if (liveTokens > 0) bySource["reply"] = liveTokens
            val used = (reported?.used ?: usage!!.usedTokens) + draftTokens + liveTokens
            val window = (reported?.window ?: catalogWindow?.takeIf { it > 0 } ?: usage?.contextWindow)?.takeIf { it > 0 }
            val provenance = when {
                reported != null -> if (reported.window != null) Provenance.CLAUDE_CODE else Provenance.CLAUDE_CODE_GUESSED_WINDOW
                catalogWindow != null && catalogWindow > 0 -> Provenance.CATALOG
                else -> Provenance.GUESSED
            }
            val rows = bySource.filter { it.value > 0 }.entries
                .sortedByDescending { it.value }
                .map { (s, n) -> Row(s, n, window?.let { n.toDouble() / it * 100 }) }
            return ContextGauge(used, window, provenance, rows)
        }

        /** The desktop's `estimateTokens`: about one token per four characters; none for a blank draft. */
        fun draftTokens(text: String): Long = if (text.isBlank()) 0 else maxOf(1, ceil(text.length / 4.0).toLong())

        /** The desktop's `formatContextTokens`: 950, 1.5k, 12k, 1.2M. */
        fun tokens(n: Long): String = when {
            n >= 1_000_000 -> String.format(Locale.ROOT, "%.1f", n / 1_000_000.0).removeSuffix(".0") + "M"
            n >= 10_000 -> String.format(Locale.ROOT, "%.0f", n / 1000.0) + "k"
            n >= 1000 -> String.format(Locale.ROOT, "%.1f", n / 1000.0) + "k"
            else -> n.toString()
        }

        /** A row's share as the desktop writes it: `41.1`, `<0.1`. */
        fun share(percent: Double): String = if (percent < 0.1) "<0.1" else String.format(Locale.ROOT, "%.1f", percent)
    }
}
