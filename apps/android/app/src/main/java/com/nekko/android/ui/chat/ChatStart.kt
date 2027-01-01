package com.nekko.android.ui.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Block
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first

/** A chat New chat has just made: its first message, and the message box it was typed in, in window pixels. */
internal data class ChatStart(val sessionId: String, val text: String, val images: List<String>, val box: Rect)

/** The one chat being started, from Send in New chat until its message has settled at the top. */
internal object ChatStarts {
    var current by mutableStateOf<ChatStart?>(null)
        private set

    fun begin(start: ChatStart) { current = start }
    fun of(sessionId: String?): ChatStart? = current?.takeIf { it.sessionId == sessionId }
    fun end(sessionId: String) { if (current?.sessionId == sessionId) current = null }

    /**
     * How far from its place the bubble starts, or null when it should fade in where it is instead: motion is off,
     * the box was never measured, or the message is so tall that its place already reaches the box.
     */
    fun flight(box: Rect, slot: Rect, motion: Boolean): Offset? =
        if (!motion || box.height <= 0f || slot.bottom >= box.top) null else Offset(box.left - slot.left, box.top - slot.top)
}

/**
 * The start of a chat (phone-unified-chat-design-v3.html, section 4): the first message moves from the message box to
 * the top in one motion, and what comes after it fades in once it has landed, even when the first words are already
 * here. [arrived] is when [chat] holds the message itself, so the stand-in can go. Drawn in layers: a frame of the
 * motion recomposes nothing.
 */
@Composable
internal fun ChatStartStage(start: ChatStart?, arrived: Boolean, padding: PaddingValues, chat: @Composable () -> Unit) {
    var landed by remember(start?.sessionId) { mutableStateOf(false) }
    val showsChat = start == null || (landed && arrived)
    val shown by animateFloatAsState(if (showsChat) 1f else 0f, tween(if (start == null) 0 else 250), label = "chatStartReply")
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = shown }) { chat() }
        if (start != null) {
            val motion = !rememberReduceMotion()
            val away = remember(start) { Animatable(1f) }
            val placed = remember(start) { Animatable(0f) }
            var from by remember(start) { mutableStateOf(Offset.Zero) }
            var slot by remember(start) { mutableStateOf<Rect?>(null) }
            // A short bubble hugs the right edge of its row: start from its own left edge, not the row's.
            val measurer = rememberTextMeasurer()
            val style = MaterialTheme.typography.bodyLarge
            val width = with(LocalDensity.current) {
                val most = 320.dp.roundToPx()
                remember(start, style) { minOf(most, measurer.measure(start.text, style, constraints = Constraints(maxWidth = most)).size.width + 24.dp.roundToPx()) }
            }
            LaunchedEffect(start) {
                val place = snapshotFlow { slot }.filterNotNull().first()
                val flight = ChatStarts.flight(start.box, place.copy(left = maxOf(place.left, place.right - width)), motion)
                if (flight == null) {
                    placed.animateTo(1f, tween(200))
                } else {
                    from = flight
                    placed.snapTo(1f)
                    delay(40)
                    away.animateTo(0f, tween(340, easing = LinearOutSlowInEasing))
                }
                landed = true
            }
            val finished by rememberUpdatedState(showsChat)
            LaunchedEffect(start) {
                // The chat has faded in under it: the stand-in has done its job.
                snapshotFlow { finished }.first { it }
                delay(280)
                ChatStarts.end(start.sessionId)
            }
            Column(Modifier.fillMaxWidth().padding(padding).testTag("chat.start"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(
                    Modifier.fillMaxWidth()
                        .onGloballyPositioned { if (slot == null) slot = Rect(it.positionInWindow(), it.boundsInWindow().bottomRight) }
                        .graphicsLayer {
                            translationX = from.x * away.value
                            translationY = from.y * away.value
                            alpha = placed.value
                        },
                ) { BlockView(Block.User("chat-start", start.text, thumbs = start.images)) }
                if (landed && !arrived) Text(stringResource(R.string.chat_card_working), style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkSoft)
            }
        }
    }
}
