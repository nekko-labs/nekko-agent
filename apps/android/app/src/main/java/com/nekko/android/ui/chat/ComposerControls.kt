package com.nekko.android.ui.chat

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.GraphicEq
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Videocam
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.nekko.android.R
import com.nekko.android.ui.components.PermissionIcon
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Effort
import com.nekko.protocol.LimitLine
import com.nekko.protocol.NewChatKind
import com.nekko.protocol.PcSettings.ChatMode
import com.nekko.protocol.SavedModeSummaryPart
import kotlin.math.roundToInt

/**
 * A bar item as a chip (docs/design-system.md, Composer bar items): a 32dp tonal pill (surface2 at 60%) with
 * no outline (the plain surface on the light shelf), set on the panel by a soft 1dp contact shadow, with a 48dp touch target around it. `open` is its
 * pressed state (its menu is showing): an accent ring and wash.
 * Put it before `clickable` and the padding, so the ripple and the shadow follow the pill.
 */
@Composable
fun Modifier.liftedChip(open: Boolean = false): Modifier {
    val p = Nekko.palette
    val base = this.minimumInteractiveComponentSize().height(32.dp)
    val fill = if (LocalInShelf.current && p.paper.luminance() > 0.5f) p.surface else p.surface2.copy(alpha = 0.6f)
    if (open) return base.background(p.accentSoft, CircleShape).border(1.dp, p.accent, CircleShape)
    return base.drawWithContent {
        val r = CornerRadius(size.height / 2)
        val pill = Path().apply { addRoundRect(RoundRect(0f, 0f, size.width, size.height, r)) }
        // The shadow is cut away under the pill, so it doesn't darken the see-through fill
        // (the platform's elevation shadow would).
        clipPath(pill, ClipOp.Difference) {
            drawIntoCanvas { canvas ->
                val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
                paint.setShadowLayer(1.dp.toPx(), 0f, 1.dp.toPx(), p.chipContact.toArgb())
                canvas.nativeCanvas.drawRoundRect(0f, 0f, size.width, size.height, r.x, r.y, paint)
            }
        }
        drawPath(pill, fill)
        drawContent()
    }
}

/** The down caret that says a lifted chip opens something. */
@Composable
fun ChipCaret() {
    Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = Nekko.palette.inkFaint, modifier = Modifier.size(14.dp))
}

/** Set on the shelf under the message box, whose light ground a chip is a tone above. */
private val LocalInShelf = staticCompositionLocalOf { false }

/** A thin bar that fills from the left; the track alone without a [fraction]. */
@Composable
fun ThinBar(fraction: Float?, tint: Color, height: Dp, modifier: Modifier = Modifier) {
    val track = Nekko.palette.inkFaint.copy(alpha = 0.2f)
    val fill by animateFloatAsState((fraction ?: 0f).coerceIn(0f, 1f), tween(if (rememberReduceMotion()) 0 else 250), label = "thinBar")
    Canvas(modifier.height(height).clearAndSetSemantics {}) {
        val r = CornerRadius(size.height / 2)
        drawRoundRect(track, cornerRadius = r)
        if (fill > 0f) drawRoundRect(tint, size = Size(size.width * fill, size.height), cornerRadius = r)
    }
}

/** A usage limit's colour: plenty left, close to it, reached. */
@Composable
fun limitTone(level: LimitLine.Level): Color = when (level) {
    LimitLine.Level.QUIET -> Nekko.palette.success
    LimitLine.Level.NEAR -> Nekko.palette.warning
    LimitLine.Level.REACHED -> Nekko.palette.danger
}

/**
 * The model on the message box, in a chat and in New chat (#5568, #5571): its name over two thin bars, effort in
 * steps, then how much of its account's tightest usage limit is spent. Simple may hide the name or the effort.
 */
@Composable
fun ModelChip(
    name: String?,
    levels: List<Effort>,
    effort: Effort?,
    usage: LimitLine?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    provider: String? = null,
    open: Boolean = false,
    enabled: Boolean = true,
) {
    val p = Nekko.palette
    val simple = LocalSimple.current
    // With no model yet the picker stays on offer, whatever Simple hides.
    val showModel = simple.shown("model") || name == null
    val showEffort = simple.shown("effort") && levels.isNotEmpty()
    if (!showModel && !showEffort) return
    val level = effort?.let(levels::indexOf)?.takeIf { it >= 0 }
    val count = if (showEffort) levels.size else 0
    val shown = name ?: stringResource(R.string.model_choose)
    val label = if (!showModel) stringResource(R.string.effort_section) else listOfNotNull(shown, provider.takeIf { name != null }).joinToString(" \u00b7 ")
    val state = listOfNotNull(
        if (showEffort) level?.let { effortLabel(levels[it]) } ?: stringResource(R.string.effort_computer_default) else null,
        usage?.let { stringResource(R.string.limit_spoken, it.shortLabel, it.percent) },
    ).joinToString(", ")
    Row(
        modifier
            .liftedChip(open)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp)
            .then(if (showModel) Modifier.modelBars(level, count, usage) else Modifier)
            .semantics(mergeDescendants = true) {
                contentDescription = label
                stateDescription = state
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (showModel) {
            Text(
                shown, style = Nekko.chip, color = if (!enabled || name == null) p.inkFaint else p.ink,
                maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.widthIn(max = 200.dp),
            )
        } else {
            Box(Modifier.width(28.dp).height(32.dp).modelBars(level, count, usage, fromCentre = (-2.5).dp))
        }
        ChipCaret()
    }
}

/**
 * The Configurations chip's face, in a chat and in New chat: the configuration's glyph (the Approvals level's when it
 * has none), its name, and in Advanced an icon for each option that sets it apart.
 */
@Composable
fun ConfigurationChip(
    icon: ImageVector?,
    approvals: ChatMode,
    name: String,
    parts: List<SavedModeSummaryPart>,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    open: Boolean = false,
    enabled: Boolean = true,
) {
    val p = Nekko.palette
    val label = stringResource(R.string.media_configurations)
    Row(
        modifier
            .liftedChip(open)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp)
            .semantics(mergeDescendants = true) {
                contentDescription = label
                stateDescription = (listOf(name) + parts.map { it.label }).joinToString(", ")
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = p.accent, modifier = Modifier.size(15.dp)) else PermissionIcon(approvals)
        // A long name gives way: the model beside it, with its bars, matters more.
        Text(name, style = Nekko.chip, color = if (enabled) p.ink else p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 112.dp))
        if (LocalSimple.current.expert) parts.forEach { part ->
            summaryPartGlyph(part)?.let { Icon(it, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(13.dp)) }
        }
        ChipCaret()
    }
}

private val NewChatKind.title: Int get() = when (this) {
    NewChatKind.AGENT -> R.string.chat_mode_chat
    NewChatKind.PHOTO -> R.string.chat_kind_photo
    NewChatKind.VIDEO -> R.string.chat_kind_video
    NewChatKind.VOICE -> R.string.voicechat_kind
}

private val NewChatKind.detail: Int get() = when (this) {
    NewChatKind.AGENT -> R.string.chat_mode_chat_detail
    NewChatKind.PHOTO -> R.string.chat_mode_photo_detail
    NewChatKind.VIDEO -> R.string.chat_mode_video_detail
    NewChatKind.VOICE -> R.string.chat_mode_voice_detail
}

@Composable
private fun NewChatKind.icon(): Painter = when (this) {
    NewChatKind.AGENT -> painterResource(R.drawable.composer_chat)
    NewChatKind.PHOTO -> painterResource(R.drawable.composer_photo)
    NewChatKind.VIDEO -> rememberVectorPainter(Icons.Outlined.Videocam)
    NewChatKind.VOICE -> rememberVectorPainter(Icons.Outlined.GraphicEq)
}

/** What the box makes, after **+** (the desktop's mode picker): Chat, Photo, Video or Voice. [scope] starts its test tags. */
@Composable
fun ComposerModeChip(kind: NewChatKind, scope: String, enabled: Boolean = true, choose: (NewChatKind) -> Unit) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    val label = stringResource(R.string.chat_mode_label)
    val name = stringResource(kind.title)
    Box {
        Row(
            Modifier
                .liftedChip(open)
                .clip(CircleShape)
                .clickable(enabled = enabled, role = Role.Button) { open = true }
                .padding(horizontal = 10.dp)
                .testTag("$scope.mode")
                .semantics(mergeDescendants = true) {
                    contentDescription = label
                    stateDescription = name
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Icon(kind.icon(), contentDescription = null, tint = if (enabled) p.accent else p.inkFaint, modifier = Modifier.size(15.dp))
            Text(name, style = Nekko.chip, color = if (enabled) p.ink else p.inkFaint, maxLines = 1)
            ChipCaret()
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.surface, shape = RoundedCornerShape(14.dp)) {
            NewChatKind.entries.forEach { k ->
                val on = k == kind
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(stringResource(k.title), color = if (on) p.accent else p.ink)
                            Text(stringResource(k.detail), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                        }
                    },
                    leadingIcon = { Icon(k.icon(), contentDescription = null, tint = if (on) p.accent else p.inkSoft, modifier = Modifier.size(20.dp)) },
                    trailingIcon = if (on) ({ Icon(Icons.Outlined.Check, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp)) }) else null,
                    onClick = { open = false; if (!on) choose(k) },
                    modifier = Modifier.semantics { selected = on }.testTag("$scope.kind.${k.wire}"),
                )
            }
        }
    }
}

/** How far the shelf is tucked behind the box: the box's corner, so its ground shows in the curve. */
private val SHELF_TUCK = 20.dp

/**
 * The row under the message box, on a shelf a tone below it (the desktop's `.composer-drawer`): narrower than the box
 * and starting behind its bottom edge. [p] is New chat's morph: at 0 the shelf is up behind the slim bar.
 */
@Composable
fun ComposerShelf(modifier: Modifier = Modifier, p: () -> Float = { 1f }, content: @Composable () -> Unit) {
    val pal = Nekko.palette
    val dark = pal.paper.luminance() < 0.5f
    val shape = RoundedCornerShape(bottomStart = 20.dp, bottomEnd = 20.dp)
    Box(
        modifier
            .zIndex(-1f)
            .layout { m, c ->
                val placed = m.measure(c)
                val h = ((placed.height - SHELF_TUCK.roundToPx()) * p().coerceIn(0f, 1f)).roundToInt().coerceAtLeast(0)
                layout(placed.width, h) { placed.place(0, h - placed.height) }
            }
            .padding(horizontal = 12.dp)
            .fillMaxWidth()
            .background(if (dark) pal.surface.copy(alpha = 0.55f).compositeOver(pal.paper) else pal.surface2, shape)
            .border(1.dp, pal.line, shape)
            .padding(top = SHELF_TUCK)
            .testTag("composer.shelf"),
    ) { CompositionLocalProvider(LocalInShelf provides true) { content() } }
}

/** The shelf's row: chips with whole names in a line that scrolls when they don't fit, and what stays at its [end]. */
@Composable
fun ShelfRow(modifier: Modifier = Modifier, end: (@Composable () -> Unit)? = null, chips: @Composable RowScope.() -> Unit) {
    Row(modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier
                .weight(1f)
                // Fades out at its end, so a cut chip reads as more to scroll to.
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                .drawWithContent {
                    drawContent()
                    val fade = 12.dp.toPx()
                    drawRect(Brush.horizontalGradient(listOf(Color.Black, Color.Transparent), size.width - fade, size.width), Offset(size.width - fade, 0f), Size(fade, size.height), blendMode = BlendMode.DstIn)
                }
                .horizontalScroll(rememberScrollState())
                .padding(end = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            content = chips,
        )
        end?.invoke()
    }
}
