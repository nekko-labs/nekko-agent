package com.nekko.android.ui.customize

import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.findRootCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.monitors.WORKING_STEPS
import com.nekko.android.ui.chat.RunningDots
import com.nekko.android.ui.settings.SettingsDeps
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.WorkingSteps
import kotlinx.coroutines.delay

/** A step of a sample reply; [what] is the file or command it names, [now] the folded line while it runs. */
private class Step(val icon: ImageVector, @param:StringRes val text: Int, val what: String?, @param:StringRes val now: Int)

private class Sample(@param:StringRes val title: Int, @param:StringRes val ask: Int, val coding: Boolean, val steps: List<Step>)

private val SAMPLES = listOf(
    Sample(R.string.steps_coding_title, R.string.steps_coding_ask, coding = true, listOf(
        Step(Icons.Outlined.Search, R.string.steps_searched, "redirect", R.string.steps_searching_now),
        Step(Icons.Outlined.Description, R.string.steps_read, "auth/callback.ts", R.string.steps_reading_now),
        Step(Icons.Outlined.Edit, R.string.steps_edited, "auth/session.ts", R.string.steps_editing_now),
        Step(Icons.Outlined.Terminal, R.string.steps_running, "npm test", R.string.steps_tests_now),
    )),
    Sample(R.string.steps_other_title, R.string.steps_other_ask, coding = false, listOf(
        Step(Icons.Outlined.Search, R.string.steps_towns, null, R.string.steps_web_now),
        Step(Icons.Outlined.Public, R.string.steps_guides, null, R.string.steps_guides_now),
        Step(Icons.Outlined.Search, R.string.steps_hotels, null, R.string.steps_hotels_now),
        Step(Icons.Outlined.Public, R.string.steps_trains, null, R.string.steps_trains),
    )),
)
private const val LAST = 4
private const val STEP_MS = 1300L

/** Customize > Working steps: the choice, over two sample chats it opens and folds. */
@Composable
internal fun WorkingStepsSection(deps: SettingsDeps) {
    val choice by deps.phonePrefs.flow(WORKING_STEPS).collectAsStateWithLifecycle()
    val still = rememberReduceMotion()
    // Plays once, when it is scrolled to: it sits at the foot of the page.
    var seen by rememberSaveable { mutableStateOf(false) }
    var plays by remember { mutableIntStateOf(0) }
    // At the first step until then, so nothing on screen goes back when it starts.
    var done by remember { mutableIntStateOf(if (still || seen) LAST else 1) }
    LaunchedEffect(plays) {
        if (plays == 0 || still) return@LaunchedEffect
        done = 1
        while (done < LAST) { delay(STEP_MS); done++ }
    }
    Section(stringResource(R.string.customize_working_steps), stringResource(R.string.customize_steps_help)) {
        Column(Modifier.padding(horizontal = EDGE)) {
            Choices(
                stringResource(R.string.customize_working_steps),
                listOf(WorkingSteps.SMART to stringResource(R.string.steps_smart), WorkingSteps.SHOW to stringResource(R.string.steps_show), WorkingSteps.FOLD to stringResource(R.string.steps_fold)),
                choice, tag = { "customize.steps.${it.wire}" }, modifier = Modifier.padding(top = 8.dp),
            ) { deps.phonePrefs.set(WORKING_STEPS, it) }
            val detail = when (choice) {
                WorkingSteps.SMART -> R.string.steps_smart_detail
                WorkingSteps.SHOW -> R.string.steps_show_detail
                WorkingSteps.FOLD -> R.string.steps_fold_detail
            }
            Quiet(stringResource(detail), Modifier.padding(top = 10.dp).heightIn(min = 40.dp))
            Column(
                Modifier.onGloballyPositioned { at ->
                    // Half of it, or half a screen too short to hold that much.
                    val enough = minOf(at.size.height, at.findRootCoordinates().size.height) / 2
                    if (!seen && enough > 0 && at.boundsInRoot().height >= enough) { seen = true; plays++ }
                },
            ) { SAMPLES.forEach { SampleChat(it, open = !choice.folded(it.coding), done = done) } }
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Quiet(stringResource(R.string.steps_sample), Modifier.weight(1f))
                TextButton(onClick = { plays++ }, modifier = Modifier.testTag("customize.steps.again")) { Text(stringResource(R.string.steps_again), color = Nekko.palette.accent) }
            }
        }
    }
}

/** One sample, mid-reply, because that is when the choice shows. A picture: a screen reader has the choice's own words. */
@Composable
private fun SampleChat(chat: Sample, open: Boolean, done: Int) {
    val p = Nekko.palette
    val turn by animateFloatAsState(if (open) 0f else -90f, tween(260), label = "chevron")
    val words = MaterialTheme.typography.bodyMedium
    Column(Modifier.padding(top = 12.dp).clearAndSetSemantics { testTag = "customize.steps.chat.${if (chat.coding) "coding" else "other"}.${if (open) "open" else "folded"}" }) {
        Text(stringResource(chat.title), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.inkSoft, modifier = Modifier.padding(bottom = 8.dp))
        Column(Modifier.fillMaxWidth().background(p.surface, RoundedCornerShape(20.dp)).border(1.dp, p.line, RoundedCornerShape(20.dp)).padding(14.dp)) {
            Ask(stringResource(chat.ask), words)
            Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp).rotate(turn))
                Crossfade(done, animationSpec = tween(200), label = "now") {
                    Text(stringResource(chat.steps[it - 1].now), style = words, fontWeight = FontWeight.Medium, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            AnimatedVisibility(open, enter = expandVertically(tween(260)) + fadeIn(tween(200)), exit = shrinkVertically(tween(260)) + fadeOut(tween(200))) {
                Column(Modifier.fillMaxWidth()) {
                    chat.steps.forEachIndexed { i, step ->
                        AnimatedVisibility(i < done, enter = expandVertically(tween(260)) + fadeIn(tween(200)), exit = shrinkVertically(tween(150)) + fadeOut(tween(150))) {
                            StepLine(step, live = i == done - 1)
                        }
                    }
                }
            }
            Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                RunningDots(p.accent)
                Text(stringResource(R.string.steps_working), fontSize = 13.sp, fontWeight = FontWeight.Medium, color = p.accent)
            }
        }
    }
}

@Composable
private fun StepLine(step: Step, live: Boolean) {
    val p = Nekko.palette
    val color by animateColorAsState(if (live) p.accent else p.inkSoft, label = "step")
    Row(
        Modifier.padding(start = 7.dp).heightIn(min = 28.dp).drawBehind { drawLine(p.line, Offset.Zero, Offset(0f, size.height), 1.dp.toPx()) }.padding(start = 16.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(step.icon, contentDescription = null, tint = color, modifier = Modifier.size(16.dp))
        val text = if (step.what == null) buildAnnotatedString { append(stringResource(step.text)) } else {
            val line = stringResource(step.text, step.what)
            buildAnnotatedString {
                append(line)
                val at = line.indexOf(step.what)
                if (at >= 0) addStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 12.5.sp), at, at + step.what.length)
            }
        }
        Text(text, style = MaterialTheme.typography.bodyMedium, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
