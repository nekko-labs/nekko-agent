package com.nekko.android.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.animation.core.withInfiniteAnimationFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.SkeletonTiming
import kotlinx.coroutines.delay

/*
 * Loading placeholders in the desktop's hairline language
 * (spec/desktop/full-pane-dot-wave-and-pixel-view-reveal.md#loading-skeletons):
 * 1dp outlines in the shape of what is loading that type in, light up in the
 * accent as they start, settle, hold, then clear and go again. The iPhone draws
 * the same in HairlineSkeleton.swift; the timing is shared in SkeletonTiming.
 */

/**
 * Seconds since the skeleton appeared, or null to stand still (Remove animations). Read only while drawing, so a frame
 * redraws without recomposing. An infinite animation's frames, like the indeterminate spinner's, so UI tests stay idle.
 */
@Composable
private fun rememberSkeletonClock(): State<Double?> {
    val still = rememberReduceMotion()
    val clock = remember { mutableStateOf<Double?>(if (still) null else 0.0) }
    if (!still) LaunchedEffect(Unit) {
        val start = withInfiniteAnimationFrameNanos { it }
        while (true) withInfiniteAnimationFrameNanos { clock.value = (it - start) / 1e9 }
    }
    return clock
}

/** Waits a beat before fading in, so a load that lands quickly never flashes one. */
@Composable
private fun Modifier.skeletonFadeIn(): Modifier {
    val shown = remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { delay(120); shown.value = true }
    val alpha by animateFloatAsState(if (shown.value) 1f else 0f, tween(200), label = "skeleton-fade")
    return alpha(alpha)
}

/** One outline; [index] is its place in reading order among its skeleton's pieces. */
@Composable
private fun SkeletonPiece(index: Int, clock: State<Double?>, modifier: Modifier, radius: Dp = 6.dp) {
    val p = Nekko.palette
    val base = p.ink.copy(alpha = 0.14f)
    Box(modifier.drawBehind {
        val f = clock.value?.let { SkeletonTiming.frame(it, index) } ?: SkeletonTiming.Frame.STILL
        if (f.reveal <= 0.0 || f.opacity <= 0.0) return@drawBehind
        val stroke = 1.dp.toPx()
        clipRect(right = size.width * f.reveal.toFloat()) {
            drawRoundRect(
                color = lerp(base, p.accent, f.light.toFloat()),
                topLeft = Offset(stroke / 2, stroke / 2),
                size = Size(size.width - stroke, size.height - stroke),
                cornerRadius = CornerRadius(radius.toPx()),
                style = Stroke(stroke),
                alpha = f.opacity.toFloat(),
            )
        }
    })
}

private val LINE_WIDTHS = floatArrayOf(0.88f, 0.76f, 0.52f, 0.82f, 0.64f, 0.71f)
private val TITLE_WIDTHS = floatArrayOf(0.62f, 0.48f, 0.74f, 0.55f, 0.68f, 0.41f, 0.58f, 0.70f)

/** A chat still loading its messages: a question on the right and a three-line reply, twice. [clockOverride] lets a test set the time, since tests pause infinite animations. */
@Composable
fun TranscriptSkeleton(modifier: Modifier = Modifier, clockOverride: State<Double?>? = null) {
    val clock = clockOverride ?: rememberSkeletonClock()
    val label = stringResource(R.string.chats_chat_loading)
    Column(modifier.skeletonFadeIn().clearAndSetSemantics { contentDescription = label }, verticalArrangement = Arrangement.spacedBy(20.dp)) {
        repeat(2) { i ->
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SkeletonPiece(i * 4, clock, Modifier.align(Alignment.End).fillMaxWidth(if (i == 0) 0.46f else 0.34f).height(32.dp), radius = 16.dp)
                repeat(3) { j -> SkeletonPiece(i * 4 + j + 1, clock, Modifier.fillMaxWidth(LINE_WIDTHS[i * 3 + j]).height(14.dp)) }
            }
        }
    }
}

/** Chat rows still loading: a glyph and a title each. */
@Composable
fun RowsSkeleton(modifier: Modifier = Modifier, rows: Int = 6, clockOverride: State<Double?>? = null) {
    val clock = clockOverride ?: rememberSkeletonClock()
    val label = stringResource(R.string.chats_loading)
    Column(modifier.skeletonFadeIn().clearAndSetSemantics { contentDescription = label }) {
        repeat(rows) { i ->
            Row(Modifier.fillMaxWidth().height(52.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                SkeletonPiece(i, clock, Modifier.size(18.dp), radius = 5.dp)
                SkeletonPiece(i + 1, clock, Modifier.fillMaxWidth(TITLE_WIDTHS[i % TITLE_WIDTHS.size]).height(14.dp))
            }
        }
    }
}
