package com.nekko.android.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowDownward
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/** Layout growth is not a scroll gesture. Keep following until the reader moves away from the end. */
internal class TranscriptFollow(private val list: LazyListState) : NestedScrollConnection {
    private var following by mutableStateOf(true)
    private var jumping by mutableStateOf(false)
    val awayFromEnd get() = !following && !jumping && list.canScrollForward

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
        // Fling and accessibility scrolls can also move the transcript. The button's own
        // LazyListState animation is not a reader gesture.
        if (consumed.y != 0f && (!jumping || source == NestedScrollSource.UserInput)) {
            following = !list.canScrollForward
        }
        return Offset.Zero
    }

    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
        if (!list.canScrollForward) following = true
        return Velocity.Zero
    }

    /** Where the visible rows sit, to tell a jump that moved something from one that could not. */
    private fun place(layout: LazyListLayoutInfo) =
        listOf(layout.totalItemsCount, layout.viewportStartOffset, layout.viewportEndOffset, layout.beforeContentPadding, layout.afterContentPadding) +
            layout.visibleItemsInfo.flatMap { listOf(it.index, it.offset, it.size) }

    suspend fun keepLatestInView() {
        // With less room than the list's own padding (an approval over the keyboard on a small screen) the
        // end stays out of reach: a jump from the same place again would only ask for layout on every frame.
        var askedFrom: List<Int>? = null
        snapshotFlow {
            if (following && !jumping && !list.isScrollInProgress && list.canScrollForward) list.layoutInfo else null
        }.collectLatest { layout ->
            val last = (layout?.totalItemsCount ?: 0) - 1
            if (layout != null && last >= 0) {
                // A measured list can publish layoutInfo during measure. Request the jump on the
                // next frame rather than forcing a reentrant measure, including on the first load.
                withFrameNanos { }
                if (following && !jumping && !list.isScrollInProgress && list.canScrollForward) {
                    val from = place(list.layoutInfo)
                    if (from == askedFrom) return@collectLatest
                    askedFrom = from
                    // When the last row is taller than the viewport, target its bottom, not its top.
                    val offset = layout.visibleItemsInfo.lastOrNull()?.takeIf { it.index == last }?.size ?: 0
                    list.requestScrollToItem(last, offset)
                }
            }
        }
    }

    suspend fun jumpToLatest() {
        if (jumping) return
        val last = list.layoutInfo.totalItemsCount - 1
        if (last < 0) return
        jumping = true
        following = true
        try {
            list.animateScrollToItem(last)
            val layout = list.layoutInfo
            val tail = layout.visibleItemsInfo.lastOrNull()?.takeIf { it.index == last }
            val hidden = tail?.let { it.offset + it.size + layout.afterContentPadding - layout.viewportEndOffset } ?: 0
            if (hidden > 0) list.animateScrollBy(hidden.toFloat(), tween(200, easing = LinearOutSlowInEasing))
        } finally {
            jumping = false
        }
    }
}

@Composable
internal fun rememberTranscriptFollow(list: LazyListState, enabled: Boolean): TranscriptFollow {
    val follow = remember(list) { TranscriptFollow(list) }
    LaunchedEffect(follow, enabled) { if (enabled) follow.keepLatestInView() }
    return follow
}

@Composable
internal fun ScrollToLatest(follow: TranscriptFollow, hasMessages: Boolean, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    val visible = hasMessages && follow.awayFromEnd
    AnimatedVisibility(
        visible = visible,
        modifier = modifier.padding(horizontal = 8.dp),
        enter = fadeIn(tween(200, easing = LinearOutSlowInEasing)),
        exit = fadeOut(tween(150, easing = LinearOutSlowInEasing)),
    ) {
        val p = Nekko.palette
        Box(
            Modifier.heightIn(min = 48.dp).clip(CircleShape)
                .clickable(enabled = visible, role = Role.Button) { scope.launch { follow.jumpToLatest() } }
                .testTag("chat.scrollToLatest"),
            contentAlignment = Alignment.Center,
        ) {
            Row(
                Modifier.shadow(2.dp, CircleShape, ambientColor = p.chipContact, spotColor = p.chipContact)
                    .background(p.surface, CircleShape).heightIn(min = 32.dp).padding(horizontal = 12.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.ArrowDownward, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp))
                Text(stringResource(R.string.chats_scroll_to_latest), color = p.inkSoft,
                    style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Medium)
            }
        }
    }
}
