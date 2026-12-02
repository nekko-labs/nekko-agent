package com.nekko.protocol

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.math.roundToInt

/**
 * What a Claude plan includes for a model, and the notice a Claude Agent chat on it shows (#2465):
 * the desktop's `packages/shared/src/claude-plan-models.ts` and the iPhone's `ClaudePlan.swift`,
 * with the same catalog and answers. `packages/shared/fixtures/claude-plan-models.json` holds the
 * three apps to it.
 *
 * Anthropic sells most Claude models inside a plan's usage, but not Fable: on Pro it runs on usage
 * credits, on Max up to half the week. Nekko only says so; Claude Code decides what runs
 * (decision 0077). The words live in the app, which localizes them.
 */
enum class ClaudePlanAccess(val wire: String) { INCLUDED("included"), CAPPED("capped"), CREDITS("credits"), NOT_IN_PLAN("not-in-plan"), SEAT("seat") }

/** One dated catalog rule. The first that matches wins, so a narrower or time-boxed rule goes first. */
data class ClaudePlanRule(
    val family: String,
    /** Model id prefixes it narrows to; null, every model of the family. */
    val models: List<String>? = null,
    /** `subscriptionType` values from `claude auth status`, lowercase. */
    val plans: List<String>,
    val access: ClaudePlanAccess,
    val capPercent: Int? = null,
    /** ISO instants the rule applies from (inclusive) and until (exclusive). */
    val from: String? = null,
    val until: String? = null,
    val source: String,
    /** The day (YYYY-MM-DD) the source was last checked against the rule. */
    val reviewedAt: String,
)

/** What the picker says beside a model on a Claude plan. */
sealed interface ClaudePlanNote {
    /** The desktop's `access`. */
    val access: String

    /** The rule went unchecked too long: "Check your plan". */
    data class Unchecked(val reviewedAt: String) : ClaudePlanNote { override val access = "unchecked" }

    /** "Included until <day>" during a launch offer ([until] in epoch ms), else "Included in your plan". */
    data class Included(val until: Long?) : ClaudePlanNote { override val access = "included" }

    /** "Up to N% of weekly usage". */
    data class Capped(val percent: Int) : ClaudePlanNote { override val access = "capped" }

    /** "Uses usage credits". */
    data object Credits : ClaudePlanNote { override val access = "credits" }

    /** "Not in your plan". */
    data object NotInPlan : ClaudePlanNote { override val access = "not-in-plan" }

    /** "Depends on your seat". */
    data class Seat(val percent: Int) : ClaudePlanNote { override val access = "seat" }
}

/** The line above a Claude Agent chat's composer on a ruled model. */
sealed interface ClaudePlanNotice {
    /** The desktop's `kind`: `near-limit` or `on-credits`. */
    val kind: String

    /** "You're close to your Fable limit for this week (N% used)." */
    data class NearLimit(val family: String, val percent: Int) : ClaudePlanNotice { override val kind = "near-limit" }

    /** "Your plan's Fable allowance for this week is used up. From here Fable uses your usage credits." */
    data class AllowanceSpent(val family: String) : ClaudePlanNotice { override val kind = "on-credits" }

    /** "On the Pro plan, Fable uses your usage credits for every message." */
    data class PlanOnCredits(val family: String, val plan: String) : ClaudePlanNotice { override val kind = "on-credits" }
}

/** How a model's picker row reads from a provider's live limits (the desktop's `modelRowState`). */
sealed interface ModelRowState {
    /** The desktop's name for the state. */
    val name: String

    /** Whether the row cannot be picked. */
    val blocked: Boolean get() = this is LimitReached || this == NeedsCredits

    data object Ready : ModelRowState { override val name = "ready" }

    /** A spent window covers the model: "Limit reached", not pickable. */
    data class LimitReached(val window: ProviderLimits.Window) : ModelRowState { override val name = "limit-reached" }

    /** Claude Code refused the family for want of usage credits: "Needs usage credits", not pickable. */
    data object NeedsCredits : ModelRowState { override val name = "needs-credits" }

    /** Its own window is spent but the plan runs it on credits: "Uses usage credits", still pickable. */
    data class OnCredits(val notice: ClaudePlanNotice) : ModelRowState { override val name = "on-credits" }
}

object ClaudePlan {
    private const val PLAN_PAGE = "https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan"
    private const val LAUNCH_OFFER_5_2 = "https://support.claude.com/en/articles/17506494-claude-fable-5-2-launch-offers"

    /**
     * The shipped catalog, the same as the desktop's `CLAUDE_PLAN_RULES`. Instants are UTC: the
     * Fable 5.2 Pro offer ends 16 November 2026, 23:59 Pacific.
     */
    val rules: List<ClaudePlanRule> = listOf(
        ClaudePlanRule("fable", plans = listOf("free"), access = ClaudePlanAccess.NOT_IN_PLAN, source = PLAN_PAGE, reviewedAt = "2026-11-10"),
        ClaudePlanRule(
            "fable", models = listOf("claude-fable-5-2"), plans = listOf("pro"), access = ClaudePlanAccess.INCLUDED,
            until = "2026-11-17T07:59:59Z", source = LAUNCH_OFFER_5_2, reviewedAt = "2026-11-10",
        ),
        ClaudePlanRule("fable", plans = listOf("pro"), access = ClaudePlanAccess.CREDITS, source = PLAN_PAGE, reviewedAt = "2026-11-10"),
        ClaudePlanRule("fable", plans = listOf("max", "ultra"), access = ClaudePlanAccess.CAPPED, capPercent = 50, source = PLAN_PAGE, reviewedAt = "2026-11-10"),
        ClaudePlanRule("fable", plans = listOf("team", "enterprise"), access = ClaudePlanAccess.SEAT, capPercent = 50, source = PLAN_PAGE, reviewedAt = "2026-11-10"),
    )

    /** After this many days unchecked, a rule stops making a claim. */
    const val STALE_DAYS = 60

    private const val DAY_MS = 86_400_000L
    private val ruled = Regex("""(?:^|[./])claude-(fable|mythos)(?:-|$)""")

    /** Epoch ms of an ISO instant (`2026-11-17T07:59:59Z`) or a day (`2026-11-10`, midnight UTC). */
    fun epochMs(iso: String): Long? = runCatching {
        if (iso.length == 10) LocalDate.parse(iso).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        else Instant.parse(iso).toEpochMilli()
    }.getOrNull()

    /** The family of a Claude model id that has plan rules (`fable`, `mythos`), or null. */
    fun ruledFamily(modelId: String): String? = ruled.find(modelId.lowercase())?.groupValues?.get(1)

    /** "Fable", "Pro". */
    fun displayName(s: String): String = s.replaceFirstChar { it.uppercaseChar() }

    /** The rule that applies to this model on this plan at [now] (epoch ms), or null. */
    fun rule(modelId: String, plan: String?, now: Long, rules: List<ClaudePlanRule> = this.rules): ClaudePlanRule? {
        val family = ruledFamily(modelId) ?: return null
        val p = plan?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        val id = modelId.lowercase()
        return rules.firstOrNull { r ->
            r.family == family && p in r.plans &&
                (r.models?.any { m -> id == m || id.startsWith("$m-") || id.endsWith(".$m") || id.contains("/$m") } ?: true) &&
                (r.from?.let(::epochMs)?.let { now >= it } ?: true) &&
                (r.until?.let(::epochMs)?.let { now < it } ?: true)
        }
    }

    /** What the picker says beside a model on a Claude plan, or null when the plan has nothing special for it. */
    fun note(modelId: String, plan: String?, now: Long, rules: List<ClaudePlanRule> = this.rules): ClaudePlanNote? {
        val rule = rule(modelId, plan, now, rules) ?: return null
        val reviewed = epochMs(rule.reviewedAt)
        if (reviewed != null && now - reviewed > STALE_DAYS * DAY_MS) return ClaudePlanNote.Unchecked(rule.reviewedAt)
        val cap = rule.capPercent ?: 50
        return when (rule.access) {
            ClaudePlanAccess.INCLUDED -> ClaudePlanNote.Included(rule.until?.let(::epochMs))
            ClaudePlanAccess.CAPPED -> ClaudePlanNote.Capped(cap)
            ClaudePlanAccess.CREDITS -> ClaudePlanNote.Credits
            ClaudePlanAccess.NOT_IN_PLAN -> ClaudePlanNote.NotInPlan
            ClaudePlanAccess.SEAT -> ClaudePlanNote.Seat(cap)
        }
    }

    /**
     * The notice a Claude Agent chat on a ruled model shows, or null. Claude Code's own window for the
     * model's family wins over the catalog: near its cap, or spent with credits to spend. With neither,
     * a plan that never includes the model (Pro) says every message uses credits.
     */
    fun notice(modelId: String, plan: String?, limits: ProviderLimits?, now: Long, rules: List<ClaudePlanRule> = this.rules): ClaudePlanNotice? {
        val family = ruledFamily(modelId) ?: return null
        val name = displayName(family)
        val window = limits?.windows?.firstOrNull { it.scope == "model" && it.modelFamily == family }
        if (window != null && (window.limited || window.usedPercent >= 100)) {
            return if (limits.creditsAvailable) ClaudePlanNotice.AllowanceSpent(name) else null
        }
        if (window != null && window.status == "warning") return ClaudePlanNotice.NearLimit(name, window.usedPercent.roundToInt())
        val rule = rule(modelId, plan, now, rules)
        if (rule?.access == ClaudePlanAccess.CREDITS && plan != null) return ClaudePlanNotice.PlanOnCredits(name, displayName(plan.trim().lowercase()))
        return null
    }

    /**
     * The live-limits half of a picker row (#2465), the desktop's `modelRowState`. [plan] is a Claude
     * plan login's plan, else null: only a plan login's spent window can run on credits.
     */
    fun rowState(modelId: String, plan: String?, limits: ProviderLimits?, now: Long): ModelRowState {
        if (limits == null) return ModelRowState.Ready
        val spent = limits.spentWindow(modelId)
        if (spent != null) {
            val n = if (!plan.isNullOrEmpty() && limits.creditsAvailable) notice(modelId, plan, limits, now) else null
            return if (n?.kind == "on-credits") ModelRowState.OnCredits(n) else ModelRowState.LimitReached(spent)
        }
        return if (limits.needsCredits(modelId)) ModelRowState.NeedsCredits else ModelRowState.Ready
    }
}
