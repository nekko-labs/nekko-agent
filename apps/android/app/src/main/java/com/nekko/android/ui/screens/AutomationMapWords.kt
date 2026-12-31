package com.nekko.android.ui.screens

import android.text.format.DateUtils
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import com.nekko.android.R
import com.nekko.android.beyond.MapNotice
import com.nekko.android.beyond.Notice
import android.icu.text.MeasureFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import com.nekko.protocol.Access
import com.nekko.protocol.Fact
import com.nekko.protocol.FactLabel
import com.nekko.protocol.FactValue
import com.nekko.protocol.FlowApps
import com.nekko.protocol.FlowFacts
import com.nekko.protocol.FlowNeed
import com.nekko.protocol.FlowProblem
import com.nekko.protocol.NeedKind
import com.nekko.protocol.StepRan
import com.nekko.protocol.StopReason
import com.nekko.protocol.FlowKind
import com.nekko.protocol.FlowState
import com.nekko.protocol.Say
import com.nekko.protocol.StopRole
import com.nekko.protocol.Words

/*
 * The map's words in the app's languages. The protocol model holds only which phrase and what fills it;
 * the strings live in strings_automation_map.xml and each language's copy of it.
 */

internal fun stateRes(s: FlowState): Int = when (s) {
    FlowState.NEEDS -> R.string.map_state_needs
    FlowState.RUNNING -> R.string.map_state_running
    FlowState.WAITING -> R.string.map_state_waiting
    FlowState.OFF -> R.string.map_state_off
    FlowState.READY -> R.string.map_state_ready
}

internal fun kindRes(k: FlowKind): Int = when (k) {
    FlowKind.SCHEDULED -> R.string.map_kind_scheduled
    FlowKind.EVENT -> R.string.map_kind_event
    FlowKind.HAND -> R.string.map_kind_hand
    FlowKind.CI -> R.string.map_kind_ci
    FlowKind.BUILTIN -> R.string.map_kind_builtin
}

internal fun roleRes(r: StopRole): Int = when (r) {
    StopRole.START -> R.string.map_role_start
    StopRole.AGENT -> R.string.map_role_agent
    StopRole.APP -> R.string.map_role_app
    StopRole.COMMAND -> R.string.map_role_command
    StopRole.ASK -> R.string.map_role_ask
    StopRole.AUTOMATION -> R.string.map_role_automation
}

/** "3h ago" for a time that has gone, "Mon 9:00 AM" or a date for one that is coming. */
@Composable
internal fun momentText(at: Long): String {
    val context = LocalContext.current
    val now = System.currentTimeMillis()
    if (at <= now) return DateUtils.getRelativeTimeSpanString(at, now, DateUtils.MINUTE_IN_MILLIS).toString()
    return dayText(context, at, now)
}

/** "9:00 AM" today, "Mon 9:00 AM" near it, or a date: for "since", which "3 days ago" does not follow. */
internal fun dayText(context: android.content.Context, at: Long, now: Long = System.currentTimeMillis()): String {
    val near = kotlin.math.abs(at - now) < 6 * DateUtils.DAY_IN_MILLIS
    val sameDay = DateUtils.isToday(at)
    val flags = when {
        sameDay -> DateUtils.FORMAT_SHOW_TIME
        near -> DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY
        else -> DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH
    }
    return DateUtils.formatDateTime(context, at, flags)
}

@Composable
internal fun wordsText(w: Words): String {
    val a = w.args
    fun app(i: Int) = FlowApps.name(a.getOrNull(i).orEmpty())
    return when (w.say) {
        Say.START_MANUAL -> stringResource(R.string.map_start_manual)
        Say.START_SCHEDULE -> stringResource(R.string.map_start_schedule)
        Say.START_CLI -> stringResource(R.string.map_start_cli)
        Say.START_SLACK -> stringResource(R.string.map_start_slack)
        Say.START_GIT -> stringResource(R.string.map_start_git)
        Say.START_CONNECTOR -> stringResource(R.string.map_start_connector)
        Say.START_WEBHOOK -> stringResource(R.string.map_start_webhook)
        Say.START_APP -> stringResource(R.string.map_start_app, app(0))
        Say.START_DAILY -> stringResource(R.string.map_start_daily, a.getOrNull(0).orEmpty())
        Say.START_WEEKDAYS -> stringResource(R.string.map_start_weekdays, a.getOrNull(0).orEmpty())
        Say.START_RANGE -> stringResource(R.string.map_start_range, a.getOrNull(0).orEmpty(), a.getOrNull(1).orEmpty(), a.getOrNull(2).orEmpty())
        Say.START_DAYS -> stringResource(R.string.map_start_days, a.getOrNull(0).orEmpty(), a.getOrNull(1).orEmpty())
        Say.START_MONTHLY -> stringResource(R.string.map_start_monthly, a.getOrNull(0).orEmpty(), a.getOrNull(1).orEmpty())
        Say.START_ONCE -> stringResource(R.string.map_start_once, w.at?.let { momentText(it) }.orEmpty())
        Say.START_EVERY_MINUTE -> stringResource(R.string.map_start_every_minute)
        Say.START_EVERY_HOUR -> stringResource(R.string.map_start_every_hour)
        Say.START_EVERY_MINUTES -> stringResource(R.string.map_start_every_minutes, a.getOrNull(0).orEmpty())
        Say.START_EVERY_HOURS -> stringResource(R.string.map_start_every_hours, a.getOrNull(0).orEmpty())
        Say.STEP_PROMPT -> stringResource(R.string.map_step_prompt)
        Say.STEP_SKILL -> stringResource(R.string.map_step_skill)
        Say.STEP_WORKFLOW -> stringResource(R.string.map_step_workflow)
        Say.STEP_SHELL -> stringResource(R.string.map_step_shell)
        Say.STEP_ACTION -> stringResource(R.string.map_step_action)
        Say.STEP_ACTION_APP -> stringResource(R.string.map_step_action_app, app(0))
        Say.STEP_APPROVE -> stringResource(R.string.map_step_approve)
        Say.NOTE_RAN -> stringResource(R.string.map_note_ran, w.at?.let { momentText(it) }.orEmpty())
        Say.NOTE_NOT_RUN -> stringResource(R.string.map_note_not_run)
        Say.NOTE_STARTED, Say.NOTE_RUNNING -> stringResource(R.string.map_note_running)
        Say.NOTE_WAITS_YES -> stringResource(R.string.map_note_waits_yes)
        Say.NOTE_STOPPED -> w.at?.let { stringResource(R.string.map_note_stopped_at, momentText(it)) } ?: stringResource(R.string.map_note_stopped)
        Say.NOTE_WAITS_AWAY -> stringResource(R.string.map_note_waits_away)
        Say.NOTE_OFF -> stringResource(R.string.map_note_off)
        Say.NOTE_DONE -> stringResource(R.string.map_stop_did_done)
        Say.NOTE_PAUSED -> stringResource(R.string.map_note_paused)
        Say.NOTE_NEEDS -> stringResource(R.string.map_note_needs, w.needs.map { needText(it) }.joinToString(", "))
        Say.NOTE_NEXT -> stringResource(R.string.map_note_next, w.at?.let { momentText(it) }.orEmpty())
    }
}

/** A need inside a sentence: "Needs a model", "Needs Gmail". A list does not name a key or an account. */
@Composable
internal fun needText(n: FlowNeed): String = when {
    n.kind == NeedKind.MODEL -> stringResource(R.string.map_need_model)
    n.label != null -> n.label!!
    n.app != null -> FlowApps.name(n.app!!)
    n.kind == NeedKind.HYPERGATE -> stringResource(R.string.map_need_key)
    else -> stringResource(R.string.map_need_app)
}

/** The same as a line of its own. */
@Composable
internal fun needName(n: FlowNeed): String = if (n.kind == NeedKind.MODEL) stringResource(R.string.map_need_model_name) else needText(n)

@Composable
internal fun needAction(n: FlowNeed, computer: String): String = stringResource(
    if (n.kind == NeedKind.MODEL) R.string.map_need_choose else if (n.access) R.string.map_need_allow else R.string.map_need_connect, computer,
)

@Composable
internal fun stoppedText(p: FlowProblem.Stopped, step: String?): String {
    val need = p.need
    return when {
        p.reason == StopReason.SETUP && step != null && need != null -> stringResource(R.string.map_stopped_setup, step, needText(need))
        p.reason == StopReason.SIGN_IN && need != null -> stringResource(R.string.map_stopped_sign_in, needName(need))
        p.reason == StopReason.NETWORK && step != null -> stringResource(R.string.map_stopped_network, step)
        p.reason == StopReason.CIRCLES -> stringResource(R.string.map_stopped_circles)
        p.reason == StopReason.BUSY -> stringResource(R.string.map_stopped_busy)
        p.reason == StopReason.INTERRUPTED -> stringResource(R.string.map_stopped_interrupted)
        step != null -> stringResource(R.string.map_stopped_at, step)
        else -> stringResource(R.string.map_stopped_before)
    }
}

@Composable
internal fun factLabel(f: Fact): String = when (f.label) {
    FactLabel.INSTRUCTIONS -> stringResource(R.string.map_fact_instructions)
    FactLabel.SKILL -> stringResource(R.string.map_fact_skill)
    FactLabel.COMMAND -> stringResource(R.string.map_fact_command)
    FactLabel.FOLDER -> stringResource(R.string.map_fact_folder)
    FactLabel.ACTION -> stringResource(R.string.map_fact_action)
    FactLabel.AUTOMATION -> stringResource(R.string.map_fact_automation)
    FactLabel.SHOWS_YOU -> stringResource(R.string.map_fact_shows)
    FactLabel.FILES -> stringResource(R.string.map_fact_files)
    FactLabel.ALSO_TOLD -> stringResource(R.string.map_fact_told)
    FactLabel.MODEL -> stringResource(R.string.map_fact_model)
    FactLabel.MAY_DO -> stringResource(R.string.map_fact_may)
    FactLabel.ONLY_WHEN -> stringResource(R.string.map_fact_when)
    FactLabel.RETRIES -> stringResource(R.string.map_fact_retries)
    FactLabel.GIVES_UP -> stringResource(R.string.map_fact_gives_up)
    FactLabel.IF_FAILS -> stringResource(R.string.map_fact_fails)
    FactLabel.IF_NO -> stringResource(R.string.map_fact_no)
    FactLabel.FIELD -> FlowFacts.fieldWords(f.field.orEmpty())
}

@Composable
internal fun factText(v: FactValue): String = when (v) {
    is FactValue.Text -> v.text
    is FactValue.Hidden -> stringResource(R.string.map_kept_on_computer) + v.host?.let { " ($it)" }.orEmpty()
    is FactValue.Count -> v.n.toString()
    is FactValue.Seconds -> tookText(v.n)
    is FactValue.Tools -> stringResource(R.string.map_may_tools, v.tools.joinToString(", "))
    is FactValue.May -> stringResource(
        when (v.access) {
            Access.NONE -> R.string.map_may_none
            Access.READ -> R.string.map_may_read
            Access.ALLOWLIST -> R.string.map_may_allowlist
            Access.WORKSPACE -> R.string.map_may_workspace
            Access.WORKSPACE_ASKS -> R.string.map_may_workspace_asks
        },
    )
    FactValue.GoesOn -> stringResource(R.string.map_fail_go_on)
    FactValue.Ends -> stringResource(R.string.map_fail_end)
    FactValue.Stops -> stringResource(R.string.map_fail_stop)
    is FactValue.Back -> stringResource(R.string.map_fail_back, v.step)
}

/** "1 min, 12 sec", in the phone's language. */
internal fun tookText(seconds: Int): String {
    val parts = listOf(seconds / 3600 to MeasureUnit.HOUR, seconds % 3600 / 60 to MeasureUnit.MINUTE, seconds % 60 to MeasureUnit.SECOND)
        .filter { it.first > 0 }.ifEmpty { listOf(0 to MeasureUnit.SECOND) }.take(2).map { Measure(it.first, it.second) }
    return MeasureFormat.getInstance(java.util.Locale.getDefault(), MeasureFormat.FormatWidth.SHORT).formatMeasures(*parts.toTypedArray())
}

/** "Done · 5 hr. ago · 12 sec · attempt 2". */
@Composable
internal fun ranText(r: StepRan): String = listOfNotNull(
    stringResource(
        when (r.status) {
            "success" -> R.string.map_stop_did_done
            "failure" -> R.string.map_stop_did_failed
            "running" -> R.string.map_stop_did_running
            "skipped" -> R.string.map_ran_skipped
            else -> R.string.map_state_waiting
        },
    ),
    r.startedAt?.let { momentText(it) }, r.seconds?.let { tookText(it) }, if (r.attempt > 1) stringResource(R.string.map_ran_attempt, r.attempt) else null,
).joinToString(" · ")

@Composable
internal fun railText(app: String, uses: Int): String = pluralStringResource(R.plurals.map_rail_app, uses, FlowApps.name(app), uses)

@Composable
internal fun noticeText(n: Notice, computer: String): String = when (n.kind) {
    MapNotice.STALE -> stringResource(R.string.map_stale)
    MapNotice.LOST -> stringResource(R.string.map_lost)
    MapNotice.OFFLINE -> stringResource(R.string.map_offline)
    MapNotice.NOT_SAVED -> stringResource(R.string.map_not_saved)
    MapNotice.GONE -> stringResource(R.string.map_gone)
    MapNotice.NO_MODEL -> stringResource(R.string.map_no_model)
    MapNotice.SAVED -> stringResource(R.string.map_saved)
    MapNotice.ON -> stringResource(R.string.map_is_on)
    MapNotice.NEEDS_ANSWER -> stringResource(R.string.map_needs_answer)
    MapNotice.REFUSED -> n.text?.takeIf { it.isNotBlank() } ?: stringResource(R.string.map_at_computer, computer)
}
