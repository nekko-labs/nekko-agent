package com.nekko.android.ui.chat

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.unit.dp
import com.nekko.android.ui.simple.rememberReduceMotion
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.PI

/**
 * The phone's New chat as one object (nekko-designs/phone-anchored-composer-design-v2.html): the slim bar on
 * Agents opens into the composer. Everything here is the design's spring code, so the pure parts are unit tested.
 * p is bar to composer, w the paws, n the head, g the greeting; all critically damped (no bounce), closing faster.
 */
internal object Morph {
    /** How far the composer's top edge travels between the bar and open, in dp; the finger moves it one to one. */
    const val TRAVEL_DP = 378f
    const val DT = 1f / 480f

    /** (stiffness, damping) for a response time in seconds and a damping ratio. */
    fun spring(response: Float, damping: Float = 1f): Pair<Float, Float> {
        val w = (2 * PI / response).toFloat()
        return w * w to 2 * damping * w
    }

    val BOX = spring(.26f); val SHUT = spring(.2f); val POP = spring(.13f)
    val PAW = spring(.08f); val SAY = spring(.15f); val DUCK = spring(.1f)

    data class Frame(
        val p: Float = 0f, val w: Float = 0f, val n: Float = 0f, val g: Float = 0f,
        val vp: Float = 0f, val vw: Float = 0f, val vn: Float = 0f, val vg: Float = 0f,
        val to: Int = 0, val held: Boolean = false,
    )

    fun rest(to: Int) = Frame(to.toFloat(), to.toFloat(), to.toFloat(), to.toFloat(), to = to)

    private fun go(x: Float, v: Float, to: Float, k: Pair<Float, Float>, dt: Float): Pair<Float, Float> {
        val nv = v + (-k.first * (x - to) - k.second * v) * dt
        return (x + nv * dt) to nv
    }

    fun step(s: Frame, dt: Float = DT): Frame {
        var f = s
        if (!s.held) {
            val (p, v) = go(s.p, s.vp, s.to.toFloat(), if (s.to == 1) BOX else SHUT, dt)
            f = f.copy(p = p, vp = v)
        }
        val up = s.to == 1 && !(s.held && f.p < .93f)
        val w = if (up && f.p > .4f) 1f else 0f
        val n = if (up && (f.p > .55f || s.n > .1f)) 1f else 0f
        val g = if (up && s.n > .5f) 1f else 0f
        val (w2, vw) = go(s.w, s.vw, w, if (w == 1f) PAW else DUCK, dt)
        val (n2, vn) = go(s.n, s.vn, n, if (n == 1f) POP else DUCK, dt)
        val (g2, vg) = go(s.g, s.vg, g, if (g == 1f) SAY else DUCK, dt)
        return f.copy(w = w2, vw = vw, n = n2, vn = vn, g = g2, vg = vg)
    }

    fun settled(s: Frame) = !s.held && listOf(s.p to s.vp, s.w to s.vw, s.n to s.vn, s.g to s.vg)
        .all { (x, v) -> abs(x - s.to) < .001f && abs(v) < .01f }

    /** The finger at [dyDp] below where the drag began, from the progress it began at. */
    fun dragProgress(startP: Float, dyDp: Float): Float {
        val p = startP - dyDp / TRAVEL_DP
        return if (p > 1f) 1f + .03f * (1f - exp(1f - p)) else maxOf(p, 0f)
    }

    /** Past a third of the way down, or on a flick (velocity in dp/ms, positive is down), the composer minimizes. */
    fun minimizes(p: Float, velocityDpPerMs: Float) = velocityDpPerMs > .4f || (p < .67f && velocityDpPerMs > -.3f)

    fun at(ms: Int): Frame {
        var s = rest(0).copy(to = 1)
        var t = 0f
        while (t < ms / 1000f) { s = step(s); t += DT }
        return s
    }
}

/** What the greeting reads to stage Nekko's paws, head and words; null outside the morph (always in place). */
internal val LocalMorphStage = staticCompositionLocalOf<(() -> Morph.Frame)?> { null }

/** The morph New chat is hosted in over Agents, so its one panel can grow from the slim bar; null when pushed as a page. */
internal val LocalComposerMorph = staticCompositionLocalOf<ComposerMorph?> { null }

@Stable
internal class ComposerMorph(private val calm: Boolean, private val buzz: () -> Unit) {
    var frame by mutableStateOf(Morph.rest(0))
        private set
    /** Opened with the photos row (the bar's + ) rather than the keyboard. */
    var attach by mutableStateOf(false)
    /** Where the message is on screen and how far its text is scrolled: a swipe down that starts in it scrolls it first (#5574). */
    var messageBounds = Rect.Zero
    val messageScroll = ScrollState(0)
    val visible get() = frame.to == 1 || frame.p > .001f || frame.held
    val open get() = frame.to == 1

    fun open(withAttach: Boolean = false) {
        if (frame.to == 1) { if (frame.held) frame = frame.copy(held = false); return }
        attach = withAttach
        buzz()
        frame = if (calm) Morph.rest(1) else frame.copy(to = 1, held = false)
    }

    fun minimize(velocity: Float = 0f) {
        if (frame.to == 0 && !frame.held) return
        frame = if (calm) Morph.rest(0) else frame.copy(to = 0, held = false, vp = -velocity)
    }

    /** A swipe that starts at [point] is the message's: there is text above to scroll back to. At its top it is the composer's. */
    fun messageScrollsBack(point: Offset) = messageScroll.value > 0 && messageBounds.contains(point)

    fun hold(p: Float) { frame = frame.copy(p = p, vp = 0f, held = true) }

    /** One animation tick; false once everything has landed. */
    fun tick(dt: Float): Boolean {
        var s = frame
        var t = dt
        while (t > 0f) { s = Morph.step(s, minOf(Morph.DT, t)); t -= Morph.DT }
        if (Morph.settled(s)) {
            val wasClosing = s.to == 0 && frame.p > 0f
            s = Morph.rest(s.to)
            if (wasClosing) buzz()
            frame = s
            return false
        }
        frame = s
        return true
    }
}

@Composable
internal fun rememberComposerMorph(): ComposerMorph {
    val calm = rememberReduceMotion()
    val view = LocalView.current
    val morph = remember(calm, view) {
        ComposerMorph(calm) { view.performHapticFeedback(android.view.HapticFeedbackConstants.CLOCK_TICK) }
    }
    val moving = morph.frame.held || !Morph.settled(morph.frame)
    LaunchedEffect(moving) {
        if (!moving) return@LaunchedEffect
        var last = 0L
        while (true) {
            val now = androidx.compose.runtime.withFrameNanos { it }
            val dt = if (last == 0L) 0f else minOf((now - last) / 1e9f, .05f)
            last = now
            if (!morph.tick(dt)) break
        }
    }
    return morph
}

/**
 * The New chat composer over Agents. Agents gives way as the bar opens (fades, rises a little), the one panel at the
 * bottom grows from the slim bar's place, a swipe down follows the finger, and Back or the arrow minimize it.
 * [agents] is the list with its slim bar (hidden once the panel is up); [composer] is the open screen.
 */
@Composable
internal fun ComposerMorphHost(
    morph: ComposerMorph,
    agents: @Composable (barHidden: Boolean) -> Unit,
    composer: @Composable () -> Unit,
) {
    val calm = rememberReduceMotion()
    val travel = with(LocalDensity.current) { Morph.TRAVEL_DP.dp.toPx() }
    val crossfade by animateFloatAsState(if (morph.open) 1f else 0f, tween(160), label = "calm")
    var origin by remember { mutableStateOf(Offset.Zero) }
    val mounted = morph.visible || (calm && crossfade > 0f)
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().graphicsLayer {
            val p = if (calm) crossfade else morph.frame.p
            alpha = (1f - p * 1.25f).coerceIn(0f, 1f)
            val s = 1f - .02f * p.coerceIn(0f, 1f)
            scaleX = s; scaleY = s
            translationY = -p.coerceIn(0f, 1f) * 10.dp.toPx()
        }) { agents(mounted) }
        if (mounted) {
            BackHandler(enabled = morph.open) { morph.minimize() }
            Box(
                Modifier.fillMaxSize()
                    .graphicsLayer { alpha = if (calm) crossfade else 1f }
                    .onGloballyPositioned { origin = it.positionInRoot() }
                    .swipeToMinimize(morph, travel) { origin },
            ) {
                CompositionLocalProvider(LocalMorphStage provides { morph.frame }, LocalComposerMorph provides morph) { composer() }
            }
        }
    }
}

private fun Modifier.swipeToMinimize(morph: ComposerMorph, travelPx: Float, origin: () -> Offset): Modifier = pointerInput(morph) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        if (!morph.open || morph.messageScrollsBack(origin() + down.position)) return@awaitEachGesture
        val tracker = VelocityTracker()
        tracker.addPosition(down.uptimeMillis, down.position)
        var total = 0f
        var totalX = 0f
        var holding = false
        var startP = 1f
        var id: PointerId = down.id
        while (true) {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            val change = event.changes.firstOrNull { it.id == id } ?: break
            if (!change.pressed) {
                if (holding) {
                    val v = tracker.calculateVelocity().y / 1000f / density
                    if (Morph.minimizes(morph.frame.p, v)) morph.minimize(v * 1000f / (Morph.TRAVEL_DP)) else morph.open()
                }
                break
            }
            tracker.addPosition(change.uptimeMillis, change.position)
            val d = change.positionChange()
            total += d.y; totalX += d.x
            if (!holding) {
                if (total > 8.dp.toPx() && total > abs(totalX)) {
                    holding = true; startP = morph.frame.p; total = 0f
                } else if (abs(totalX) > 8.dp.toPx() || total < -8.dp.toPx()) break
            }
            if (holding) {
                val p = Morph.dragProgress(startP, total / density)
                morph.hold(p)
                change.consume()
            }
        }
    }
}
