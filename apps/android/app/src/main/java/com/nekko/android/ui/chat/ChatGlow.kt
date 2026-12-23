package com.nekko.android.ui.chat

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PowerManager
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
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.animation.core.withInfiniteAnimationFrameNanos
import com.nekko.android.ui.theme.Nekko
import kotlinx.coroutines.delay
import kotlin.math.cos

/** The accent's share at an end's edge, resting at half when it is not its turn, and one smoke puff's share. */
internal object GlowShares {
    const val LIGHT_GLOW = .07f
    const val DARK_GLOW = .08f
    const val LIGHT_PUFF = .035f
    const val DARK_PUFF = .04f
    const val REST = .5f
    /** The bottom's smoke runs this long after a reply lands, then rests. */
    const val BOTTOM_AWAKE_MS = 12_000L

    /** The most accent anywhere: the glow and two puffs over it (the three sit apart, so no more than two overlap). */
    fun strongest(dark: Boolean): Float {
        val g = if (dark) DARK_GLOW else LIGHT_GLOW
        val p = if (dark) DARK_PUFF else LIGHT_PUFF
        return 1 - (1 - g) * (1 - p) * (1 - p)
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

/** Which end's smoke moves: only the end whose turn it is, never with motion off or in Battery Saver. */
internal fun smokeRuns(agentTurn: Boolean, bottomAwake: Boolean, motion: Boolean, powerSave: Boolean): Pair<Boolean, Boolean> {
    val allowed = motion && !powerSave
    return (allowed && agentTurn) to (allowed && !agentTurn && bottomAwake)
}

/**
 * The chat's ground (phone-unified-chat-design-v3.html, Glow, Smoke): paper that glows at both ends, the top
 * while the agent works and the bottom when it is your turn. The end whose turn it is is brighter and has slow
 * smoke drifting in it. The foot runs up both sides of the message box and fades out over it; [boxTop] is the
 * box's top edge in the window, read while drawing. Plain gradients, no blur; everything that changes is read while drawing, so a frame
 * redraws this layer and recomposes nothing. The smoke asks for at most 30 frames a second and none at rest.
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
    // Brightening waits 80 ms for the other end to start dimming; the smoke fades in after (design v3, handoff).
    val top by animateFloatAsState(if (turn) 1f else GlowShares.REST, if (turn) tween(300, 80) else tween(220), label = "glowTop")
    val bottom by animateFloatAsState(if (!turn) 1f else GlowShares.REST, if (!turn) tween(300, 80) else tween(220), label = "glowBottom")
    val topSmoke by animateFloatAsState(if (turn) 1f else 0f, if (turn) tween(300, 200) else tween(220), label = "smokeTop")
    val bottomSmoke by animateFloatAsState(if (!turn) 1f else 0f, if (!turn) tween(300, 200) else tween(220), label = "smokeBottom")
    val (topMoves, bottomMoves) = smokeRuns(turn, bottomAwake, motion, powerSave)
    val topClock = smokeClock(topMoves)
    val bottomClock = smokeClock(bottomMoves)
    val glow = p.accent.copy(alpha = if (dark) GlowShares.DARK_GLOW else GlowShares.LIGHT_GLOW)
    val puff = p.accent.copy(alpha = if (dark) GlowShares.DARK_PUFF else GlowShares.LIGHT_PUFF)
    val dp = LocalDensity.current.density
    val drift = 26f * dp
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
                if (topSmoke > 0f) smoke(true, topH, puff, topSmoke, topClock.value, drift)
                if (bottomSmoke > 0f) smoke(false, footH, puff, bottomSmoke, bottomClock.value, drift)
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

private val PUFFS = listOf(Triple(.2f, 11f, 0f), Triple(.55f, 14f, 2.1f), Triple(.85f, 17f, 4.4f))

/** Three puffs on 11, 14 and 17 s cycles: up to 26 dp of drift, scale 0.94 to 1.12, opacity 0.55 to 1. */
private fun DrawScope.smoke(top: Boolean, h: Float, color: Color, alpha: Float, seconds: Float, drift: Float) {
    PUFFS.forEach { (x, period, phase) ->
        val k = .5f - .5f * cos(((seconds / period) + phase) * Math.PI.toFloat())
        val r = (size.width * .3f) * (.94f + .18f * k)
        val c = Offset(size.width * x + (k - .5f) * drift, (if (top) h * .3f + k * drift else size.height - h * .3f - k * drift))
        scale(scaleX = 1f, scaleY = h * .45f / r, pivot = c) {
            drawCircle(Brush.radialGradient(listOf(color, Color.Transparent), c, r), r, c, alpha = alpha * (.55f + .45f * k))
        }
    }
}

/** Seconds of drift, advanced at most 30 times a second while [running]; still otherwise. Tests' policy pauses it. */
@Composable
private fun smokeClock(running: Boolean): State<Float> {
    val t = remember { mutableFloatStateOf(0f) }
    LaunchedEffect(running) {
        if (!running) return@LaunchedEffect
        var last = -1L
        while (true) {
            withInfiniteAnimationFrameNanos { now ->
                if (last >= 0) t.floatValue += (now - last) / 1e9f
                last = now
            }
            delay(33)
        }
    }
    return t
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
