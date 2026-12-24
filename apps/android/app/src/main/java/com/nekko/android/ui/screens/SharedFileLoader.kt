package com.nekko.android.ui.screens

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.library.JoinCard
import com.nekko.android.ui.library.LibrarySharing
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.SharedOpening
import com.nekko.protocol.SharedProblem
import com.nekko.protocol.SharedStage

/**
 * The card over Library while a share link opens (#4729; the desktop's SharedFileLoader, frames 9-11 of
 * nekko-designs/share-link-open-or-view-design.html): Downloading from Nekko Cloud, Unlocking on this phone, Opening in
 * Library, each ticked as it finishes, then it fades as the file opens. A problem stays on the card with one way forward.
 */
@Composable
internal fun SharedLoader(opening: SharedOpening, sharing: LibrarySharing?, onClose: () -> Unit) {
    val p = Nekko.palette
    // Rises in once; fades out over the opened file (the screen drops it 150 ms after [SharedOpening.opened]).
    val shown = remember { MutableTransitionState(false) }.apply { targetState = opening.opened == null }
    AnimatedVisibility(
        visibleState = shown,
        enter = fadeIn(tween(180)) + slideInVertically(tween(220)) { it / 12 },
        exit = fadeOut(tween(150)),
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .background(p.paper.copy(alpha = 0.72f))
                // The veil takes every touch: nothing under the card moves while a link opens. (Not clickable, which
                // would merge the card into one node for TalkBack.)
                .pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } } }
                .testTag("library.sharedLoader"),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .padding(20.dp)
                    .widthIn(max = 420.dp)
                    .fillMaxWidth()
                    .imePadding()
                    .clip(RoundedCornerShape(20.dp))
                    .background(p.surface)
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val problem = opening.problem
                when {
                    problem == null -> Progress(opening)
                    sharing != null && (problem == SharedProblem.SIGN_IN || problem == SharedProblem.DENIED) -> JoinCard(opening, sharing, onClose)
                    else -> Problem(opening, problem, onClose)
                }
            }
        }
    }
}

private val FILL = mapOf(SharedStage.DOWNLOAD to 0.3f, SharedStage.UNLOCK to 0.7f, SharedStage.OPEN to 1f)

@Composable
private fun Progress(opening: SharedOpening) {
    val p = Nekko.palette
    val title = opening.name?.let { stringResource(R.string.library_shared_opening, it) } ?: stringResource(R.string.library_shared_opening_unnamed)
    val label = stringResource(R.string.library_shared_progress)
    Text(
        title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Medium, color = p.ink, maxLines = 2,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("library.sharedLoader.title"),
    )
    Text(stringResource(R.string.library_shared_from_cloud), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
    val fill by animateFloatAsState(if (opening.opened != null) 1f else FILL.getValue(opening.stage), tween(260), label = "fill")
    Box(
        Modifier
            .padding(vertical = 8.dp)
            .fillMaxWidth()
            .height(4.dp)
            .clip(CircleShape)
            .background(p.surface2)
            .semantics { contentDescription = label; progressBarRangeInfo = ProgressBarRangeInfo(fill, 0f..1f) },
    ) {
        Box(Modifier.fillMaxSize().graphicsLayer { scaleX = fill; transformOrigin = androidx.compose.ui.graphics.TransformOrigin(0f, 0.5f) }.background(p.accent))
    }
    val at = SharedStage.entries.indexOf(opening.stage)
    val steps = listOf(
        Triple(SharedStage.DOWNLOAD, R.string.library_shared_step_download, R.string.library_shared_step_downloaded),
        Triple(SharedStage.UNLOCK, R.string.library_shared_step_unlock, R.string.library_shared_step_unlocked),
        Triple(SharedStage.OPEN, R.string.library_shared_step_open, R.string.library_shared_step_open),
    )
    steps.forEachIndexed { i, (stage, doing, done) ->
        val state = when {
            i < at || opening.opened != null -> StepState.DONE
            i == at -> StepState.ON
            else -> StepState.NEXT
        }
        Row(
            Modifier.heightIn(min = 32.dp).testTag("library.sharedLoader.step.${stage.name.lowercase()}.${state.name.lowercase()}"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Mark(state)
            Text(
                stringResource(if (state == StepState.DONE) done else doing),
                style = MaterialTheme.typography.bodyMedium,
                color = if (state == StepState.NEXT) p.inkFaint else p.ink,
            )
        }
    }
}

private enum class StepState { DONE, ON, NEXT }

@Composable
private fun Mark(state: StepState) {
    val p = Nekko.palette
    Box(
        Modifier.size(18.dp).clip(CircleShape).background(
            when (state) {
                StepState.DONE -> p.accent
                StepState.ON -> p.accentSoft
                StepState.NEXT -> p.surface2
            },
        ),
        contentAlignment = Alignment.Center,
    ) {
        when (state) {
            StepState.DONE -> Icon(Icons.Filled.Check, contentDescription = null, tint = p.accentInk, modifier = Modifier.size(12.dp))
            StepState.ON -> Box(Modifier.size(6.dp).clip(CircleShape).background(p.accent))
            StepState.NEXT -> {}
        }
    }
}

@Composable
private fun Problem(opening: SharedOpening, problem: SharedProblem, onClose: () -> Unit) {
    val p = Nekko.palette
    val context = LocalContext.current
    val (heading, words) = when (problem) {
        // Joined on the card itself ([JoinCard]) wherever Nekko Cloud is there to join with.
        SharedProblem.SIGN_IN -> R.string.library_shared_problem_sign_in to R.string.library_join_address
        SharedProblem.DENIED -> R.string.library_shared_problem_denied to R.string.library_join_denied
        SharedProblem.GONE -> R.string.library_shared_problem_gone to R.string.library_shared_problem_gone_body
        SharedProblem.DAMAGED -> R.string.library_shared_problem_damaged to R.string.library_shared_problem_damaged_body
        SharedProblem.UNAVAILABLE -> R.string.library_shared_problem_unavailable to null
    }
    val offerWeb = problem == SharedProblem.SIGN_IN || problem == SharedProblem.DENIED || problem == SharedProblem.UNAVAILABLE
    // The way forward takes focus, so TalkBack reads the problem and lands on it.
    val primary = remember { FocusRequester() }
    LaunchedEffect(problem) { runCatching { primary.requestFocus() } }
    Text(
        stringResource(heading), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Medium, color = p.ink,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive }.testTag("library.sharedLoader.problem.${problem.name.lowercase()}"),
    )
    val body = words?.let { stringResource(it) } ?: opening.detail.orEmpty()
    if (body.isNotBlank()) Text(body, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
        TextButton(onClick = onClose, modifier = Modifier.heightIn(min = 48.dp).testTag("library.sharedLoader.close").let { if (!offerWeb) it.focusRequester(primary) else it }) {
            Text(stringResource(if (problem == SharedProblem.GONE) R.string.library_join_back else R.string.library_shared_close), color = p.inkSoft)
        }
        if (offerWeb) TextButton(
            onClick = { openWeb(context, opening.link.web); onClose() },
            modifier = Modifier.heightIn(min = 48.dp).testTag("library.sharedLoader.web").focusRequester(primary),
        ) { Text(stringResource(R.string.library_shared_web), color = p.accent) }
    }
}

internal fun openWeb(context: android.content.Context, url: String) {
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    } catch (_: ActivityNotFoundException) { /* no browser */ }
}
