package com.nekko.android.ui.chat

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PowerManager
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.animation.core.withInfiniteAnimationFrameNanos
import com.nekko.android.ui.theme.Nekko
import kotlinx.coroutines.delay
import kotlin.math.acos
import kotlin.math.cos

/** The accent's share at an end's edge, resting at half when it is not its turn, and what the tide adds at its highest. */
internal object GlowShares {
    const val LIGHT_GLOW = .07f
    const val DARK_GLOW = .08f
    const val LIGHT_TIDE = .068f
    const val DARK_TIDE = .078f
    const val REST = .5f
    /** The bottom breathes this long after a reply lands, then rests. */
    const val BOTTOM_AWAKE_MS = 12_000L

    /** The most accent anywhere: the glow with the tide at its highest. */
    fun strongest(dark: Boolean): Float {
        val g = if (dark) DARK_GLOW else LIGHT_GLOW
        val t = if (dark) DARK_TIDE else LIGHT_TIDE
        return 1 - (1 - g) * (1 - t)
    }
}

/**
 * How tall an end is. The glow is as tall as what sits on it: the foot reaches past the message box, however tall
 * it gets or however far the keyboard lifts it, and the top past the title bar.
 */
internal object GlowSize {
    /** The title bar's reach, and the least the foot has. */
    const val REACH_DP = 130f
    /** How far the glow runs past the box before it is gone. */
    const val PAST_DP = 40f

    /** At least its share of the screen, and always a third taller than what sits on it. */
    fun height(screen: Float, reach: Float, past: Float, top: Boolean): Float =
        minOf(screen, maxOf(screen * (if (top) .34f else .38f), (reach + past) * 1.35f))
}

/** Which end breathes: only the end whose turn it is, never with motion off or in Battery Saver. */
internal fun tideRuns(agentTurn: Boolean, bottomAwake: Boolean, motion: Boolean, powerSave: Boolean): Pair<Boolean, Boolean> {
    val allowed = motion && !powerSave
    return (allowed && agentTurn) to (allowed && !agentTurn && bottomAwake)
}

/**
 * The chat's ground (phone-unified-chat-design-v4.html, Glow, Tide): paper that glows at both ends, the top
 * while the agent works and the bottom when it is your turn. The end whose turn it is is brighter and
 * slowly breathes in and out. The foot runs up both sides of the message box and fades out over it; [boxTop] is the
 * box's top edge in the window, read while drawing. Plain gradients, no blur; everything that changes is read while drawing, so a frame
 * redraws this layer and recomposes nothing. The tide asks for at most 30 frames a second and none at rest.
 */
@Composable
fun ChatGlow(agentTurn: Boolean, modifier: Modifier = Modifier, boxTop: () -> Float? = { null }) {
    val p = Nekko.palette
    val dark = p.paper.luminance() < .5f
    val powerSave = rememberPowerSave()
    val motion = motionEnabled()
    // The first frame shows your turn; a chat that opens working then hands the glow to the top, as a chat starts.
    var settled by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { settled = true }
    val turn = settled && agentTurn
    var bottomAwake by remember { mutableStateOf(false) }
    LaunchedEffect(turn) {
        if (turn) bottomAwake = false else { bottomAwake = true; delay(GlowShares.BOTTOM_AWAKE_MS); bottomAwake = false }
    }
    // Brightening waits 80 ms for the other end to start dimming; the tide fades in after (design v3, handoff).
    val top by animateFloatAsState(if (turn) 1f else GlowShares.REST, if (turn) tween(300, 80) else tween(220), label = "glowTop")
    val bottom by animateFloatAsState(if (!turn) 1f else GlowShares.REST, if (!turn) tween(300, 80) else tween(220), label = "glowBottom")
    val topTide by animateFloatAsState(if (turn) 1f else 0f, if (turn) tween(300, 200) else tween(220), label = "tideTop")
    val bottomTide by animateFloatAsState(if (!turn) 1f else 0f, if (!turn) tween(300, 200) else tween(220), label = "tideBottom")
    val (topMoves, bottomMoves) = tideRuns(turn, bottomAwake, motion, powerSave)
    val topHigh = rememberTide(topMoves, motion)
    val bottomHigh = rememberTide(bottomMoves, motion)
    val glow = p.accent.copy(alpha = if (dark) GlowShares.DARK_GLOW else GlowShares.LIGHT_GLOW)
    val tide = p.accent.copy(alpha = if (dark) GlowShares.DARK_TIDE else GlowShares.LIGHT_TIDE)
    val dp = LocalDensity.current.density
    var bottomEdge by remember { mutableFloatStateOf(0f) }
    Box(
        modifier
            .fillMaxSize()
            .background(p.paper)
            .testTag("chat.glow")
            .onGloballyPositioned { bottomEdge = it.positionInWindow().y + it.size.height }
            .drawBehind {
                val reach = GlowSize.REACH_DP * dp
                val foot = maxOf(reach, boxTop()?.let { bottomEdge - it } ?: 0f).coerceAtMost(size.height)
                val topH = GlowSize.height(size.height, reach, GlowSize.PAST_DP * dp, top = true)
                val footH = GlowSize.height(size.height, foot, GlowSize.PAST_DP * dp, top = false)
                end(true, topH, reach, glow, top)
                end(false, footH, foot, glow, bottom)
                if (topTide > 0f) tide(true, topH, reach, tide, topTide, topHigh.value)
                if (bottomTide > 0f) tide(false, footH, foot, tide, bottomTide, bottomHigh.value)
            },
    )
}

/** Colour across the whole width, so it shows on both sides of the box: near full for [reach], then out by [h]. */
private fun DrawScope.end(top: Boolean, h: Float, reach: Float, color: Color, alpha: Float) {
    val edge = if (top) 0f else size.height
    val far = if (top) h else size.height - h
    val hold = (reach / h).coerceIn(.5f, .8f)
    drawRect(
        Brush.verticalGradient(0f to color, hold to color.copy(alpha = color.alpha * .8f), 1f to color.copy(alpha = 0f), startY = edge, endY = far),
        Offset(0f, minOf(edge, far)), Size(size.width, h), alpha = alpha,
    )
}

/** The breathing layer: the end's own shape, between 0.86 and 1.1 of its height and 0.55 and 1 of its strength. */
private fun DrawScope.tide(top: Boolean, h: Float, reach: Float, color: Color, alpha: Float, high: Float) {
    val tall = TideMotion.height(high)
    end(top, h * tall, reach * tall, color, alpha * TideMotion.strength(high))
}

/** The glow's breathing: 4.8 s out, 4.8 s in. */
internal object TideMotion {
    const val BREATH = 4.8f

    /** How high the tide is: 1 at the start, 0 after one breath out, 1 again after the breath in. */
    fun high(seconds: Float): Float = .5f + .5f * cos(seconds / BREATH * Math.PI.toFloat())
    fun strength(high: Float): Float = .55f + .45f * high
    fun height(high: Float): Float = .86f + .24f * high
}

/**
 * How high the tide is, moved at most 30 times a second while [running]. It starts from its highest and settles back
 * there when it stops, so a glow at rest is always the same. Tests' policy pauses it.
 */
@Composable
private fun rememberTide(running: Boolean, motion: Boolean): State<Float> {
    val high = remember { mutableFloatStateOf(1f) }
    LaunchedEffect(running) {
        if (!running) {
            if (motion && high.floatValue < 1f) animate(high.floatValue, 1f, animationSpec = tween(1_200)) { v, _ -> high.floatValue = v } else high.floatValue = 1f
            return@LaunchedEffect
        }
        // Go on from where it is, if it was still settling.
        var seconds = acos((high.floatValue * 2 - 1).coerceIn(-1f, 1f)) / Math.PI.toFloat() * TideMotion.BREATH
        var last = -1L
        while (true) {
            withInfiniteAnimationFrameNanos { now ->
                if (last >= 0) seconds += (now - last) / 1e9f
                last = now
                high.floatValue = TideMotion.high(seconds)
            }
            delay(33)
        }
    }
    return high
}

/** Battery Saver, followed while the chat is on screen. */
@Composable
private fun rememberPowerSave(): Boolean {
    val context = LocalContext.current
    val power = remember(context) { context.getSystemService(Context.POWER_SERVICE) as? PowerManager }
    var on by remember { mutableStateOf(power?.isPowerSaveMode == true) }
    DisposableEffect(power) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context?, i: Intent?) { on = power?.isPowerSaveMode == true }
        }
        androidx.core.content.ContextCompat.registerReceiver(context, receiver, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED), androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED)
        onDispose { context.unregisterReceiver(receiver) }
    }
    return on
}
