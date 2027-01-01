package com.nekko.android.ui.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.launch

// The Android window recomposer observes the system animator duration scale.
@Composable
internal fun motionEnabled() = rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor != 0f

// null: ordinary text; empty: live text with no appended glyphs this update.
private val LocalAppend = compositionLocalOf<String?> { null }

internal fun liveAppend(previous: String?, current: String, enabled: Boolean): String? = when {
    !enabled -> null
    previous != null && current.length > previous.length && current.startsWith(previous) -> current.substring(previous.length)
    else -> ""
}

@Composable
internal fun LiveReplyMotion(text: String, streaming: Boolean, content: @Composable () -> Unit) {
    var previous by remember { mutableStateOf<String?>(null) }
    val enabled = streaming && motionEnabled()
    val delta = remember(text, enabled) { liveAppend(previous, text, enabled) }
    SideEffect { previous = text }
    CompositionLocalProvider(LocalAppend provides delta, content = content)
}

/** Use rendered offsets (Markdown delimiters aren't glyphs). Never replay a replaced run. */
internal fun fadeStart(previous: String?, visible: String, source: String, delta: String?): Int? = when {
    delta.isNullOrEmpty() || visible.isEmpty() -> null
    previous == null -> if (source in delta) 0 else null
    visible.length > previous.length && visible.startsWith(previous) -> previous.length
    else -> null
}

private class Arrival(val start: Int, val end: Int) { val opacity = Animatable(.12f) }

@Composable
internal fun ReplyText(
    text: AnnotatedString, source: String, style: TextStyle, modifier: Modifier = Modifier,
    textAlign: TextAlign? = null, softWrap: Boolean = true,
) {
    val delta = LocalAppend.current
    if (delta == null) {
        Text(text, style = style, modifier = modifier, textAlign = textAlign, softWrap = softWrap)
        return
    }
    var previous by remember { mutableStateOf<String?>(null) }
    val arrivals = remember { mutableStateListOf<Arrival>() }
    val scope = rememberCoroutineScope()
    val visible = text.text
    val arrival = remember(visible, delta) { fadeStart(previous, visible, source, delta)?.let { Arrival(it, visible.length) } }
    DisposableEffect(visible, delta) {
        if (delta.isEmpty() || previous?.let { !visible.startsWith(it) } == true) arrivals.clear()
        previous = visible
        if (arrival != null) {
            arrivals.add(arrival)
            scope.launch {
                arrival.opacity.animateTo(1f, tween(160))
                arrivals.remove(arrival)
            }
        }
        onDispose {}
    }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    val mask = if (arrivals.isEmpty() && (arrival == null || arrival.opacity.value >= 1f)) Modifier else Modifier
        .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
        .drawWithContent {
            drawContent()
            val result = layout ?: return@drawWithContent
            if (result.layoutInput.text.text == visible) for (span in arrivals) {
                if (span.end <= visible.length) drawPath(result.getPathForRange(span.start, span.end), Color.Black,
                    alpha = 1f - span.opacity.value, blendMode = BlendMode.DstOut)
            }
        }
    Text(text, style = style, modifier = modifier.then(mask), textAlign = textAlign, softWrap = softWrap, onTextLayout = { layout = it })
}

/** Composite only over glyphs; the row's mark, detail and controls are outside this layer. */
@Composable
internal fun Modifier.activeLabel(active: Boolean): Modifier {
    if (!active || !motionEnabled()) return this
    val palette = com.nekko.android.ui.theme.Nekko.palette
    val progress = rememberInfiniteTransition(label = "Activity label").animateFloat(0f, 1f,
        infiniteRepeatable(tween(1600, easing = LinearEasing), RepeatMode.Restart), label = "Highlight")
    return wrapContentWidth(Alignment.Start).graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
        drawContent()
        val width = size.width.coerceAtLeast(1f)
        val x = width * (progress.value * 1.6f - .6f)
        drawRect(Brush.horizontalGradient(listOf(palette.inkSoft, palette.ink, palette.inkSoft), x, x + width * .6f), blendMode = BlendMode.SrcAtop)
    }
}
