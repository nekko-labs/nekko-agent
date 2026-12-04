package com.nekko.android.ui.chat

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
                .heightIn(min = 48.dp)
                .clip(CircleShape)
                .clickable(role = Role.Button) { open = true }
                .padding(horizontal = 6.dp)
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
fun ComposerAsksChip(mode: ChatMode, enabled: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, compact: Boolean = false) {
    val p = Nekko.palette
    val name = stringResource(asksTitleRes(mode))
    val label = stringResource(R.string.simple_hint_asks)
    Row(
        modifier
            .heightIn(min = 48.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = if (compact) 10.dp else 6.dp)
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
    }
}
