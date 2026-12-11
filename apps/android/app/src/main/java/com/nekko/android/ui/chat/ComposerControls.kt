package com.nekko.android.ui.chat

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.components.PermissionIcon
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.PcSettings.ChatMode

/**
 * A bar item as a lifted chip (docs/design-system.md, Composer bar items): a 32dp pill with no outline and
 * no fill, raised off the panel by a contact shadow, an ambient shadow and a faint top highlight, with
 * a 48dp touch target around it. `open` is its pressed state (its menu is showing): an accent ring and wash.
 * Put it before `clickable` and the padding, so the ripple and the shadow follow the pill.
 */
@Composable
fun Modifier.liftedChip(open: Boolean = false): Modifier {
    val p = Nekko.palette
    val base = this.minimumInteractiveComponentSize().height(32.dp)
    if (open) return base.background(p.accentSoft, CircleShape).border(1.dp, p.accent, CircleShape)
    return base.drawWithContent {
        val r = CornerRadius(size.height / 2)
        val lift = 1.dp.toPx()
        val pill = Path().apply { addRoundRect(RoundRect(0f, 0f, size.width, size.height, r)) }
        // Only the shadows show: they are drawn from the pill and cut away under it, so the chip has no fill
        // (the platform's elevation shadow would show through a see-through pill as a grey fill).
        clipPath(pill, ClipOp.Difference) {
            drawIntoCanvas { canvas ->
                val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
                for ((blur, dy, color) in listOf(Triple(0.5.dp, 1.dp, p.chipContact), Triple(4.dp, 3.dp, p.chipAmbient))) {
                    paint.setShadowLayer(blur.toPx(), 0f, dy.toPx(), color.toArgb())
                    canvas.nativeCanvas.drawRoundRect(0f, 0f, size.width, size.height, r.x, r.y, paint)
                }
            }
        }
        // The 1dp highlight along the top edge, inside the pill.
        val lower = Path().apply { addRoundRect(RoundRect(0f, lift, size.width, size.height + lift, r)) }
        clipPath(pill) { clipPath(lower, ClipOp.Difference) { drawRect(p.chipHighlight) } }
        drawContent()
    }
}

/** The down caret that says a lifted chip opens something. */
@Composable
fun ChipCaret() {
    Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = Nekko.palette.inkFaint, modifier = Modifier.size(14.dp))
}

/**
 * The chat's folder after **+**, where the desktop composer has its folder picker (#2448).
 * A phone can't change a chat's folder, so its menu opens the chat's files.
 */
@Composable
fun ComposerFolderChip(name: String, enabled: Boolean, onOpenFiles: () -> Unit, modifier: Modifier = Modifier, compact: Boolean = false) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    val label = stringResource(R.string.chats_folder)
    Box(modifier) {
        Row(
            Modifier
                .liftedChip(open)
                .clip(CircleShape)
                .clickable(role = Role.Button) { open = true }
                .padding(horizontal = 10.dp)
                .testTag("composer.folder")
                .semantics(mergeDescendants = true) {
                    contentDescription = label
                    stateDescription = name
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(painterResource(R.drawable.composer_folder), contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp))
            // The name gives way (ellipsizes) before anything else on the row does; in a narrow row it is shorter still.
            Text(name, style = MaterialTheme.typography.labelLarge, color = p.ink, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.widthIn(max = if (compact) 88.dp else 140.dp))
            ChipCaret()
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.surface) {
            Text(name, style = MaterialTheme.typography.labelMedium, color = p.inkSoft, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            DropdownMenuItem(
                text = { Text(stringResource(R.string.chats_files), color = if (enabled) p.ink else p.inkFaint) },
                leadingIcon = { Icon(painterResource(R.drawable.composer_folder), contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp)) },
                enabled = enabled,
                onClick = { open = false; onOpenFiles() },
                modifier = Modifier.testTag("composer.files"),
            )
        }
    }
}

/**
 * The chat's tool policy as a chip after the folder, the desktop composer's mode control: its
 * icon and name. The same in Simple and Expert, in New chat and in a chat.
 */
@Composable
fun ComposerAsksChip(mode: ChatMode, enabled: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, compact: Boolean = false, open: Boolean = false) {
    val p = Nekko.palette
    val name = stringResource(asksTitleRes(mode))
    val label = stringResource(R.string.simple_hint_asks)
    Row(
        modifier
            .liftedChip(open)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp)
            .testTag("chat.asksFirst")
            .semantics(mergeDescendants = true) {
                contentDescription = label
                stateDescription = name
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        PermissionIcon(mode)
        // A narrow row keeps the icon alone; the name stays in the description for TalkBack.
        if (!compact) Text(name, style = MaterialTheme.typography.labelLarge, color = if (enabled) p.ink else p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 140.dp))
        if (!compact) ChipCaret()
    }
}
