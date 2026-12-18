package com.nekko.android.ui.chat

import androidx.compose.foundation.layout.heightIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Uploads
import com.nekko.protocol.VoiceTask

/**
 * The file a Voice turn works on, by name: the newest one attached to the chat unless the person picked an earlier
 * one here, so a recording is not uploaded twice. Narrate reads a text or Markdown file (when no words are typed).
 * Only names are shown; the computer takes a name only when that file is in this chat's own attachments.
 */
@Composable
fun VoiceUploadChip(task: VoiceTask, attachedPaths: List<String>, chosen: String?, onChoose: (String?) -> Unit) {
    val files = Uploads.candidates(attachedPaths, task)
    if (files.isEmpty()) return
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    val current = chosen?.takeIf { it in files } ?: files.first()
    TextButton(onClick = { open = true }, modifier = Modifier.heightIn(min = 48.dp).testTag("voicechat.file")) {
        Text(stringResource(if (task == VoiceTask.NARRATE) R.string.voicechat_file_read else R.string.voicechat_file_use, current), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    DropdownMenu(open, { open = false }) {
        Text(stringResource(R.string.voicechat_file_pick), style = MaterialTheme.typography.labelSmall, color = p.inkFaint, modifier = Modifier.heightIn(min = 24.dp).let { it })
        files.forEachIndexed { i, name ->
            DropdownMenuItem(
                text = { Text(if (i == 0) stringResource(R.string.voicechat_file_newest, name) else name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                trailingIcon = if (name == current) ({ Icon(Icons.Outlined.Check, contentDescription = null, tint = p.accent) }) else null,
                onClick = { open = false; onChoose(if (i == 0) null else name) },
                modifier = Modifier.testTag("voicechat.file.$i"),
            )
        }
    }
}
