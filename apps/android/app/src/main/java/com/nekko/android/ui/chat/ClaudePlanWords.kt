package com.nekko.android.ui.chat

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import com.nekko.android.R
import com.nekko.protocol.ClaudePlan
import com.nekko.protocol.ClaudePlanNote
import com.nekko.protocol.ClaudePlanNotice
import com.nekko.protocol.ModelRowState
import com.nekko.protocol.ProviderAccounts
import com.nekko.protocol.ProviderLimits
import com.nekko.protocol.PublicProvider
import android.text.format.DateUtils
import java.text.SimpleDateFormat
import java.util.Date

/** The desktop's words for what a Claude plan includes (claude-plan-models.ts, #2465), localized. */
@Composable
fun ClaudePlanNote.label(): String = when (this) {
    is ClaudePlanNote.Unchecked -> stringResource(R.string.plan_check)
    is ClaudePlanNote.Included -> until?.let { at ->
        val locale = LocalConfiguration.current.locales[0]
        val day = SimpleDateFormat(android.text.format.DateFormat.getBestDateTimePattern(locale, "dMMM"), locale).format(Date(at))
        stringResource(R.string.plan_included_until, day)
    } ?: stringResource(R.string.plan_included)
    is ClaudePlanNote.Capped -> stringResource(R.string.plan_capped, percent)
    ClaudePlanNote.Credits -> stringResource(R.string.plan_credits)
    ClaudePlanNote.NotInPlan -> stringResource(R.string.plan_not_in_plan)
    is ClaudePlanNote.Seat -> stringResource(R.string.plan_seat)
}

/** The line above the composer. */
@Composable
fun ClaudePlanNotice.text(): String = when (this) {
    is ClaudePlanNotice.NearLimit -> stringResource(R.string.plan_near_limit, family, percent)
    is ClaudePlanNotice.AllowanceSpent -> stringResource(R.string.plan_allowance_spent, family, family)
    is ClaudePlanNotice.PlanOnCredits -> stringResource(R.string.plan_on_credits, plan, family)
}

/** One sentence under the row: the desktop's tooltip. [plan] is the login's plan type (`pro`). */
@Composable
fun ClaudePlanNote.detail(plan: String): String {
    val name = ClaudePlan.displayName(plan.trim().lowercase())
    val locale = LocalConfiguration.current.locales[0]
    return when (this) {
        is ClaudePlanNote.Unchecked -> {
            val f = java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM, locale).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
            stringResource(R.string.plan_detail_unchecked, name, ClaudePlan.epochMs(reviewedAt)?.let { f.format(Date(it)) } ?: reviewedAt)
        }
        is ClaudePlanNote.Included -> until?.let { at ->
            val f = java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT, locale)
            stringResource(R.string.plan_detail_included_until, name, f.format(Date(at)))
        } ?: stringResource(R.string.plan_detail_included, name)
        is ClaudePlanNote.Capped -> stringResource(R.string.plan_detail_capped, name, percent)
        ClaudePlanNote.Credits -> stringResource(R.string.plan_detail_credits, name)
        ClaudePlanNote.NotInPlan -> stringResource(R.string.plan_detail_not_in_plan, name)
        is ClaudePlanNote.Seat -> stringResource(R.string.plan_detail_seat, percent)
    }
}

/**
 * What a picker row says beside a model: [note] on its right ("Uses usage credits", "Limit reached"),
 * [detail] under its name (the desktop's tooltip), and whether it is [blocked].
 */
data class PlanWords(val note: String? = null, val detail: String? = null, val blocked: Boolean = false)

/**
 * What a row says beside a model from its provider's limits and plan, as the desktop's picker
 * (#2465): a spent window ("Limit reached") or a family Claude Code refused for want of usage
 * credits ("Needs usage credits") blocks it; a Claude plan login also says what the plan includes
 * for it ("Uses usage credits" for Fable on Pro).
 */
@Composable
fun planWords(provider: PublicProvider, limits: ProviderLimits?, modelId: String): PlanWords {
    val plan = provider.account?.plan?.takeIf { ProviderAccounts.isClaudeLogin(provider) }
    val now = System.currentTimeMillis()
    return when (val state = ClaudePlan.rowState(modelId, plan, limits, now)) {
        is ModelRowState.LimitReached -> {
            val w = state.window
            val reset = w.resetAt?.takeIf { it > now }
            val detail = if (reset == null) stringResource(R.string.row_limit_used_up, w.label)
            else stringResource(R.string.row_limit_used_up_resets, w.label, DateUtils.getRelativeTimeSpanString(reset, now, DateUtils.MINUTE_IN_MILLIS).toString())
            PlanWords(stringResource(R.string.row_limit_reached), detail, blocked = true)
        }
        ModelRowState.NeedsCredits -> PlanWords(stringResource(R.string.plan_needs_credits), stringResource(R.string.row_no_credits), blocked = true)
        is ModelRowState.OnCredits -> PlanWords(stringResource(R.string.plan_credits), state.notice.text())
        ModelRowState.Ready -> {
            val note = plan?.let { ClaudePlan.note(modelId, it, now) } ?: return PlanWords()
            PlanWords(note.label(), note.detail(plan))
        }
    }
}
