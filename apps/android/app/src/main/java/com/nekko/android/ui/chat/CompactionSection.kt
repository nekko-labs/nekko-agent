package com.nekko.android.ui.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Block
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date

@Composable
internal fun CompactionSection(event: Block.Compaction) {
    val p = Nekko.palette
    var open by rememberSaveable(event.id) { mutableStateOf(false) }
    val hasSummary = event.summary.isNotBlank()
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        Canvas(Modifier.fillMaxWidth().height(8.dp)) {
            val step = 6.dp.toPx()
            val ink = p.accent.copy(alpha = 0.6f)
            var point = Offset(0f, 1.5.dp.toPx())
            while (point.x < size.width) {
                val next = Offset(point.x + step, size.height - point.y)
                drawLine(ink, point, next, strokeWidth = 1.5.dp.toPx())
                point = next
            }
        }
        val disclosure = if (!hasSummary) Modifier else Modifier.clickable(role = Role.Button) { open = !open }
        Column(Modifier.fillMaxWidth().then(disclosure).padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val small = MaterialTheme.typography.bodySmall
            Text(stringResource(R.string.compaction_title), color = p.ink, style = MaterialTheme.typography.titleSmall)
            event.at?.let { Text(DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(it)), color = p.inkSoft, style = small) }
            event.count?.takeIf { it > 0 }?.let { Text(stringResource(R.string.compaction_count, it), color = p.inkSoft, style = small) }
            val before = event.before?.takeIf { it > 0 }
            val after = event.after?.takeIf { it > 0 }
            if (before != null || after != null) {
                val label = when {
                    before == null -> R.string.compaction_new
                    after == null -> R.string.compaction_previous
                    else -> R.string.compaction_context
                }
                val number = NumberFormat.getIntegerInstance()
                val text = stringResource(label, listOfNotNull(before, after).joinToString(" → ") { number.format(it) })
                Text(if (event.estimated) stringResource(R.string.compaction_estimate, text) else text, color = p.ink, style = small)
            }
            if (hasSummary) Text(stringResource(if (open) R.string.compaction_hide else R.string.compaction_show), color = p.accent, style = small)
        }
        if (open && hasSummary) MarkdownText(event.summary, color = p.inkSoft, modifier = Modifier.fillMaxWidth())
    }
}
