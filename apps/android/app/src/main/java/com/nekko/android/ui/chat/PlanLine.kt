package com.nekko.android.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Circle
import androidx.compose.material.icons.outlined.RadioButtonChecked
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.data.PlanDisplay
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.AgentPlan
import com.nekko.protocol.PlanStep

/**
 * The agent's plan, the last item of the transcript (the iPhone's PlanLine, `phone-plan-in-chat-design-v3.html`).
 * Folded it is one row: the word "Plan", one short line per step (green when done, the track colour
 * when still to do) and a faint chevron. While a turn runs ([moment]), the step being worked pulses in
 * the accent and is named under the row; when the reply finishes well, Done sits beside the lines. A
 * tap unfolds the whole list beneath it. [mode] decides whether it starts unfolded; [PlanDisplay.HIDDEN] draws nothing.
 */
@Composable
fun PlanLine(steps: List<PlanStep>, mode: PlanDisplay, modifier: Modifier = Modifier, moment: AgentPlan.Moment = AgentPlan.Moment.IDLE) {
    if (mode == PlanDisplay.HIDDEN || steps.isEmpty()) return
    val p = Nekko.palette
    var open by remember(mode) { mutableStateOf(mode == PlanDisplay.FULL) }
    val still = rememberReduceMotion()
    val done = steps.count { it.squeezed }
    val named = AgentPlan.named(steps, moment)
    val label = listOfNotNull(
        stringResource(R.string.plan_line_label, done, steps.size),
        named?.let { "${stringResource(R.string.plan_active)}: ${it.title}" },
        stringResource(R.string.turn_done).takeIf { moment == AgentPlan.Moment.DONE },
    ).joinToString(". ")
    val pulse = planPulse(named != null && moment == AgentPlan.Moment.WORKING)
    val state = stringResource(if (open) R.string.chat_expanded else R.string.chat_collapsed)
    val turn by animateFloatAsState(if (open) 180f else 0f, if (still) snap() else tween(200, easing = LinearOutSlowInEasing), label = "plan chevron")
    Column(modifier.fillMaxWidth().testTag("chat.plan")) {
        Column(
            Modifier.fillMaxWidth()
                .clickable(role = Role.Button) { open = !open }
                .clearAndSetSemantics {
                    contentDescription = label; stateDescription = state; role = Role.Button
                    onClick { open = !open; true }
                    testTag = "chat.planRow"
                },
        ) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(stringResource(R.string.plan_title), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    steps.forEach { step ->
                        val current = named != null && step.status == PlanStep.Status.ACTIVE
                        // The track stays under the pulse, so the line never disappears.
                        Box(Modifier.weight(1f).widthIn(min = 6.dp).height(3.dp).background(p.line, RoundedCornerShape(2.dp))) {
                            if (step.squeezed || current) Box(
                                Modifier.matchParentSize()
                                    .then(if (current) Modifier.graphicsLayer { alpha = pulse() } else Modifier)
                                    .background(if (step.squeezed) p.success else p.accent, RoundedCornerShape(2.dp)),
                            )
                        }
                    }
                }
                // The reply's own Done (TurnDetailsRow), which leaves its closing line while the plan says it.
                if (moment == AgentPlan.Moment.DONE) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Icon(Icons.Filled.Check, contentDescription = null, tint = p.success, modifier = Modifier.size(14.dp))
                    Text(stringResource(R.string.turn_done), style = MaterialTheme.typography.bodySmall, color = p.success, maxLines = 1)
                }
                Icon(Icons.Filled.KeyboardArrowDown, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(18.dp).rotate(turn))
            }
            // Unfolded, the list itself marks the step being worked.
            if (named != null && !open) Text(
                named.title, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.offset(y = (-8).dp).activeLabel(moment == AgentPlan.Moment.WORKING),
            )
        }
        AnimatedVisibility(
            open,
            enter = if (still) fadeIn(snap()) else fadeIn(tween(200, easing = LinearOutSlowInEasing)) + expandVertically(tween(200, easing = LinearOutSlowInEasing)),
            exit = if (still) fadeOut(snap()) else fadeOut(tween(200, easing = LinearOutSlowInEasing)) + shrinkVertically(tween(200, easing = LinearOutSlowInEasing)),
        ) {
            Column(Modifier.padding(bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                steps.forEach { step -> androidx.compose.runtime.key(step.id) {
                    StepLine(step, current = named != null && step.status == PlanStep.Status.ACTIVE, pulse)
                } }
            }
        }
    }
}

/**
 * A slow breath in opacity, in step with the status words' sweep ([activeLabel], 1.6s there and back).
 * Read only while drawing, so it never recomposes; still when nothing is worked or motion is off.
 */
@Composable
private fun planPulse(active: Boolean): () -> Float {
    if (!active || !motionEnabled()) return { 1f }
    val alpha = rememberInfiniteTransition(label = "plan step").animateFloat(
        1f, 0.3f, infiniteRepeatable(tween(800, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "pulse",
    )
    return { alpha.value }
}

@Composable
private fun StepLine(step: PlanStep, current: Boolean, pulse: () -> Float) {
    val p = Nekko.palette
    val done = step.status == PlanStep.Status.DONE
    val status = stringResource(when {
        current -> R.string.plan_active
        step.status == PlanStep.Status.DONE -> R.string.plan_done
        step.status == PlanStep.Status.SKIPPED -> R.string.plan_skipped
        else -> R.string.plan_pending
    })
    Row(
        Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = "${step.title}, $status"; testTag = "chat.planStep.${step.id}" },
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(
            if (done) Icons.Filled.Check else if (current) Icons.Outlined.RadioButtonChecked else Icons.Outlined.Circle, contentDescription = null,
            tint = if (done) p.success else if (current) p.accent else p.inkFaint,
            modifier = Modifier.padding(top = 3.dp).size(if (done) 16.dp else 12.dp)
                .then(if (current) Modifier.graphicsLayer { alpha = pulse() } else Modifier),
        )
        Text(
            step.title, style = MaterialTheme.typography.bodyMedium,
            color = if (step.squeezed) p.inkSoft else p.ink,
            textDecoration = if (step.status == PlanStep.Status.SKIPPED) TextDecoration.LineThrough else null,
            modifier = Modifier.weight(1f),
        )
    }
}
