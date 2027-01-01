package com.nekko.android.ui.customize

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import com.nekko.android.ui.components.NEKKO_FACE
import com.nekko.android.ui.components.NEKKO_LINE
import com.nekko.android.ui.components.drawPixelCat
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.Palette
import com.nekko.protocol.PhoneTone
import kotlin.math.floor

/*
 * Nekko in each tone, for Customize > Tone: the desktop's ToneArt.tsx, pixel for pixel, on the
 * same 72x46 grid. The parts arrive one after another, once, when a tone is picked.
 */

private const val GRID_W = 72f
private const val GRID_H = 46f
private const val PLAY_MS = 1000
private const val STEP_GAP_MS = 180f
private const val STEP_MS = 200f

private fun path(d: String): Path = PathParser().parsePathString(d).toPath()

private val BODY = path("M9 25H23V29H25V33H7V29H9Z")
private val ARM = path("M23 28H31V17H36V33H23Z")
private val PAW = path("M33 19H34V22H33Z")
private val HEART = path("M1 0h2v1h1v-1h2v1h1v2h-1v1h-1v1h-1v1h-1v-1h-1v-1h-1v-1h-1v-2h1z")
private val OUTLINE = Stroke(2f)
private val THIN = Stroke(1f)
private val PAW_PINK = Color(0xFF854F6C)

private val BUBBLE = path("M42 8H65V9H66V10H67V20H66V21H65V22H46L43 25V22H42V21H41V20H40V10H41V9H42Z")
private val LINE_1 = path("M45 12H62V14H45Z")
private val LINE_2 = path("M45 16H56V18H45Z")

private val GLASSES = path("M9 13H15V20H9ZM17 13H24V20H17ZM15 15H17")
private val TIE = path("M20 39H24V41H25V45H24V46H20V45H19V41H20Z")
private val PAGE = path("M44 8H62V13H67V42H44Z")
private val PAGE_TITLE = path("M48 14H57V16H48Z")
private val PAGE_LINES = path("M48 20H63V22H48ZM48 24H63V26H48ZM48 28H63V30H48ZM48 32H57V34H48Z")
private val SIGNATURE = path("M48 37H50V38H52V37H54V36H57V37H59V38H56V37H54V38H52V39H48Z")

private val SMALL_BUBBLE = path("M44 10H62V11H63V12H64V27H63V28H62V29H48L45 32V29H44V28H43V27H42V12H43V11H44Z")
private val CHECK = path("M47 18H49V20H51V22H53V20H55V18H57V16H59V14H61V17H59V19H57V21H55V23H53V25H51V23H49V21H47Z")

private val BOARD = path("M41 3H71V30H41Z")
private val BOX_1 = path("M44 7H51V13H44Z")
private val BOX_2 = path("M60 7H67V13H60Z")
private val LINKS = path("M52 9.5H59M63.5 14V19")
private val BOX_3 = path("M60 20H67V26H60Z")
private val NOTES = path("M44 17H55V19H44ZM44 21H52V23H44Z")
private val POINTER = path("M35 28H37V26H39V24H41V22H43V20H45V18H47V20H45V22H43V24H41V26H39V28H37V30H35Z")

/** The drawing for [tone]. [on] plays it once; with motion off, or not [on], it is whole and still. */
@Composable
fun ToneArt(tone: PhoneTone, on: Boolean, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    val still = rememberReduceMotion()
    val clock = remember { Animatable(PLAY_MS.toFloat()) }
    LaunchedEffect(on, still) {
        if (!on || still) { clock.snapTo(PLAY_MS.toFloat()); return@LaunchedEffect }
        clock.snapTo(0f)
        clock.animateTo(PLAY_MS.toFloat(), tween(PLAY_MS, easing = LinearEasing))
    }
    Canvas(modifier.aspectRatio(GRID_W / GRID_H)) {
        // Whole device pixels to an art pixel, so every edge stays sharp.
        val u = floor(size.width / GRID_W).coerceAtLeast(1f)
        withTransform({
            translate(floor((size.width - GRID_W * u) / 2), floor((size.height - GRID_H * u) / 2))
            scale(u, u, Offset.Zero)
        }) { Scene(this, p, clock.value).draw(tone) }
    }
}

/** One frame, [ms] into the play. */
private class Scene(private val d: DrawScope, private val p: Palette, private val ms: Float) {
    private val playing = ms < PLAY_MS
    private val nod = if (playing && ms in 125f..375f) 1f else 0f

    fun draw(tone: PhoneTone) {
        when (tone) {
            PhoneTone.STANDARD -> {
                nekko(6f, 12f)
                step(0, BUBBLE, p.surface2); step(1, LINE_1, p.inkSoft); step(2, LINE_2, p.inkSoft)
            }
            PhoneTone.FRIENDLY -> {
                nekko(14f, 12f, happy = true, arm = wave())
                heart(1, 53f, 14f); heart(2, 60f, 5f); heart(3, 7f, 8f)
            }
            PhoneTone.PROFESSIONAL -> {
                nekko(6f, 12f) { drawPath(GLASSES, p.accent, style = THIN) }
                d.drawPath(TIE, p.accent)
                step(0, PAGE, p.surface2); step(1, PAGE_TITLE, p.accent); step(2, PAGE_LINES, p.inkSoft); step(3, SIGNATURE, p.accent)
            }
            PhoneTone.CONCISE -> {
                nekko(8f, 12f)
                step(0, SMALL_BUBBLE, p.surface2); step(1, CHECK, p.accent)
            }
            PhoneTone.EXPLANATORY -> {
                nekko(0f, 13f, arm = Offset.Zero)
                d.drawPath(BOARD, p.surface2)
                step(1, BOX_1, p.accent); step(2, BOX_2, p.inkSoft); step(2, LINKS, p.inkFaint, THIN)
                step(3, BOX_3, p.inkSoft); step(3, NOTES, p.inkFaint)
                d.translate(0f, nod) { drawPath(POINTER, p.accent) }
            }
        }
    }

    private fun nekko(x: Float, y: Float, happy: Boolean = false, arm: Offset? = null, extra: DrawScope.() -> Unit = {}) = d.translate(x, y) {
        arm?.let {
            translate(it.x, it.y) {
                drawPath(ARM, NEKKO_FACE); drawPath(ARM, NEKKO_LINE, style = OUTLINE); drawPath(PAW, PAW_PINK)
            }
        }
        drawPath(BODY, NEKKO_FACE); drawPath(BODY, NEKKO_LINE, style = OUTLINE)
        translate(0f, nod) { drawPixelCat(1f, happy = happy); extra() }
    }

    /** The raised arm, up and right then down and left, twice. */
    private fun wave(): Offset = if (!playing) Offset.Zero else when ((ms / STEP_GAP_MS).toInt()) {
        1, 3 -> Offset(1f, -2f)
        2, 4 -> Offset(-1f, 0f)
        else -> Offset.Zero
    }

    private fun arrived(n: Int): Float = if (!playing) 1f else ((ms - n * STEP_GAP_MS) / STEP_MS).coerceIn(0f, 1f).let { 1 - (1 - it) * (1 - it) }

    private fun step(n: Int, path: Path, color: Color, stroke: Stroke? = null) {
        val a = arrived(n)
        if (a > 0f) d.translate(0f, 4 * (1 - a)) { if (stroke != null) drawPath(path, color, a, stroke) else drawPath(path, color, a) }
    }

    private fun heart(n: Int, x: Float, y: Float) = arrived(n).let { a -> if (a > 0f) d.translate(x, y + 4 * (1 - a)) { drawPath(HEART, p.accent, a) } }
}
