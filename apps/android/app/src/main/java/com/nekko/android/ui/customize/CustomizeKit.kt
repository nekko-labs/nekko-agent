package com.nekko.android.ui.customize

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nekko.android.ui.theme.Nekko

/** The page's edge. Rows that react to a touch start at [ROW_EDGE], so their text is on it too. */
internal val EDGE = 20.dp
internal val ROW_EDGE = 8.dp

/** A section of Customize: its name, an optional control beside it, and what it does in a line. */
@Composable
internal fun Section(title: String, help: String? = null, modifier: Modifier = Modifier, trailing: @Composable RowScope.() -> Unit = {}, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth()) {
        Row(Modifier.padding(horizontal = EDGE).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                title, color = Nekko.palette.ink, fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
            trailing()
        }
        help?.let { Quiet(it, Modifier.padding(horizontal = EDGE)) }
        content()
    }
}

@Composable
internal fun Quiet(text: String, modifier: Modifier = Modifier) =
    Text(text, style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp), color = Nekko.palette.inkSoft, modifier = modifier)

/** What the person asked, at the right, in the accent's tint. */
@Composable
internal fun Ask(text: String, style: TextStyle, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth(), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.End) {
        Text(
            text, style = style, color = Nekko.palette.ink,
            modifier = Modifier.weight(1f, fill = false).widthIn(max = 420.dp).padding(start = 40.dp)
                .background(Nekko.palette.accentSoft, RoundedCornerShape(20.dp)).padding(horizontal = 14.dp, vertical = 9.dp),
        )
    }
}

/** Material's segmented buttons, the picked one in the accent. No check: three labels need the width. */
@Composable
internal fun <T> Choices(label: String, options: List<Pair<T, String>>, selected: T, tag: (T) -> String, modifier: Modifier = Modifier, onPick: (T) -> Unit) {
    val p = Nekko.palette
    val colors = SegmentedButtonDefaults.colors(
        activeContainerColor = p.accentSoft, activeContentColor = p.accent, activeBorderColor = p.inkFaint,
        inactiveContainerColor = p.paper, inactiveContentColor = p.inkSoft, inactiveBorderColor = p.inkFaint,
    )
    SingleChoiceSegmentedButtonRow(modifier.fillMaxWidth().height(IntrinsicSize.Min).semantics { contentDescription = label }) {
        options.forEachIndexed { i, (value, name) ->
            SegmentedButton(
                selected = value == selected,
                onClick = { if (value != selected) onPick(value) },
                shape = SegmentedButtonDefaults.itemShape(i, options.size),
                colors = colors,
                icon = {},
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
                modifier = Modifier.fillMaxHeight().heightIn(min = 48.dp).testTag(tag(value)),
            ) { Text(name, style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center, maxLines = 2) }
        }
    }
}
