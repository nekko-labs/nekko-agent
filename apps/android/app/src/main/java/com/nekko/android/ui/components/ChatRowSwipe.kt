package com.nekko.android.ui.components

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import kotlin.math.roundToInt
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private const val MENU_AT = 48f
private const val PIN_AT = 136f

/** What letting go does, from the drag in dp: 0 nothing, 1 opens the panel, 2 pins. A flick counts as the first stage, never the second. */
internal fun chatSwipeStage(drag: Float, velocity: Float = 0f): Int = when {
    drag >= PIN_AT -> 2
    drag >= MENU_AT || (drag > 12f && velocity > 500f) -> 1
    else -> 0
}

/**
 * Swiping a chat right, in two stages, as on the iPhone (#4684): the first opens the side panel, and
 * swiping on pins the chat instead. The row follows the finger and shows what letting go does; each
 * stage has its own haptic, the second one firmer. Swiping back undoes a stage.
 */
@Composable
fun ChatRowSwipe(pinned: Boolean, onMenu: () -> Unit, onPin: () -> Unit, content: @Composable () -> Unit) {
    val p = Nekko.palette
    val density = LocalDensity.current.density
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    /** How far the finger has gone, in dp. */
    var drag by remember { mutableFloatStateOf(0f) }
    var settling by remember { mutableStateOf<Job?>(null) }
    // Past the last stage the row resists.
    val shift = { if (drag <= PIN_AT) drag else PIN_AT + (drag - PIN_AT) * 0.2f }
    val stage by remember { derivedStateOf { chatSwipeStage(drag) } }
    val showing by remember { derivedStateOf { drag > 0f } }
    val pinLabel = stringResource(if (pinned) R.string.chats_unpin else R.string.chats_pin)

    Box(
        Modifier
            .draggable(
                orientation = Orientation.Horizontal,
                state = rememberDraggableState { delta ->
                    val before = chatSwipeStage(drag)
                    drag = (drag + delta / density).coerceAtLeast(0f)
                    val now = chatSwipeStage(drag)
                    if (now != before && now > 0) haptics.performHapticFeedback(if (now == 2) HapticFeedbackType.LongPress else HapticFeedbackType.SegmentTick)
                },
                onDragStarted = { settling?.cancel() },
                onDragStopped = { velocity ->
                    val end = chatSwipeStage(drag, velocity / density)
                    settling = scope.launch { animate(drag, 0f, animationSpec = spring(dampingRatio = 1f, stiffness = 440f)) { v, _ -> drag = v.coerceAtLeast(0f) } }
                    when (end) { 2 -> onPin(); 1 -> onMenu() }
                },
            )
            .semantics { customActions = listOf(CustomAccessibilityAction(pinLabel) { onPin(); true }) },
    ) {
        if (showing) {
            val tint = when (stage) { 2 -> p.warning; 1 -> p.ink; else -> p.inkFaint }
            Box(Modifier.matchParentSize()) {
                Column(
                    Modifier
                        .align(Alignment.CenterStart)
                        // Centred in the gap the row leaves.
                        .layout { measurable, constraints ->
                            val hint = measurable.measure(constraints.copy(minWidth = 0))
                            layout(hint.width, hint.height) { hint.place(((shift() + 16f) * density / 2 - hint.width / 2f).roundToInt(), 0) }
                        }
                        .graphicsLayer { alpha = (drag / MENU_AT).coerceIn(0f, 1f) }
                        .clearAndSetSemantics { },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(if (stage == 2) Icons.Filled.PushPin else Icons.Filled.Menu, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
                    Text(if (stage == 2) pinLabel else stringResource(R.string.panel_menu), color = tint, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                }
            }
        }
        Box(Modifier.graphicsLayer { translationX = shift() * density }) { content() }
    }
}
