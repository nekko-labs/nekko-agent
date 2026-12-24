package com.nekko.android.ui.chat

import android.os.Build
import android.view.HapticFeedbackConstants
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Velocity
import com.nekko.android.ui.components.NEKKO_FACE
import com.nekko.android.ui.components.NEKKO_LINE
import com.nekko.android.ui.components.drawPixelCat
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.sin

// Pull a chat up past its newest message: the page lifts off the message box, Nekko pops up under it,
// waits with the spinner, gets a fright when the reload lands, then pulls the page down over himself
// (nekko-brain: pull-up-refresh-nekko-design-v2.html).

/** One frame of it, in dp. Pure, so the timing is unit-tested; the iPhone's `PagePose` is the same. */
data class PagePose(
    /** The page's edge above the ledge he stands on; 0 is shut. */
    val hem: Float = 0f,
    /** How far he is up: 0 hidden, 1 standing with his paws on the ledge. */
    val rise: Float = 0f,
    val face: Face = Face.LOOK,
    /** His pupils, in art pixels. */
    val look: Offset = Offset.Zero,
    /** Startled: art pixels off the ledge. */
    val hop: Float = 0f,
    /** The spinner's presence, its turn (in revolutions) and how far its spokes have swung into the "!". */
    val spin: Float = 0f,
    val turn: Float = 0f,
    val fold: Float = 0f,
    val bang: Float = 0f,
    /** The paws: 1 is on the page's edge, then [tuck] takes them down behind the ledge. */
    val reach: Float = 0f,
    val tuck: Float = 0f,
    /** How far the page's edge dips where he holds it. */
    val dip: Float = 0f,
    /** Reduced motion fades him instead of moving him. */
    val fade: Float = 1f,
) {
    enum class Face { LOOK, BLINK, ALERT }

    /** The page follows its edge down until it is back in place; the edge alone goes on to the ledge. */
    fun lift(gap: Float): Float = max(0f, hem - gap)

    companion object {
        // Dp of lift.
        const val EARS = 44f
        const val ARM = 100f
        const val HOLD = 76f
        /** Pulled back this far under [ARM] he ducks again, so a wobbling finger never flickers him. */
        const val SLACK = 14f
        /** The edge's height for his last look: just his eyes under it. */
        const val PEEK = 24f
        /** Over this much lift the edge comes away from the ledge and the page reads as a sheet. */
        const val PART = 18f
        // Seconds.
        const val POP = 0.18f
        const val SETTLE = 0.2f
        const val MIN_LOAD = 0.5f
        const val FOLD = 0.14f
        const val STARTLE = 0.06f
        const val REACH_AT = 0.36f
        const val TUG_AT = 0.54f
        const val LOOK_AT = 0.70f
        const val SHUT_AT = 0.88f
        const val LAND_AT = 1.02f
        const val END = 1.12f
        const val FAIL_END = 0.26f

        /** The edge's height for a page lifted [lift], over a ledge [gap] below the page's own end. */
        fun hem(lift: Float, gap: Float) = lift + gap * unit(lift / PART)

        /** Under the finger. [up] is how far he has popped, 0..1. */
        fun pulling(lift: Float, up: Float, gap: Float, still: Boolean): PagePose {
            val k = out(up)
            val tips = if (still) 0f else 0.34f * unit((lift - EARS) / (ARM - EARS))
            return PagePose(
                hem = hem(lift, gap), rise = if (still) (if (up > 0f) 1f else 0f) else tips + (1 - tips) * k,
                look = Offset(0f, -1f), spin = k, turn = unit(lift / ARM) * 0.75f, fade = if (still) k else 1f,
            )
        }

        /** [t] seconds after the finger let go at [from], [up] as he was then. */
        fun loading(t: Float, from: Float, up: Float, gap: Float, still: Boolean): PagePose {
            val k = max(out(up), out(t / POP))
            val whole = 0.75f + t
            val turn = if (still) floor(whole * 8) / 8 else whole // the spokes step round, nothing glides
            val lead = (turn + 0.875f) * 2 * PI.toFloat()
            val blink = t % 1.1f
            return PagePose(
                hem = hem(from + (HOLD - from) * out(t / SETTLE), gap), rise = if (still) 1f else k,
                face = if (blink > 0.9f && blink < 1.01f) Face.BLINK else Face.LOOK,
                look = if (still) Offset(1f, 0f) else Offset(1 + round(cos(lead)), round(sin(lead))),
                spin = k, turn = turn, fade = if (still) k else 1f,
            )
        }

        /** [t] seconds after the chat was read again. */
        fun finished(t: Float, turn: Float, gap: Float, still: Boolean): PagePose {
            val open = HOLD + gap
            val p = PagePose(
                hem = open, rise = 1f, face = if (t < STARTLE) Face.LOOK else Face.ALERT, look = Offset(2f, -1f),
                spin = 1f, turn = turn, fold = unit(t / FOLD), bang = unit((t - 0.08f) / 0.08f),
            )
            if (still) {
                val k = out((t - REACH_AT) / SETTLE)
                return p.copy(fold = 1f, hem = open * (1 - k), fade = 1 - k)
            }
            val reach = out((t - REACH_AT) / (TUG_AT - REACH_AT))
            // The last tug gathers speed and stops dead on the ledge: that is the frame the landing is felt.
            val shut = unit((t - SHUT_AT) / (LAND_AT - SHUT_AT))
            return p.copy(
                hop = if (t >= STARTLE && t < STARTLE + 0.13f) 2f else 0f,
                reach = reach,
                hem = if (t < LOOK_AT) open + (PEEK - open) * both((t - TUG_AT) / (LOOK_AT - TUG_AT)) else PEEK * (1 - shut * shut),
                dip = if (t < TUG_AT) 2 * reach else if (t < LOOK_AT) 6f else 4 * (1 - shut),
                face = if (t > LOOK_AT + 0.05f && t < LOOK_AT + 0.12f) Face.BLINK else p.face,
                // His paws are behind the ledge on that same frame, not poking over it.
                tuck = unit((t - LAND_AT) / 0.04f + 1),
            )
        }

        /** The chat could not be read, or a finger took over: he ducks, and the page shuts by itself. */
        fun gaveUp(t: Float, from: PagePose, still: Boolean): PagePose {
            val k = out(t / FAIL_END)
            return from.copy(
                hem = from.hem * (1 - k), spin = from.spin * unit(1 - t / 0.12f), face = Face.BLINK,
                fade = if (still) from.fade * (1 - k) else from.fade, rise = if (still) from.rise else from.rise * (1 - k),
                tuck = max(from.tuck, k), bang = 0f, dip = 0f,
            )
        }

        fun unit(x: Float) = x.coerceIn(0f, 1f)
        private fun out(x: Float) = 1 - (1 - unit(x)).pow(3)
        private fun both(x: Float) = unit(x).let { if (it < 0.5f) 4 * it * it * it else 1 - (2 - 2 * it).pow(3) / 2 }
    }
}

/**
 * Pull **up** past the newest message to refresh an open chat, the iPhone's (#1779, #2117). Only a
 * finger's drag beyond the end counts (never a fling's leftover, never scrolling history), so
 * pulling down through older messages is left alone. One frame clock ([tick]) moves the page, draws
 * Nekko and asks for the taps, so what is felt is the frame that shows it.
 *
 * Let go with him up and [onRefresh] runs once; it must call [done] when the read ends, however it ends.
 */
class PullUpRefreshState(private val density: Float, private val atEnd: () -> Boolean) {
    enum class Feel { POPPED, LANDED }
    private enum class Phase { IDLE, PULLING, LOADING, FINISHING, LEAVING }

    var onRefresh: () -> Unit = {}
    var feel: (Feel) -> Unit = {}
    var still = false
    /** From the page's end down to the ledge, in dp. */
    var gap = 0f

    /** The frame to draw; null while nothing shows. */
    var pose by mutableStateOf<PagePose?>(null)
        private set
    /** How far the page is up, in dp. */
    var lift by mutableFloatStateOf(0f)
        private set
    /** Frames are wanted. */
    var running by mutableStateOf(false)
        private set
    /** He is under the page, so not beside the title: there is only ever one. */
    var away by mutableStateOf(false)
        private set
    /** The chat is being read again, shown or not. */
    var refreshing by mutableStateOf(false)
        private set
    /** Counts the times he came back pleased, for the title's smile. */
    var smiles by mutableStateOf(0)
        private set

    /** How far past the end the finger has pulled, in dp (damped). */
    var pulled = 0f
        private set
    private var phase = Phase.IDLE
    private var held = false
    private var showing = false
    private var landed = false
    private var up = 0f
    private var result: Boolean? = null
    private var from = 0f
    private var upThen = 0f
    private var turn = 0f
    private var leaving = PagePose()
    private var started = -1.0
    private var last = -1.0

    val connection = object : NestedScrollConnection {
        override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
            if (source != NestedScrollSource.UserInput) return Offset.Zero
            touched()
            // Dragging back down while pulled: take the pull back first, the list stays put.
            if (phase == Phase.PULLING && pulled > 0f && available.y > 0f) {
                val back = min(available.y, pulled * density / DAMPING)
                pulled = max(0f, pulled - back * DAMPING / density)
                return Offset(0f, back)
            }
            return Offset.Zero
        }

        override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
            // What the list could not scroll, at its end, from a finger: that is the pull.
            if (source != NestedScrollSource.UserInput || available.y >= 0f || refreshing || !atEnd()) return Offset.Zero
            if (phase == Phase.IDLE) {
                phase = Phase.PULLING
                pulled = 0f
                up = 0f
                showing = false
                last = -1.0
                running = true
            }
            if (phase != Phase.PULLING) return Offset.Zero
            held = true
            pulled = min(MOST, pulled - available.y * DAMPING / density)
            return Offset(0f, available.y)
        }

        override suspend fun onPreFling(available: Velocity): Velocity {
            release()
            return Velocity.Zero
        }
    }

    /** A finger always wins: whatever he was doing ends and the page is the reader's. */
    private fun touched() {
        val now = pose ?: return
        if (phase == Phase.LOADING || phase == Phase.FINISHING) leave(now)
    }

    /** The finger came up. */
    fun release() {
        // On a stutter the finger can pull all the way and let go before a frame has shown him: it still counts.
        if (phase == Phase.PULLING && held && pulled >= PagePose.ARM) showing = true
        held = false
        if (phase == Phase.PULLING && showing) begin(pulled, up)
    }

    /** The mascot's Refresh action: the same act when the chat's end is showing, else only the read. */
    fun refresh() {
        if (refreshing) return
        if (phase == Phase.IDLE && atEnd()) begin(0f, 0f) else read()
    }

    private fun begin(from: Float, up: Float) {
        this.from = from
        upThen = up
        phase = Phase.LOADING
        started = -1.0
        landed = false
        pulled = 0f
        running = true
        read()
    }

    private fun read() {
        refreshing = true
        result = null
        onRefresh()
    }

    /** The read ended; [ok] says whether the chat is now what the computer has. */
    fun done(ok: Boolean) {
        refreshing = false
        result = ok
        if (phase == Phase.IDLE && ok) smiles++
    }

    private fun leave(now: PagePose) {
        leaving = now
        phase = Phase.LEAVING
        started = -1.0
    }

    private fun rest() {
        phase = Phase.IDLE
        pulled = 0f
        pose = null
        lift = 0f
        away = false
        running = false
    }

    /** One frame, [now] in seconds. Everything it changes, seen and felt, belongs to that frame. */
    fun tick(now: Double) {
        val step = if (last < 0) 0f else min(0.05f, (now - last).toFloat())
        last = now
        if (started < 0) started = now
        val t = (now - started).toFloat()
        val next: PagePose
        when (phase) {
            Phase.IDLE -> { running = false; return }
            Phase.PULLING -> {
                // Let go too soon: the page goes back by itself.
                if (!held) pulled = max(0f, pulled - max(pulled, 20f) * step / 0.07f)
                if (pulled <= 0f && !held) return rest()
                if (!showing && held && pulled >= PagePose.ARM) {
                    showing = true
                    feel(Feel.POPPED)
                } else if (showing && (pulled < PagePose.ARM - PagePose.SLACK || !held)) showing = false
                up = PagePose.unit(up + (if (showing) step else -step) / PagePose.POP)
                next = PagePose.pulling(pulled, up, gap, still)
            }
            Phase.LOADING -> {
                next = PagePose.loading(t, from, upThen, gap, still)
                val ok = result
                if (ok != null && t >= PagePose.MIN_LOAD) {
                    if (ok) {
                        turn = next.turn
                        phase = Phase.FINISHING
                        started = now
                    } else leave(next)
                }
            }
            Phase.FINISHING -> {
                next = PagePose.finished(t, turn, gap, still)
                if (next.hem <= 0f && !landed) {
                    landed = true
                    feel(Feel.LANDED)
                }
                if (t >= if (still) PagePose.REACH_AT + PagePose.SETTLE else PagePose.END) {
                    rest()
                    smiles++
                    return
                }
            }
            Phase.LEAVING -> {
                next = PagePose.gaveUp(t, leaving, still)
                if (t >= PagePose.FAIL_END) return rest()
            }
        }
        pose = next
        lift = if (phase == Phase.PULLING) pulled else next.lift(gap)
        away = next.rise > 0.5f
    }

    companion object {
        /** The pull follows the finger at half speed, so it reads as resistance. */
        const val DAMPING = 0.5f
        private const val MOST = 150f
    }
}

/** Where the page ends and what he stands on, in root pixels. */
class PagePlaces {
    var page by mutableStateOf(Rect.Zero)
    /** The top of the message box, and of the plan on it; null when a card, or a fold's hinge, keeps him at the page's own end. */
    var box by mutableStateOf<Float?>(null)
    var plan by mutableStateOf<Float?>(null)
    val ledge: Float get() = max(page.bottom, plan ?: box ?: page.bottom)
}

/** The page he lifts: what is in it moves up, and never over the title. */
fun Modifier.nekkoPage(state: PullUpRefreshState): Modifier =
    clipToBounds().graphicsLayer { translationY = -state.lift * density }

/** Quiet lines between the page and the message box make way while he is up. */
fun Modifier.givesWayToNekko(state: PullUpRefreshState, gives: Boolean): Modifier =
    if (gives) graphicsLayer { alpha = 1f - PagePose.unit((state.pose?.hem ?: 0f) / PagePose.PEEK) } else this

/** Draws him between the page and the ledge, over the whole chat, and runs the clock while he is wanted. */
@Composable
fun NekkoUnderPage(state: PullUpRefreshState, places: PagePlaces, modifier: Modifier = Modifier) {
    val view = LocalView.current
    val p = Nekko.palette
    state.still = rememberReduceMotion()
    state.feel = { feel ->
        view.performHapticFeedback(
            when {
                feel == PullUpRefreshState.Feel.LANDED -> HapticFeedbackConstants.CONTEXT_CLICK
                Build.VERSION.SDK_INT >= 34 -> HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE
                else -> HapticFeedbackConstants.VIRTUAL_KEY
            },
        )
    }
    LaunchedEffect(state, state.running) { while (state.running) withFrameNanos { state.tick(it / 1e9) } }
    val density = view.resources.displayMetrics.density
    val ledge = places.ledge
    state.gap = (ledge - places.page.bottom) / density
    if (!state.running) return
    var origin by remember { mutableStateOf(Offset.Zero) }
    Canvas(modifier.fillMaxSize().onGloballyPositioned { origin = it.positionInRoot() }.testTag("chat.pullUpRefresh")) {
        state.pose?.let { drawNekkoUnderPage(it, places.page.translate(-origin), round(ledge - origin.y), p.warning, p.inkSoft, dark = p.paper.luminance() < 0.5f) }
    }
}

private fun DrawScope.drawNekkoUnderPage(p: PagePose, page: Rect, ledge: Float, warning: Color, spokes: Color, dark: Boolean) {
    if (p.hem <= 0.2f && p.reach <= 0f) return
    val dp = density
    val y = ledge - p.hem * dp
    val center = round(page.center.x)

    // Art pixels are 2 dp; his head is 32 wide and pixel row 25 is the ledge.
    fun art(sink: Float = 0f, draw: DrawScope.() -> Unit) = withTransform({
        translate(center - 32 * dp, ledge - 50 * dp + sink * 2 * dp)
        scale(2 * dp, 2 * dp, Offset.Zero)
    }, draw)

    // The page's lower edge: rounded corners, and a dip at each paw.
    val r = min(24f, p.hem * 0.6f) * dp
    val dip = min(p.dip, p.hem) * dp
    val edge = Path().apply {
        moveTo(page.right, y - r)
        quadraticTo(page.right, y, page.right - r, y)
        for (x in listOf(center + 42 * dp, center - 42 * dp)) {
            lineTo(x + 26 * dp, y)
            cubicTo(x + 13 * dp, y, x + 12 * dp, y + dip, x, y + dip)
            cubicTo(x - 12 * dp, y + dip, x - 13 * dp, y, x - 26 * dp, y)
        }
        lineTo(page.left + r, y)
        quadraticTo(page.left, y, page.left, y - r)
    }
    val sheet = Path().apply {
        addPath(edge)
        lineTo(page.left, page.top)
        lineTo(page.right, page.top)
        close()
    }

    // Under it, down to the ledge: shade from the page, then him.
    if (p.hem > 0.2f) clipRect(page.left, y - 24 * dp, page.right, ledge) {
        clipPath(sheet, ClipOp.Difference) {
            val top = y - 24 * dp
            fun shade(alpha: Float, to: Float) = drawRect(
                Brush.verticalGradient(listOf(Color.Black.copy(alpha = alpha), Color.Transparent), top, to),
                Offset(page.left, top), Size(page.width, ledge - top),
            )
            shade(if (dark) 0.62f else 0.2f, ledge)
            // The page's own shadow, close under its edge.
            shade((if (dark) 0.5f else 0.16f) * PagePose.unit(p.hem / 40), min(ledge, y + 18 * dp))
            if (p.rise > 0.01f) {
                val sink = round((1 - p.rise) * 22) - p.hop // whole pixels: he steps, the page glides
                art(sink) {
                    drawPixelCat(1f, shocked = p.face == PagePose.Face.ALERT, blink = p.face == PagePose.Face.BLINK, look = p.look, alpha = p.fade)
                    if (p.bang > 0f) {
                        val k = max(0.4f, p.bang)
                        drawRect(warning, Offset(29f, 2 - 9 * k), Size(3f, 5 * k), alpha = p.fade)
                        drawRect(warning, Offset(29f, 2 - 3 * k), Size(3f, 3 * k), alpha = p.fade)
                    }
                }
                if (p.spin > 0f && p.fold < 1f) drawSpokes(p, center, ledge, spokes)
            }
        }
    }
    drawPath(edge, Color.White.copy(alpha = (if (dark) 0.18f else 0.9f) * PagePose.unit(p.hem / 24)), style = Stroke(dp))

    if (p.reach > 0f) {
        // Out to the sides, up, and over the page's edge; then down with it.
        val grip = 25 - (p.hem - min(p.dip, p.hem)) / 2 - 3
        val x = 5 - 13.5f * min(1f, p.reach * 1.6f)
        val top = 20 + (grip - 20) * p.reach + p.tuck * 12
        if (p.tuck < 1f) clipRect(page.left, page.top, page.right, ledge) {
            art { for (at in listOf(x, 25 - x)) drawArm(at, top) }
        }
    } else if (p.rise > 0.7f) {
        art(max(0f, round((1 - p.rise) * 6) - 1)) { for (x in listOf(5f, 20f)) drawPaw(x, p.fade) }
    }
}

/** The app's eight spokes beside his ear. As [PagePose.fold] runs they swing upright into the "!". */
private fun DrawScope.drawSpokes(p: PagePose, center: Float, ledge: Float, color: Color) {
    val k = p.fold
    val at = Offset(center + (48 - 19 * k) * density, ledge - (32 + 22 * k) * density)
    val size = ((0.6f + 0.4f * p.spin) * (1 - k) + 0.6f * k) * density
    for (i in 0 until 8) {
        val turning = p.turn * 360 + i * 45
        val angle = (turning + (-90 + (i - 3.5f) * 4 - turning) * k) * PI.toFloat() / 180
        val way = Offset(cos(angle), sin(angle))
        drawLine(color, at + way * (7 * size), at + way * (14 * size), 3.5f * size, StrokeCap.Round, alpha = (0.25f + 0.75f * i / 7) * p.spin * (1 - k * k) * p.fade)
    }
}

/** A resting paw, its toes over the ledge. */
private fun DrawScope.drawPaw(x: Float, alpha: Float) {
    block(x, 22f, 7f, 4f, NEKKO_LINE, alpha)
    block(x + 1, 26f, 5f, 1f, NEKKO_LINE, alpha)
    block(x + 1, 22f, 5f, 4f, NEKKO_FACE, alpha)
    for (toe in listOf(2.5f, 4f)) block(x + toe, 24.5f, 0.5f, 1.5f, NEKKO_LINE, alpha * 0.6f)
}

/** An arm up from behind the ledge, its paw hooked over the page's edge at [y]. */
private fun DrawScope.drawArm(x: Float, y: Float) {
    val foot = max(0f, 34 - (y + 4))
    block(x + 1, y + 4, 5f, foot, NEKKO_LINE)
    block(x + 1, y, 5f, 6f, NEKKO_LINE)
    block(x, y + 1, 7f, 4f, NEKKO_LINE)
    block(x + 2, y + 6, 3f, max(0f, foot - 2), NEKKO_FACE)
    block(x + 1, y + 1, 5f, 4f, NEKKO_FACE)
    for (toe in listOf(2.5f, 4f)) block(x + toe, y + 1, 0.5f, 1.5f, NEKKO_LINE, 0.6f)
}

private fun DrawScope.block(x: Float, y: Float, w: Float, h: Float, color: Color, alpha: Float = 1f) = drawRect(color, Offset(x, y), Size(w, h), alpha)
