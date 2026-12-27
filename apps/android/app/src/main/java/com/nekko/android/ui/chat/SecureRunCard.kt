package com.nekko.android.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.InsertDriveFile
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.TextFields
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.SecureRun
import com.nekko.protocol.SecureRun.Kind
import com.nekko.protocol.SecureRun.Outcome

/** What the person said after this reply. The transcript provides it for a finished reply; without it a `secure-run` block stays code. */
val LocalSecureRunReplies = compositionLocalOf<List<String>?> { null }

/**
 * A reply's `secure-run` block on the phone (spec/chat/secure-run-card.md): what one command needs and how it ended.
 * There is nothing to type or run here, because the values never leave the computer the chat runs on.
 */
@Composable
internal fun SecureRunCard(run: SecureRun, said: List<String>) {
    val p = Nekko.palette
    val outcome = run.outcome(said)
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(if (outcome == null) p.attentionSoft else p.surface2).padding(16.dp).testTag("secureRun"),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val (icon, tint) = when (outcome) {
                null -> Icons.Outlined.Lock to p.inkSoft
                Outcome.Worked -> Icons.Outlined.Check to p.success
                is Outcome.Failed -> Icons.Outlined.Close to p.danger
                Outcome.Skipped, Outcome.Stopped -> Icons.Outlined.Close to p.inkFaint
            }
            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.padding(top = 3.dp).size(18.dp))
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(run.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold, color = p.ink, modifier = Modifier.semantics { heading() })
                if (outcome != null) Text(words(outcome), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.testTag("secureRun.outcome"))
            }
        }
        if (outcome == null) Request(run)
    }
}

@Composable
private fun Request(run: SecureRun) {
    val p = Nekko.palette
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        run.asks.forEach { ask ->
            Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val icon = when (ask.kind) {
                    Kind.FILE -> Icons.AutoMirrored.Outlined.InsertDriveFile
                    Kind.SECRET, Kind.HYPERGATE -> Icons.Outlined.Key
                    Kind.TEXT -> Icons.Outlined.TextFields
                }
                Icon(icon, contentDescription = null, tint = p.inkSoft, modifier = Modifier.padding(top = 1.dp).size(18.dp))
                Text(
                    if (ask.kind == Kind.HYPERGATE) stringResource(R.string.chat_secure_run_hypergate, ask.label) else ask.label,
                    style = MaterialTheme.typography.bodyMedium, color = p.ink,
                )
            }
        }
    }
    Text(
        buildAnnotatedString {
            run.parts.forEach { part -> if (part.blank) withStyle(SpanStyle(color = p.accent)) { append(part.text) } else append(part.text) }
        },
        style = Nekko.mono, color = p.ink,
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.paper).padding(12.dp).testTag("secureRun.command"),
    )
    Text(stringResource(R.string.chat_secure_run_notice), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.testTag("secureRun.notice"))
}

@Composable
private fun words(outcome: Outcome): String = when (outcome) {
    Outcome.Worked -> stringResource(R.string.chat_secure_run_worked)
    is Outcome.Failed -> outcome.code?.let { stringResource(R.string.chat_secure_run_failed_code, it) } ?: stringResource(R.string.chat_secure_run_failed)
    Outcome.Skipped -> stringResource(R.string.chat_secure_run_skipped)
    Outcome.Stopped -> stringResource(R.string.chat_secure_run_stopped)
}
