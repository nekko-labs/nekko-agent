package com.nekko.android.ui.components

import android.os.Build
import androidx.activity.compose.PredictiveBackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.ui.unit.IntSize
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material.ripple.RippleAlpha
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.RippleConfiguration
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Activity
import com.nekko.protocol.SessionSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** How far the side panel is open (0 closed, 1 open), driven by the button, a drag and Back (#4274). */
@Stable
class SidePanelState(private val onOpen: () -> Unit = {}) {
    private var settledOpen = false
    val progress = Animatable(0f)
    /** The panel's width on this screen, set by its host. */
    internal var widthPx = 1f
    /** Counts each settle open, so the content can reset (Show more) per opening. */
    var opens by mutableIntStateOf(0)
        private set

    suspend fun settle(open: Boolean, reduceMotion: Boolean) {
        if (open && !settledOpen) {
            opens++
            onOpen()
        }
        settledOpen = open
        // Critically damped, as on the iPhone: it follows through from the finger and never overshoots.
        val spec = if (reduceMotion) spring<Float>(dampingRatio = 1f, stiffness = 1500f)
        else spring(dampingRatio = 1f, stiffness = if (open) 220f else 380f)
        progress.animateTo(if (open) 1f else 0f, spec)
    }
}

/** The panel follows a horizontal drag, then settles by where it was flung. */
@Composable
fun Modifier.panelPull(state: SidePanelState): Modifier {
    val scope = rememberCoroutineScope()
    val reduce = rememberReduceMotion()
    return draggable(
        orientation = Orientation.Horizontal,
        state = rememberDraggableState { delta -> scope.launch { state.progress.snapTo((state.progress.value + delta / state.widthPx).coerceIn(0f, 1f)) } },
        onDragStopped = { velocity ->
            val flung = state.progress.value + velocity / state.widthPx * 0.25f
            state.settle(flung > 0.5f, reduce)
        },
    )
}

/** One destination in the panel. */
data class PanelRow(
    val title: String,
    @DrawableRes val icon: Int,
    val tag: String,
    val detail: String? = null,
    val go: () -> Unit,
    /** A group (Code, Extras): its rows open in place under this one, and [go] toggles [open]. */
    val children: List<PanelRow> = emptyList(),
    val open: Boolean = false,
)

/** A place the chat list can show (Show chats from). */
data class PanelPlace(val id: String?, val name: String, val detail: String?, val selected: Boolean, val tag: String, val mark: @Composable () -> Unit)

/** The account at the foot. */
data class PanelAccount(val title: String, val detail: String)

/**
 * The glass side panel over the chat list (the iPhone's #4273, decision 0150): the screen behind
 * slides aside and, on Android 12+, blurs into soft colour; the panel fades out to the right with
 * no edge. Opened by the top-left pill or a swipe right on the chat list ([panelPull], [ChatRowSwipe]),
 * never from the left edge (that is system Back); Back closes
 * it with the predictive gesture, and so do a drag left and a tap beside it.
 */
@Composable
fun SidePanelHost(
    state: SidePanelState,
    modifier: Modifier = Modifier,
    content: @Composable (progress: Float) -> Unit,
    panel: @Composable (close: () -> Unit) -> Unit,
) {
    val p = Nekko.palette
    val reduce = rememberReduceMotion()
    val scope = rememberCoroutineScope()
    val progress = state.progress.value
    val close: () -> Unit = { scope.launch { state.settle(false, reduce) } }
    val closeLabel = stringResource(R.string.panel_close_menu)
    val menuTitle = stringResource(R.string.panel_menu)
    // Paper behind the screen, so the gap it slides away from is never the window's own colour.
    BoxWithConstraints(modifier.fillMaxSize().background(p.paper)) {
        val width = minOf(maxWidth * 0.82f, 340.dp)
        val widthPx = with(LocalDensity.current) { width.toPx() }
        SideEffect { state.widthPx = widthPx }
        Box(
            Modifier
                .fillMaxSize()
                .graphicsLayer { translationX = if (reduce) 0f else 64.dp.toPx() * progress }
                // Behind the glass the screen turns to soft colour; Modifier.blur is a no-op before Android 12.
                .then(if (!reduce && progress > 0f) Modifier.blur((14 * progress).dp) else Modifier)
                .then(if (progress > 0f) Modifier.clearAndSetSemantics { } else Modifier),
        ) { content(progress) }
        if (progress > 0f) {
            val blurs = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            // Without RenderEffect the glass is nearly opaque paper, still fading out to the right.
            val (near, mid) = if (blurs) 0.55f to 0.38f else 1f to 0.97f
            Box(
                Modifier
                    .fillMaxSize()
                    .alpha(progress)
                    .background(Brush.horizontalGradient(0f to p.paper.copy(alpha = near), 0.62f to p.paper.copy(alpha = mid), 1f to Color.Transparent))
                    .background(Brush.radialGradient(listOf(p.accent.copy(alpha = 0.16f), Color.Transparent), center = androidx.compose.ui.geometry.Offset(widthPx * 0.6f, widthPx * 0.9f), radius = widthPx * 0.7f)),
            )
            // A tap beside the panel closes it.
            Box(
                Modifier
                    .fillMaxSize()
                    .padding(start = width)
                    .clickable(role = Role.Button, onClick = close)
                    .semantics { contentDescription = closeLabel }
                    .testTag("panel.close"),
            )
            Box(
                Modifier
                    .width(width)
                    .fillMaxHeight()
                    .graphicsLayer {
                        alpha = (progress * 1.4f).coerceAtMost(1f)
                        translationX = if (reduce) 0f else -40.dp.toPx() * (1f - progress)
                    }
                    .panelPull(state)
                    .semantics { paneTitle = menuTitle },
            ) { panel(close) }
        }
    }
    // Back closes it; on Android 14+ the panel follows the back gesture first (predictive back).
    PredictiveBackHandler(enabled = progress > 0f) { events ->
        try {
            events.collect { e -> state.progress.snapTo(1f - e.progress * 0.35f) }
            state.settle(false, reduce)
        } catch (e: CancellationException) {
            state.settle(true, reduce)
            throw e
        }
    }
}

/** What the panel holds: Search and New, the big rows, Extras, Show chats from, Chats, and the account with Settings. */
@Composable
fun SidePanelContent(
    progress: Float,
    opens: Int,
    onSearch: () -> Unit,
    onNewChat: () -> Unit,
    big: List<PanelRow>,
    places: List<PanelPlace>,
    onPlace: (String?) -> Unit,
    chats: List<SessionSummary>,
    activity: Map<String, Activity>,
    onChat: (SessionSummary) -> Unit,
    account: PanelAccount,
    accountRows: List<PanelRow>,
    onSettings: () -> Unit,
) {
    val p = Nekko.palette
    val reduce = rememberReduceMotion()
    var accountOpen by remember(opens) { mutableStateOf(false) }
    val expanded = stringResource(R.string.panel_expanded)
    val collapsed = stringResource(R.string.panel_collapsed)
    // 10 chats, and 10 more for each Show more; back to 10 each time the panel opens.
    var chatCount by remember(opens) { mutableIntStateOf(10) }
    // A press paints nothing behind a row: what it opens is the answer. Keyboard focus and hover still show.
    CompositionLocalProvider(LocalRippleConfiguration provides PanelRipple) { Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(start = 20.dp, top = 8.dp)) {
        Row(Modifier.padding(end = 20.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .clip(CircleShape)
                    .background(p.ink.copy(alpha = 0.07f))
                    .clickable(role = Role.Button, onClick = onSearch)
                    .padding(horizontal = 16.dp)
                    .testTag("chats.menu.search"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(painterResource(R.drawable.panel_glyph_search), contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(18.dp))
                Text(stringResource(R.string.simple_search_chats), color = p.inkFaint, style = MaterialTheme.typography.bodyLarge, maxLines = 1)
            }
            Box(
                Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .background(p.ink.copy(alpha = 0.07f))
                    .clickable(role = Role.Button, onClick = onNewChat)
                    .testTag("panel.new"),
                contentAlignment = Alignment.Center,
            ) {
                // The desktop's New: a plus.
                Icon(painterResource(R.drawable.panel_glyph_plus), contentDescription = stringResource(R.string.chats_new_chat), tint = p.ink, modifier = Modifier.size(20.dp))
            }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(top = 20.dp, bottom = 20.dp, end = 20.dp)) {
            big.forEachIndexed { i, row ->
                val t = ((progress * 1.5f) - i * 0.08f).coerceIn(0f, 1f)
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 52.dp)
                        .graphicsLayer { alpha = t; translationX = if (reduce) 0f else -14.dp.toPx() * (1f - t) }
                        .clickable(role = Role.Button, onClick = row.go)
                        .then(if (row.children.isNotEmpty()) Modifier.semantics { stateDescription = if (row.open) expanded else collapsed } else Modifier)
                        .then(if (i == 0) Modifier.semantics { selected = true } else Modifier)
                        .testTag(row.tag),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    // The desktop rail's colourful marks, Gentleface where it has them (ASSETS.md).
                    Image(painterResource(row.icon), contentDescription = null, modifier = Modifier.size(26.dp))
                    Text(row.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold, color = p.ink)
                }
                if (row.children.isNotEmpty()) GroupRows(row.children, row.open, reduce)
            }
            if (places.size > 1) {
                Heading(stringResource(R.string.chats_show_chats_from))
                places.forEach { pl ->
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp)
                            .clickable(role = Role.Button) { onPlace(pl.id) }
                            .semantics { selected = pl.selected }
                            .testTag(pl.tag),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) { pl.mark() }
                        Text(pl.name, color = p.ink, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        pl.detail?.let { Text(it, color = p.inkFaint, style = MaterialTheme.typography.bodySmall, maxLines = 1) }
                        Spacer(Modifier.weight(1f))
                        if (pl.selected) Icon(painterResource(R.drawable.panel_glyph_check), contentDescription = null, tint = p.accent, modifier = Modifier.size(16.dp))
                    }
                }
            }
            if (chats.isNotEmpty()) {
                Heading(stringResource(R.string.chats_title))
                val shown = chats.take(chatCount)
                // The glyph column is there only while a chat shown is working or needs you.
                val glyphs = shown.any { activity[it.id] != null }
                shown.forEach { chat ->
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button) { onChat(chat) }.testTag("panel.recent"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (glyphs) {
                            Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
                                when (activity[chat.id]) {
                                    Activity.RUNNING -> StatusGlyphIcon(StatusGlyph.ROCKET, p.success, size = 16.dp)
                                    Activity.NEEDS_YOU -> StatusGlyphIcon(StatusGlyph.QUESTION, p.attention, size = 16.dp)
                                    null -> {}
                                }
                            }
                        }
                        Text(chat.title.ifBlank { stringResource(R.string.panel_untitled_chat) }, color = p.ink, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (chats.size > chatCount) {
                    Text(
                        stringResource(R.string.panel_show_more),
                        color = p.accent,
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button) { chatCount += 10 }.padding(vertical = 10.dp).testTag("panel.showMore"),
                    )
                }
            }
        }
        AnimatedVisibility(accountOpen, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
            Column(Modifier.padding(end = 20.dp)) { accountRows.forEach { SmallRow(it) } }
        }
        Row(Modifier.padding(end = 20.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(
                Modifier
                    .weight(1f)
                    .heightIn(min = 56.dp)
                    .clickable(role = Role.Button) { accountOpen = !accountOpen }
                    .semantics { stateDescription = if (accountOpen) expanded else collapsed }
                    .testTag("chats.menu.account"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(Modifier.size(36.dp).clip(CircleShape).background(p.accent.copy(alpha = 0.16f)), contentAlignment = Alignment.Center) {
                    Image(painterResource(R.drawable.panel_nav_profile), contentDescription = null, modifier = Modifier.size(20.dp))
                }
                Column(Modifier.weight(1f)) {
                    Text(account.title, color = p.ink, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(account.detail, color = p.inkFaint, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            Box(
                Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onSettings).testTag("chats.menu.settings"),
                contentAlignment = Alignment.Center,
            ) {
                Image(painterResource(R.drawable.panel_nav_settings), contentDescription = stringResource(R.string.chats_settings), modifier = Modifier.size(24.dp))
            }
        }
    } }
}

private val PanelRipple = RippleConfiguration(rippleAlpha = RippleAlpha(draggedAlpha = 0f, focusedAlpha = 0.1f, hoveredAlpha = 0.08f, pressedAlpha = 0f))

/**
 * A group's rows (Code, Extras), indented to the head's title. The whole section unrolls from under
 * its head and rolls back up, on one spring with no overshoot. With animations removed it only fades.
 */
@Composable
private fun GroupRows(rows: List<PanelRow>, open: Boolean, reduce: Boolean) {
    val size = spring<IntSize>(dampingRatio = 1f, stiffness = Spring.StiffnessMediumLow, visibilityThreshold = IntSize.VisibilityThreshold)
    AnimatedVisibility(
        open,
        enter = if (reduce) fadeIn() else expandVertically(size, expandFrom = Alignment.Top),
        exit = if (reduce) fadeOut() else shrinkVertically(size, shrinkTowards = Alignment.Top),
    ) {
        Column(Modifier.padding(start = 38.dp)) { rows.forEach { SmallRow(it) } }
    }
}

@Composable
private fun SmallRow(row: PanelRow) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = row.go).padding(start = 4.dp).testTag(row.tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Image(painterResource(row.icon), contentDescription = null, modifier = Modifier.size(22.dp))
        Text(row.title, color = p.ink, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        row.detail?.let { Text(it, color = p.inkFaint, style = MaterialTheme.typography.bodySmall, maxLines = 1) }
    }
}

@Composable
private fun Heading(text: String) {
    Text(
        text,
        color = Nekko.palette.inkSoft,
        style = MaterialTheme.typography.titleSmall,
        modifier = Modifier.padding(top = 20.dp, bottom = 4.dp).semantics { heading() },
    )
}
