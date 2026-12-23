package com.nekko.android.ui.chat

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nekko.android.ui.panes.TabletopSplit

/** Stops at its own foot (the hinge), but not at its top, where the transcript runs up behind the header. */
private fun Modifier.clipFoot() = drawWithContent { clipRect(top = -size.height) { this@drawWithContent.drawContent() } }

/**
 * A chat's body under its top bar ([top] tall): the [transcript], then the
 * [controls] (approval and question cards, the message box) above the keyboard.
 *
 * The transcript gets the space to leave under its newest line ([ReadingLine]), worked out while measuring, so a
 * card that opens and the space it takes land in the same frame and the text holds still.
 *
 * In tabletop ([tabletop] set: a folding phone half open on a table, hinge
 * horizontal) it is the flex layout: the transcript stops at the hinge; the
 * controls and the keyboard sit on the lower half, scrolling there if they are
 * taller than it. Nothing is drawn under the hinge line.
 */
@Composable
fun ChatColumns(top: Dp, tabletop: TabletopSplit?, transcript: @Composable (Modifier, tail: Dp) -> Unit, controls: @Composable () -> Unit) {
    if (tabletop == null) {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val chat = maxHeight
            Column(Modifier.fillMaxSize().padding(top = top).imePadding()) {
                // Full width as well as the remaining height: without fillMaxWidth the box
                // wraps its content, so the loading spinner sat at the left edge.
                BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                    transcript(Modifier.fillMaxSize(), tail(top + maxHeight, chat))
                }
                controls()
            }
        }
        return
    }
    Column(Modifier.fillMaxSize().padding(top = top)) {
        // Folded in half, the chat is only the part above the hinge.
        transcript(Modifier.height((tabletop.above - top).coerceAtLeast(0.dp)).fillMaxWidth().clipFoot(), tail(tabletop.above, tabletop.above))
        Spacer(Modifier.height(tabletop.hinge))
        Box(Modifier.weight(1f).fillMaxWidth().imePadding().clipToBounds(), contentAlignment = Alignment.BottomCenter) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) { controls() }
        }
    }
}

private fun tail(floor: Dp, chat: Dp): Dp = ReadingLine.tail(floor.value, chat.value, least = 16f).dp
