package com.nekko.android.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Circle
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.data.PlanDisplay
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.PlanStep

/**
 * The agent's plan, the last item of the transcript (the iPhone's PlanLine, `phone-plan-in-chat-design-v2.html`).
 * Folded it is one row: the word "Plan", one short line per step (green when done, the track colour
 * otherwise) and a faint chevron. What is happening now is the activity row's to say, so the row has
 * no current step, no count and no accent. A tap unfolds the whole list beneath it: a check for done,
 * a ring for the rest. [mode] decides whether it starts unfolded; [PlanDisplay.HIDDEN] draws nothing.
 */
@Composable
fun PlanLine(steps: List<PlanStep>, mode: PlanDisplay, modifier: Modifier = Modifier) {
    if (mode == PlanDisplay.HIDDEN || steps.isEmpty()) return
    val p = Nekko.palette
    var open by remember(mode) { mutableStateOf(mode == PlanDisplay.FULL) }
    val still = rememberReduceMotion()
    val done = steps.count { it.squeezed }
    val label = stringResource(R.string.plan_line_label, done, steps.size)
    val state = stringResource(if (open) R.string.chat_expanded else R.string.chat_collapsed)
    val turn by animateFloatAsState(if (open) 180f else 0f, if (still) snap() else tween(200, easing = LinearOutSlowInEasing), label = "plan chevron")
    Column(modifier.fillMaxWidth().testTag("chat.plan")) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .clickable(role = Role.Button) { open = !open }
                .semantics(mergeDescendants = true) { contentDescription = label; stateDescription = state }
                .testTag("chat.planRow"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.plan_title), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                steps.forEach { step ->
                    Row(
                        Modifier.weight(1f).widthIn(min = 6.dp).height(3.dp)
                            .background(if (step.squeezed) p.success else p.line, RoundedCornerShape(2.dp)),
                    ) {}
                }
            }
            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(18.dp).rotate(turn))
        }
        AnimatedVisibility(
            open,
            enter = if (still) fadeIn(snap()) else fadeIn(tween(200, easing = LinearOutSlowInEasing)) + expandVertically(tween(200, easing = LinearOutSlowInEasing)),
            exit = if (still) fadeOut(snap()) else fadeOut(tween(200, easing = LinearOutSlowInEasing)) + shrinkVertically(tween(200, easing = LinearOutSlowInEasing)),
        ) {
            Column(Modifier.padding(bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                steps.forEach { step -> androidx.compose.runtime.key(step.id) { StepLine(step) } }
            }
        }
    }
}

@Composable
private fun StepLine(step: PlanStep) {
    val p = Nekko.palette
    val done = step.status == PlanStep.Status.DONE
    val status = stringResource(when (step.status) {
        PlanStep.Status.DONE -> R.string.plan_done
        PlanStep.Status.SKIPPED -> R.string.plan_skipped
        else -> R.string.plan_pending
    })
    Row(
        Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = "${step.title}, $status" }.testTag("chat.planStep.${step.id}"),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(
            if (done) Icons.Filled.Check else Icons.Outlined.Circle, contentDescription = null,
            tint = if (done) p.success else p.inkFaint,
            modifier = Modifier.padding(top = 3.dp).size(if (done) 16.dp else 12.dp),
        )
        Text(
            step.title, style = MaterialTheme.typography.bodyMedium,
            color = if (step.squeezed) p.inkSoft else p.ink,
            textDecoration = if (step.status == PlanStep.Status.SKIPPED) TextDecoration.LineThrough else null,
            modifier = Modifier.weight(1f),
        )
    }
}
