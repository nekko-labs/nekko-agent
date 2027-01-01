package com.nekko.android.ui.chat

import android.os.Build
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.layer.CompositingStrategy
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import kotlin.math.ceil

/** A chat's header with no straight edge (phone-chat-header-fade-design.html, B; the iPhone's `HeaderBlurFade`). */
internal object HeaderFade {
    /** How far under the header the fade ends. */
    val REACH = 34.dp

    /** The least room above a transcript's first message, so scrolled all the way up it sits below the fade. */
    val TOP_ROOM = 36.dp

    /** One copy of the text under the header: its blur, and its strength at offsets from the header's lower edge. */
    class Copy(val blur: Dp, val stops: List<Pair<Dp, Float>>)

    /** Each copy hands over to a sharper one on the way down. */
    val COPIES = listOf(
        Copy(8.dp, listOf((-56).dp to 0f, (-36).dp to .16f, (-16).dp to .3f, 8.dp to 0f)),
        Copy(2.5.dp, listOf((-18).dp to 0f, 4.dp to .6f, 34.dp to 0f)),
        Copy(0.dp, listOf(2.dp to 0f, 34.dp to 1f)),
    )

    /** Without blur (before Android 12) only the sharp copy is drawn: the text fades out under the header. */
    fun copies(canBlur: Boolean) = if (canBlur) COPIES else COPIES.filter { it.blur == 0.dp }
}

/** Runs a transcript up behind the [header] above it, without moving anything else in its box. */
internal fun Modifier.underHeader(header: Dp): Modifier = layout { measurable, constraints ->
    val up = header.roundToPx()
    val height = constraints.maxHeight
    val placeable = measurable.measure(Constraints.fixed(constraints.maxWidth, height + up))
    layout(constraints.maxWidth, height) { placeable.place(0, -up) }
}

/**
 * Blurs and fades what is under the [header], which covers the top of this content, and [HeaderFade.REACH]
 * below it. Only that strip is drawn again, as [HeaderFade.copies]; the rest is drawn once, as it was.
 */
@Composable
internal fun Modifier.headerBlurFade(header: Dp): Modifier {
    val whole = rememberGraphicsLayer()
    val copies = HeaderFade.copies(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
    val layers: List<GraphicsLayer> = copies.map { rememberGraphicsLayer() }
    return drawWithContent {
        val edge = header.toPx()
        val strip = ceil(edge + HeaderFade.REACH.toPx())
        whole.record { this@drawWithContent.drawContent() }
        clipRect(top = strip) { drawLayer(whole) }
        copies.forEachIndexed { i, copy ->
            val layer = layers[i]
            layer.compositingStrategy = CompositingStrategy.Offscreen
            layer.renderEffect = if (copy.blur > 0.dp) copy.blur.toPx().let { BlurEffect(it, it, TileMode.Decal) } else null
            // Measured out here: a density read inside a recording asks this scope, which asks the recording again.
            val stops = copy.stops.map { (y, a) -> ((edge + y.toPx()) / strip).coerceIn(0f, 1f) to Color.Black.copy(alpha = a) }
            layer.record(size = IntSize(size.width.toInt(), strip.toInt())) {
                drawLayer(whole)
                drawRect(Brush.verticalGradient(*stops.toTypedArray(), startY = 0f, endY = strip), blendMode = BlendMode.DstIn)
            }
            clipRect(bottom = strip) { drawLayer(layer) }
        }
    }
}
