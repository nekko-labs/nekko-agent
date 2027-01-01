package com.nekko.android.ui.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Brush
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import kotlinx.coroutines.delay
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** The geometry of the phone's panel, as the iPhone's `ComposerMorphLayout` (all in dp). */
internal object PanelDims {
    /** The slim bar's height on Agents. */
    const val SLIM = 52f
    /** The open panel's corner radius; the slim bar is fully round. */
    const val RADIUS_OPEN = 20f
    const val RADIUS_SLIM = 26f
    /** The 48 dp touch target is Material's; the iPhone's rows are 44 pt. */
    const val ROW = 48f
}

internal fun clamp01(x: Float) = x.coerceIn(0f, 1f)

/**
 * The one panel whose edges, + and text all move with p. Children, in order: the + (48 x 48), the message (with any
 * photos above it) and the rest of the action row (the mode, mic and Send). At p = 0 the last sits under the panel's
 * edge, clipped.
 */
@Composable
private fun MorphLayout(p: () -> Float, modifier: Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier) { measurables, constraints ->
        val w = constraints.maxWidth
        val t = p().coerceIn(0f, 1.03f)
        fun lerp(a: Float, b: Float) = a + (b - a) * t
        // The field keeps 8 dp of its own on each side, so its text sits 16 dp in when open and clears the + when slim.
        val side = 8.dp.toPx()
        val row = PanelDims.ROW.dp.toPx()
        val gap = 4.dp.toPx()
        val slim = PanelDims.SLIM.dp.toPx()
        val plusLeft = 2.dp.toPx()
        val leftSlim = 48.dp.toPx()
        val row2X = 52.dp.toPx()
        val promptW = lerp(w - leftSlim - 2 * side, w - 2 * side).roundToInt().coerceAtLeast(0)
        val plus = measurables[0].measure(Constraints.fixed(row.roundToInt(), row.roundToInt()))
        val row2 = measurables[2].measure(Constraints.fixed((w - row2X - 4.dp.toPx()).roundToInt().coerceAtLeast(0), row.roundToInt()))
        val promptTop = 8.dp.toPx()
        // Give any height the IME leaves us to the prompt only after reserving the action row.
        val chromeHeight = promptTop + row + 2 * gap
        val promptMax = if (constraints.hasBoundedHeight) {
            (constraints.maxHeight - chromeHeight).roundToInt().coerceAtLeast(0)
        } else Constraints.Infinity
        val prompt = measurables[1].measure(Constraints(0, promptW, 0, promptMax))
        val natural = max(prompt.height.toFloat(), 24.dp.toPx())
        val slimH = min(natural, row)
        val row2Y = promptTop + natural + gap
        val openH = row2Y + row + gap
        val height = lerp(slim, openH).roundToInt().coerceIn(constraints.minHeight, constraints.maxHeight)
        layout(w, height) {
            plus.place(plusLeft.roundToInt(), lerp((slim - row) / 2, row2Y).roundToInt())
            prompt.place(lerp(leftSlim, side).roundToInt(), lerp((slim - slimH) / 2, promptTop).roundToInt())
            row2.place(row2X.roundToInt(), lerp(slim, row2Y).roundToInt())
        }
    }
}

/**
 * The panel as one object (the open composer): glass-free (solid) surface, shadow and radius that follow p, and the
 * slots that move with it. Nekko and his greeting come up from behind its top edge, which clips them.
 */
@Composable
internal fun MorphPanel(
    morph: ComposerMorph,
    modifier: Modifier,
    clean: Boolean,
    eyeShift: Float,
    greeting: @Composable () -> Unit,
    plus: @Composable () -> Unit,
    prompt: @Composable () -> Unit,
    actions: @Composable () -> Unit,
) {
    val pal = Nekko.palette
    val dark = pal.paper.luminance() < 0.5f
    val ink = if (dark) pal.paper else pal.ink
    val p = { morph.frame.p }
    val interactive by remember(morph) { derivedStateOf { morph.frame.p > .9f } }
    Box(modifier) {
        MorphLayout(
            p,
            Modifier
                .fillMaxWidth()
                .graphicsLayer {
                    val r = (PanelDims.RADIUS_SLIM + (PanelDims.RADIUS_OPEN - PanelDims.RADIUS_SLIM) * clamp01(p())).dp.toPx()
                    shape = androidx.compose.foundation.shape.RoundedCornerShape(r)
                    clip = true
                    shadowElevation = (if (clean) 14.dp else 6.dp).toPx()
                    ambientShadowColor = ink.copy(alpha = if (dark) 0.30f else 0.10f)
                    spotShadowColor = (if (clean) pal.accent else ink).copy(alpha = if (clean) (if (dark) 0.45f else 0.38f) else 0.5f)
                }
                .drawBehind {
                    val r = (PanelDims.RADIUS_SLIM + (PanelDims.RADIUS_OPEN - PanelDims.RADIUS_SLIM) * clamp01(p())).dp.toPx()
                    drawRoundRect(pal.surface, cornerRadius = CornerRadius(r, r), size = Size(size.width, size.height))
                },
        ) {
            Box { plus() }
            Box(Modifier.clipToBounds().verticalScroll(rememberScrollState())) { prompt() }
            Box(Modifier.graphicsLayer { alpha = clamp01((p() - .45f) * 2.5f) }.blockTouchesUnless { interactive }) { actions() }
        }
        // Nekko and his greeting, rising from behind the panel's top edge: the perch's own bounds are the clip.
        Box(Modifier.align(Alignment.TopStart).fromEdge((-96).dp).fillMaxWidth().height(96.dp).clipToBounds()) {
            NekkoPerch(morph, eyeShift, greeting)
        }
        // His paws hang in front of the edge: they grow down from it.
        Box(
            Modifier.align(Alignment.TopStart).fromEdge((-62.5).dp).offset(x = 9.dp).size(80.dp, 75.dp)
                .graphicsLayer {
                    val w = clamp01(morph.frame.w)
                    scaleY = w
                    transformOrigin = androidx.compose.ui.graphics.TransformOrigin(0.5f, 62.5f / 75f)
                    alpha = clamp01(morph.frame.w * 4f)
                },
        ) { NekkoPaws() }
    }
}

/**
 * Placed [y] from the panel's top edge without adding to its height: a one-line panel is shorter than Nekko's perch,
 * and the shelf sits right under the panel.
 */
private fun Modifier.fromEdge(y: Dp): Modifier = layout { measurable, constraints ->
    val placed = measurable.measure(constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity))
    layout(placed.width, 0) { placed.place(0, y.roundToPx()) }
}

/** The shelf under the panel comes up last, and is for looking at only until the panel is nearly open. */
@Composable
internal fun Modifier.morphShelf(morph: ComposerMorph): Modifier {
    val interactive by remember(morph) { derivedStateOf { morph.frame.p > .9f } }
    return graphicsLayer { alpha = clamp01((morph.frame.p - .6f) * 2.8f) }.blockTouchesUnless { interactive }
}

/** Until the panel is nearly open the settings under its edge are for looking at only: touches on them do nothing. */
private fun Modifier.blockTouchesUnless(open: () -> Boolean): Modifier = pointerInput(Unit) {
    awaitEachGesture {
        val event = awaitPointerEvent(PointerEventPass.Initial)
        if (!open()) event.changes.forEach { it.consume() }
    }
}

/** Nekko and the greeting beside him, in the perch above the panel. */
@Composable
private fun NekkoPerch(morph: ComposerMorph, eyeShift: Float, greeting: @Composable () -> Unit) {
    // A tap makes him laugh, as the iPhone's GreetingCat: ^ ^ eyes and twinkling sparkles, and a
    // bounce. With animations off he only smiles, and the sparkles are still.
    val still = rememberReduceMotion()
    var laughs by remember { mutableIntStateOf(0) }
    var laughing by remember { mutableStateOf(false) }
    var beat by remember { mutableIntStateOf(0) }
    LaunchedEffect(laughs) {
        if (laughs == 0) return@LaunchedEffect
        laughing = true
        repeat(12) {
            beat = if (still) 0 else it + 1
            delay(100)
        }
        beat = 0
        laughing = false
    }
    val hello = stringResource(R.string.mascot_say_hello)
    val state = stringResource(if (laughing) R.string.mascot_hello else R.string.chats_idle)
    val pal = Nekko.palette
    Box(Modifier.fillMaxWidth().height(96.dp)) {
        NekkoHead(
            eyeShift,
            // The chin (5 dp) stays behind the edge until a laugh lifts him.
            Modifier.align(Alignment.BottomStart).padding(start = 9.dp).offset(y = 5.dp).size(80.dp, 67.5.dp)
                .graphicsLayer { translationY = (1f - min(morph.frame.n, 1f)) * 64.dp.toPx() - if (beat % 2 == 1) 3.dp.toPx() else 0f }
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, role = Role.Button) { laughs++ }
                .semantics { contentDescription = hello; stateDescription = state }
                .testTag("newChat.mascot")
                // Outside the head's own clip: they reach past it. The two colours swap every 200 ms.
                .drawBehind { if (laughing) drawSparkles(if (beat / 2 % 2 == 1) pal.inkSoft else pal.accent) },
            happy = laughing,
        )
        Box(
            Modifier.align(Alignment.BottomStart).padding(start = 96.dp, end = 4.dp, bottom = 12.dp).fillMaxWidth()
                .graphicsLayer {
                    val g = morph.frame.g
                    translationY = (1f - g) * 52.dp.toPx()
                    alpha = clamp01(g)
                },
            contentAlignment = Alignment.CenterStart,
        ) { greeting() }
    }
}

/**
 * The desktop's five sparkles (`PEEK_SPARKLES`, GreetingNekko.tsx) on his 32-wide grid. The outer two sit closer than
 * the desktop's, clear of the perch's edge and the greeting.
 */
private fun androidx.compose.ui.graphics.drawscope.DrawScope.drawSparkles(color: androidx.compose.ui.graphics.Color) {
    val u = size.width / 32f
    for ((x, y) in listOf(-2 to 2, 31 to 9, 1 to 14, 29 to -1, 17 to -5)) {
        for ((dx, dy) in listOf(0 to -1, -1 to 0, 1 to 0, 0 to 1)) drawRect(color, Offset((x + dx) * u, (y + dy) * u), Size(u, u))
    }
}

private val FACE = listOf(
    4 to 5, 6 to 5, 6 to 7, 8 to 7, 8 to 9, 11 to 9, 11 to 10, 21 to 10, 21 to 9, 24 to 9, 24 to 7, 26 to 7, 26 to 5, 28 to 5,
    28 to 19, 27 to 19, 27 to 22, 25 to 22, 25 to 24, 22 to 24, 22 to 26, 10 to 26, 10 to 24, 7 to 24, 7 to 22, 5 to 22, 5 to 19, 4 to 19,
)

/** Nekko's head, over the panel's top edge (the design's 32 x 25 box, and 2 more for the chin). The edge clips it. */
@Composable
internal fun NekkoHead(eyeShift: Float, modifier: Modifier = Modifier, happy: Boolean = false, asleep: Boolean = false, speaking: Boolean = false) {
    val pal = Nekko.palette
    Canvas(modifier.clipToBounds()) {
        scale(size.width / 32f, size.height / 27f, pivot = Offset.Zero) {
            val face = Path().apply {
                FACE.forEachIndexed { i, (x, y) -> if (i == 0) moveTo(x.toFloat(), y.toFloat()) else lineTo(x.toFloat(), y.toFloat()) }
                close()
            }
            drawPath(face, pal.surface)
            drawPath(face, pal.ink, style = Stroke(width = 2f, join = StrokeJoin.Miter))
            for (x in listOf(11f, 20f)) {
                if (happy) {
                    // The desktop's ^: two legs and a wide top.
                    drawRect(pal.ink, Offset(x, 14f), Size(2f, 2f))
                    for (leg in listOf(x - 1, x + 2)) drawRect(pal.ink, Offset(leg, 15f), Size(1f, 2f))
                } else if (asleep) drawRect(pal.ink, Offset(x - 1, 18f), Size(4f, 1f))
                else drawRect(pal.ink, Offset(x + eyeShift, 16f), Size(2f, 3f))
            }
            if (speaking) drawRect(pal.ink, Offset(14f, 20f), Size(4f, 3f))
        }
    }
}

/** His paws, hanging in front of the panel's edge. */
@Composable
internal fun NekkoPaws(modifier: Modifier = Modifier) {
    val pal = Nekko.palette
    Canvas(modifier) {
        scale(size.width / 32f, size.height / 30f, pivot = Offset.Zero) {
            fun polygon(points: List<Pair<Int, Int>>) = Path().apply {
                points.forEachIndexed { i, (x, y) -> if (i == 0) moveTo(x.toFloat(), y.toFloat()) else lineTo(x.toFloat(), y.toFloat()) }
                close()
            }
            for (x in listOf(6f, 21f)) drawRect(pal.surface, Offset(x, 22f), Size(5f, 4f))
            drawPath(polygon(listOf(5 to 27, 12 to 27, 12 to 23, 11 to 23, 11 to 26, 6 to 26, 6 to 23, 5 to 23)), pal.ink)
            drawPath(polygon(listOf(20 to 27, 27 to 27, 27 to 23, 26 to 23, 26 to 26, 21 to 26, 21 to 23, 20 to 23)), pal.ink)
        }
    }
}

/**
 * The new-chat frost behind the open composer: the page's ground with the accent's wash, and a slow drift through four
 * prism tints (30 s each). Still with animations off.
 */
@Composable
internal fun NewChatBackdrop(modifier: Modifier = Modifier) {
    val pal = Nekko.palette
    val dark = pal.paper.luminance() < 0.5f
    val calm = com.nekko.android.ui.simple.rememberReduceMotion()
    var step by androidx.compose.runtime.remember { androidx.compose.runtime.mutableIntStateOf(0) }
    androidx.compose.runtime.LaunchedEffect(calm) {
        while (!calm) {
            kotlinx.coroutines.delay(30_000)
            step = (step + 1) % Nekko.prisms.size
        }
    }
    Box(modifier.background(pal.paper)) {
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(pal.accent.copy(alpha = if (dark) .16f else .14f), pal.accent.copy(alpha = if (dark) .05f else .04f)))))
        Nekko.prisms.forEachIndexed { i, (top, mid, bottom) ->
            val shown by androidx.compose.animation.core.animateFloatAsState(if (i == step) 1f else 0f, androidx.compose.animation.core.tween(30_000), label = "prism")
            Box(Modifier.fillMaxSize().graphicsLayer { alpha = shown }
                .background(Brush.verticalGradient(0f to top.copy(alpha = .12f), .45f to mid.copy(alpha = .10f), 1f to bottom.copy(alpha = .10f))))
        }
    }
}
