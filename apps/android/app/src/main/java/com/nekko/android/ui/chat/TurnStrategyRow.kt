package com.nekko.android.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.TurnStrategy

/** The collapsed line's words: the approach (with the role only when it orchestrates), then the model. */
internal fun strategySummary(tools: String, role: String, strategy: TurnStrategy): String {
    val approach = when (strategy.orchestration) {
        TurnStrategy.Orchestration.DIRECT, TurnStrategy.Orchestration.EXTERNAL -> tools
        else -> "$tools · $role"
    }
    val model = strategy.modelId?.takeIf { it.isNotEmpty() } ?: return approach
    return "$approach · $model"
}

/**
 * A turn’s admitted strategy, not an activity indicator. As on the desktop and the iPhone:
 * one collapsed line (brain-gear, approach and model, then the planned sub-agent model behind
 * its glyph), with what the turn recorded behind a tap (#3817, #4181).
 */
@Composable
internal fun TurnStrategyRow(strategy: TurnStrategy) {
    val p = Nekko.palette
    var open by rememberSaveable { mutableStateOf(false) }
    val tools = stringResource(when (strategy.tools) {
        TurnStrategy.Tools.CODE -> R.string.strategy_code
        TurnStrategy.Tools.LIST -> R.string.strategy_list
        TurnStrategy.Tools.NONE -> R.string.strategy_none
        TurnStrategy.Tools.CLAUDE_CODE -> R.string.strategy_claude_code
    })
    val role = stringResource(when (strategy.orchestration) {
        TurnStrategy.Orchestration.DIRECT -> R.string.strategy_direct
        TurnStrategy.Orchestration.COORDINATOR -> R.string.strategy_coordinator
        TurnStrategy.Orchestration.WORKER -> R.string.strategy_worker
        TurnStrategy.Orchestration.EXTERNAL -> R.string.strategy_external_role
    })
    val reason = strategy.reason?.let {
        stringResource(when (it) {
            TurnStrategy.Reason.NOT_NEEDED -> R.string.strategy_reason_not_needed
            TurnStrategy.Reason.REQUESTED -> R.string.strategy_reason_requested
            TurnStrategy.Reason.SEPARABLE -> R.string.strategy_reason_separable
            TurnStrategy.Reason.UNAVAILABLE -> R.string.strategy_reason_unavailable
            TurnStrategy.Reason.OFF -> R.string.strategy_reason_off
        })
    }
    val summary = strategySummary(tools, role, strategy)
    val subagent = strategy.subagentModelId?.takeIf { it.isNotEmpty() }
        ?: if (strategy.subagentsDeferred) stringResource(R.string.strategy_at_delegation) else null
    val heading = stringResource(R.string.strategy_heading)
    val described = if (subagent != null) "$heading: $summary, ${stringResource(R.string.strategy_subagents_spoken, subagent)}" else "$heading: $summary"
    val state = stringResource(if (open) R.string.strategy_expanded else R.string.strategy_collapsed)
    val line = buildAnnotatedString {
        append(summary)
        if (subagent != null) {
            append(" · ")
            appendInlineContent("bots", "·")
            append(" $subagent")
        }
    }
    val inline = mapOf("bots" to InlineTextContent(Placeholder(1.1.em, 1.1.em, PlaceholderVerticalAlign.Center)) {
        Icon(painterResource(R.drawable.ic_strategy_bots), contentDescription = null, tint = p.inkFaint)
    })
    val metrics = buildList {
        add(stringResource(R.string.strategy_tools_label) to tools)
        add(stringResource(R.string.strategy_role_label) to (reason?.let { "$role · $it" } ?: role))
        strategy.modelId?.takeIf { it.isNotEmpty() }?.let { add(stringResource(R.string.strategy_model_label) to it) }
        val sub = strategy.subagentModelId?.takeIf { it.isNotEmpty() }
            ?: if (strategy.subagentsDeferred) stringResource(R.string.strategy_at_delegation_title) else null
        sub?.let { add(stringResource(R.string.strategy_subagents_label) to it) }
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 32.dp)
                .clickable(role = Role.Button) { open = !open }
                .semantics(mergeDescendants = true) {
                    contentDescription = described
                    stateDescription = state
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(painterResource(R.drawable.ic_strategy_brain_gear), contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(14.dp))
            Text(line, inlineContent = inline, style = MaterialTheme.typography.bodySmall, color = p.inkFaint,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            Spacer(Modifier.weight(1f))
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint,
                modifier = Modifier.size(16.dp).rotate(if (open) 90f else 0f))
        }
        AnimatedVisibility(open, enter = fadeIn(), exit = fadeOut()) {
            Column(Modifier.padding(start = 20.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                for ((label, value) in metrics) {
                    Row {
                        Text(label, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.width(84.dp))
                        Text(value, style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                    }
                }
            }
        }
    }
}
