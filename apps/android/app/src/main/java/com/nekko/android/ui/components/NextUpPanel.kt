package com.nekko.android.ui.components

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.data.ComputersRepository
import com.nekko.android.ui.screens.NextUpScreen
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import kotlin.math.abs

private val LocalOpenNextUp = staticCompositionLocalOf<(() -> Unit)?> { null }
private const val GUTTER_DP = 64
private const val SWIPE_DP = 48

internal fun nextUpSwipeMatches(dx: Float, dy: Float, opening: Boolean, minimum: Float): Boolean {
    val travel = if (opening) -dx else dx
    return travel >= minimum && travel > 1.5f * abs(dy)
}

@Composable
internal fun NextUpPanelHost(repo: ComputersRepository, enabled: Boolean = true, content: @Composable () -> Unit) {
    NextUpOverlayHost(enabled = enabled, panel = { close -> NextUpScreen(repo, onClose = close) }, content = content)
}

/** A layer over live content, not a route. The underlying draft, scroll and view stay mounted. */
@Composable
internal fun NextUpOverlayHost(
    enabled: Boolean = true,
    reduceMotion: Boolean = rememberReduceMotion(),
    panel: @Composable (close: () -> Unit) -> Unit,
    content: @Composable () -> Unit,
) {
    var requested by remember { mutableStateOf(false) }
    val open = enabled && requested
    val focus = LocalFocusManager.current
    val show = remember(focus) { { focus.clearFocus(force = true); requested = true } }
    val close = remember(focus) { { focus.clearFocus(force = true); requested = false } }
    LaunchedEffect(enabled) { if (!enabled && requested) close() }
    val p = Nekko.palette
    val title = stringResource(R.string.next_up_title)
    val shape = RoundedCornerShape(24.dp)
    val travel = with(LocalDensity.current) { 8.dp.roundToPx() }
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().then(if (open) Modifier.semantics { hideFromAccessibility() }.clearAndSetSemantics { } else Modifier)) {
            CompositionLocalProvider(LocalOpenNextUp provides if (enabled) show else null) { content() }
        }
        AnimatedVisibility(open, enter = fadeIn(tween(200)), exit = fadeOut(tween(150))) {
            Box(Modifier.fillMaxSize().background(p.ink.copy(alpha = 0.12f)))
        }
        if (open) {
            Box(Modifier.fillMaxSize().nextUpSwipe(opening = false, onSwipe = close)
                .clickable(indication = null, interactionSource = null, onClick = close)
                .testTag("nextUp.scrim").clearAndSetSemantics { hideFromAccessibility() })
        }
        BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding(), contentAlignment = AbsoluteAlignment.CenterRight) {
            val panelWidth = (maxWidth - 48.dp).coerceIn(0.dp, 360.dp)
            AnimatedVisibility(
                visible = open,
                enter = fadeIn(tween(200, easing = LinearOutSlowInEasing)) +
                    if (reduceMotion) EnterTransition.None
                    else slideInHorizontally(tween(200, easing = LinearOutSlowInEasing)) { travel },
                exit = fadeOut(tween(150, easing = LinearOutSlowInEasing)) +
                    if (reduceMotion) ExitTransition.None
                    else slideOutHorizontally(tween(150, easing = LinearOutSlowInEasing)) { travel },
            ) {
                Box(Modifier.absolutePadding(right = 8.dp, top = 8.dp, bottom = 8.dp)
                    .width(panelWidth).fillMaxHeight().shadow(16.dp, shape)
                    .background(p.surface, shape)
                    // The pointer node also keeps taps on empty panel space out of the scrim.
                    .nextUpSwipe(opening = false, onSwipe = close)
                    .testTag("nextUp.panel")
                    .then(if (open) Modifier.semantics { paneTitle = title } else Modifier.clearAndSetSemantics { hideFromAccessibility() })) {
                    panel(close)
                }
            }
        }
    }
    BackHandler(enabled = open, onBack = close)
}

@Composable
internal fun NextUpButton() {
    val open = LocalOpenNextUp.current ?: return
    IconButton(onClick = open, modifier = Modifier.testTag("nextUp.open")) {
        Icon(painterResource(R.drawable.panel_cap_checks), stringResource(R.string.next_up_open), tint = Nekko.palette.inkSoft)
    }
}

/** Only install on chat content, never over a search field or message composer. */
@Composable
internal fun Modifier.nextUpPull(enabled: Boolean = true, listOwnsHorizontalDrag: Boolean = false): Modifier {
    val open = LocalOpenNextUp.current
    return if (enabled && open != null) nextUpSwipe(opening = true, beforeChildren = listOwnsHorizontalDrag, onSwipe = open) else this
}

private fun Modifier.nextUpSwipe(opening: Boolean, beforeChildren: Boolean = false, onSwipe: () -> Unit): Modifier =
    pointerInput(opening, beforeChildren, onSwipe) {
        // The right gutter stays inside the app; do not exclude Android's system Back edge.
        // On the list, reserve only leftward pulls here before the bidirectional row recognizer.
        // Rightward row gestures and vertical scroll go through untouched.
        val pass = if (beforeChildren) PointerEventPass.Initial else PointerEventPass.Main
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = pass)
            if (down.type != PointerType.Touch || (opening && down.position.x < size.width - GUTTER_DP.dp.toPx())) return@awaitEachGesture
            var claimed = false
            var lastDelta = Offset.Zero
            while (true) {
                val event = awaitPointerEvent(pass)
                if (event.changes.size != 1) break
                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                if (!change.pressed) {
                    if (claimed && nextUpSwipeMatches(lastDelta.x, lastDelta.y, opening, SWIPE_DP.dp.toPx())) onSwipe()
                    break
                }
                if (change.isConsumed) break
                lastDelta = change.position - down.position
                if (!claimed) {
                    if (change.uptimeMillis - down.uptimeMillis >= viewConfiguration.longPressTimeoutMillis) break
                    if (lastDelta.getDistance() < viewConfiguration.touchSlop) continue
                    if (!nextUpSwipeMatches(lastDelta.x, lastDelta.y, opening, 0f)) break
                    claimed = true
                }
                change.consume()
            }
        }
    }
