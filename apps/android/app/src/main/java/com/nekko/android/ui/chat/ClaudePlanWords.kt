package com.nekko.android.ui.chat

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import com.nekko.android.R
import com.nekko.protocol.ClaudePlan
import com.nekko.protocol.ClaudePlanNote
import com.nekko.protocol.ClaudePlanNotice
import com.nekko.protocol.ProviderAccounts
import com.nekko.protocol.ProviderLimits
import com.nekko.protocol.PublicProvider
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

/** What a picker row on a Claude plan login says: a note, or why the model is blocked. */
data class PlanWords(val note: String? = null, val blocked: String? = null)

/**
 * What a Claude plan login says beside a model (#2465): that Claude Code refused it for want of
 * usage credits, which blocks it, else what the plan includes for it ("Uses usage credits" for
 * Fable on Pro). Nothing for other providers and models.
 */
@Composable
fun planWords(provider: PublicProvider, limits: ProviderLimits?, modelId: String): PlanWords {
    if (!ProviderAccounts.isClaudeLogin(provider)) return PlanWords()
    if (limits?.needsCredits(modelId) == true) return PlanWords(blocked = stringResource(R.string.plan_needs_credits))
    return PlanWords(note = ClaudePlan.note(modelId, provider.account?.plan, System.currentTimeMillis())?.label())
}
