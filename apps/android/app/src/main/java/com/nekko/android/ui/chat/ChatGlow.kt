package com.nekko.android.ui.chat

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.os.PowerManager
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.animation.core.withInfiniteAnimationFrameNanos
import com.nekko.android.ui.theme.Nekko
import kotlinx.coroutines.delay
import kotlin.math.roundToInt
import kotlin.random.Random

/** The tone's share at an end's edge, of which half shows when it is not its turn, and the curtain's where it is brightest. */
internal object GlowShares {
    const val LIGHT_GLOW = .07f
    const val DARK_GLOW = .08f
    /** The curtain takes the resting glow's place on that end's turn. No brighter than the glow it replaced. */
    const val LIGHT_CURTAIN = .133f
    const val DARK_CURTAIN = .135f
    const val REST = .5f
    /** The bottom moves this long after a reply lands, then slows to a stop. */
    const val BOTTOM_AWAKE_MS = 45_000L

    /** The most colour anywhere: the curtain where it is brightest. */
    fun strongest(dark: Boolean): Float = if (dark) DARK_CURTAIN else LIGHT_CURTAIN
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

/** Which end moves: only the end whose turn it is, never with motion off or in Battery Saver. */
internal fun curtainRuns(agentTurn: Boolean, bottomAwake: Boolean, motion: Boolean, powerSave: Boolean): Pair<Boolean, Boolean> {
    val allowed = motion && !powerSave
    return (allowed && agentTurn) to (allowed && !agentTurn && bottomAwake)
}

/**
 * The chat's ground (phone-chat-northern-lights-glow-design-v2.html, B2): paper that glows at both ends, the top
 * while the agent works and the bottom when it is your turn. The end whose turn it is moves like quiet northern
 * lights ([Curtain]); the other rests, still. The foot is the accent with a hint of Petrol, the top Petrol with a hint
 * of green, as on the iPhone. The foot runs up both sides of the message box and fades out over it; [boxTop] is the
 * box's top edge in the window, read while drawing. No blur; everything that changes is read while drawing, so a frame
 * redraws this layer and recomposes nothing. The curtain is a small picture made at most 30 times a second and
 * stretched, and it asks for no frames at rest.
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
    // Brightening waits 80 ms for the other end to start dimming; the resting glow gives way to the curtain (design v3, handoff).
    val top by animateFloatAsState(if (turn) 1f else 0f, if (turn) tween(300, 80) else tween(220), label = "glowTop")
    val bottom by animateFloatAsState(if (!turn) 1f else 0f, if (!turn) tween(300, 80) else tween(220), label = "glowBottom")
    val (topMoves, bottomMoves) = curtainRuns(turn, bottomAwake, motion, powerSave)
    val topCurtain = rememberCurtain(turn, topMoves, still = !motion)
    val bottomCurtain = rememberCurtain(!turn, bottomMoves, still = !motion)
    val share = if (dark) GlowShares.DARK_GLOW else GlowShares.LIGHT_GLOW
    val most = GlowShares.strongest(dark)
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
                end(true, topH, reach, p.info.copy(alpha = share), GlowShares.REST * (1 - top))
                end(false, footH, foot, p.accent.copy(alpha = share), GlowShares.REST * (1 - bottom))
                if (top > 0f) curtain(topCurtain, true, topH, p.info, p.success, most * top)
                if (bottom > 0f) curtain(bottomCurtain, false, footH, p.accent, p.info, most * bottom)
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

/** The curtain's small picture, stretched smoothly over its end. */
private fun DrawScope.curtain(curtain: CurtainState, top: Boolean, h: Float, lead: Color, second: Color, alpha: Float) {
    val y = if (top) 0f else size.height - h
    drawImage(
        curtain.picture(top, lead, second), dstOffset = IntOffset(0, y.roundToInt()),
        dstSize = IntSize(size.width.roundToInt(), h.roundToInt()), alpha = alpha, filterQuality = FilterQuality.Low,
    )
}

/** Where one end's curtain is, and its picture. Only [seconds] and [seed] ask for a redraw. */
internal class CurtainState(still: Boolean) {
    var seconds by mutableDoubleStateOf(0.0)
    var seed by mutableIntStateOf(1)
    init { if (still) hold() else renew() }

    fun renew() { seed = Random.nextInt(1, 10_000); seconds = 0.0 }
    fun hold() { seed = 1; seconds = 8.0 }

    private val pixels = IntArray(Curtain.COLUMNS * Curtain.ROWS)
    private var drawn: Any? = null
    // A picture the chip may still be reading is never written to, so two take turns.
    private val pictures = Array(2) { Bitmap.createBitmap(Curtain.COLUMNS, Curtain.ROWS, Bitmap.Config.ARGB_8888) }
    private var current = 0

    fun picture(top: Boolean, lead: Color, second: Color): ImageBitmap {
        val key = listOf(seconds, seed, lead, second)
        if (key != drawn) {
            Curtain.paint(pixels, seconds, seed, top, lead, second)
            current = 1 - current
            pictures[current].setPixels(pixels, 0, Curtain.COLUMNS, 0, 0, Curtain.COLUMNS, Curtain.ROWS)
            drawn = key
        }
        return pictures[current].asImageBitmap()
    }
}

/**
 * One end's curtain, a new one each time [on] turns true. It moves at most 30 times a second while [running], then
 * slows to a stop and stays where it is. With motion off ([still]) it is the same still curtain every time. Tests'
 * policy pauses it.
 */
@Composable
private fun rememberCurtain(on: Boolean, running: Boolean, still: Boolean): CurtainState {
    val curtain = remember { CurtainState(still) }
    var first by remember { mutableStateOf(true) }
    LaunchedEffect(on, still) {
        // The first one is already new: another here would show as a jump on the second frame.
        if (first) first = false else if (still) curtain.hold() else if (on) curtain.renew()
    }
    var moved by remember { mutableStateOf(false) }
    LaunchedEffect(running, still) {
        if (still) return@LaunchedEffect
        if (!running) {
            // Coast to a stop, unless nobody can see it.
            if (moved && on) {
                val from = curtain.seconds
                var start = -1L
                var x = 0.0
                while (x < Curtain.SLOWING) {
                    withInfiniteAnimationFrameNanos { now ->
                        if (start < 0) start = now
                        x = (now - start) / 1e9
                        curtain.seconds = from + Curtain.coasted(x)
                    }
                    delay(FRAME_MS)
                }
            }
            moved = false
            return@LaunchedEffect
        }
        moved = true
        var last = -1L
        while (true) {
            withInfiniteAnimationFrameNanos { now ->
                if (last >= 0) curtain.seconds += (now - last) / 1e9
                last = now
            }
            delay(FRAME_MS)
        }
    }
    return curtain
}

private const val FRAME_MS = 33L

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
