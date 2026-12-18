package com.nekko.android.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.AltRoute
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Laptop
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.PublicOff
import androidx.compose.material.icons.outlined.RemoveModerator
import androidx.compose.material.icons.outlined.Rule
import androidx.compose.material.icons.outlined.School
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.ViewInAr
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ModeState
import com.nekko.protocol.PcSettings.ChatMode
import com.nekko.protocol.SavedModeSummaryPart

/** Test tags for the mode line and its pieces. */
object ModeLineTags {
    const val LINE = "composer.modeLine"
    const val MODE = "composer.modeLine.mode"
    const val MODEL = ModeTags.MODEL_EFFORT
    const val FOLDER = "composer.folder"
    const val SHEET = "mode.sheet"
}

/** The glyph a saved mode wears, by the computer's icon name (`SavedModeIcon`); Custom wears the sparkle. */
fun savedModeGlyph(icon: String?): ImageVector = when (icon) {
    "bolt" -> Icons.Outlined.Bolt
    "dial" -> Icons.Outlined.Speed
    "incognito" -> Icons.Outlined.VisibilityOff
    "box" -> Icons.Outlined.ViewInAr
    "cap" -> Icons.Outlined.School
    "shield" -> Icons.Outlined.Shield
    "globe-off" -> Icons.Outlined.PublicOff
    "cloud" -> Icons.Outlined.Cloud
    "route" -> Icons.Outlined.AltRoute
    "laptop" -> Icons.Outlined.Laptop
    else -> Icons.Outlined.AutoAwesome
}

/** The small icon for one option that differs from the baseline (the desktop's `summaryPartIcon`). */
fun summaryPartGlyph(part: SavedModeSummaryPart): ImageVector? = when (part.key) {
    "where" -> if (part.value == "sandbox") Icons.Outlined.ViewInAr else Icons.Outlined.AccountTree
    "models" -> when (part.value) { "cloud" -> Icons.Outlined.Cloud; "fusion" -> Icons.Outlined.AltRoute; else -> Icons.Outlined.Laptop }
    "approvals" -> if (part.value == ChatMode.YOLO.wire) Icons.Outlined.RemoveModerator else Icons.Outlined.Shield
    "offline" -> Icons.Outlined.CloudOff
    "incognito" -> Icons.Outlined.VisibilityOff
    "effort" -> Icons.Outlined.Speed
    "memory" -> Icons.Outlined.Psychology
    "guidance" -> Icons.Outlined.Rule
    "code" -> Icons.Outlined.Code
    else -> null
}

/** The mode line's name: the saved mode, "Name (edited)", or Custom. */
@Composable
fun modeLineName(state: ModeState?): String {
    val active = state?.active
    val edited = state?.edited
    return when {
        active != null -> active.name
        edited != null -> stringResource(R.string.mode_line_edited, edited.name)
        else -> stringResource(R.string.mode_line_custom)
    }
}

/**
 * The message box's second row (design v3, option 1a): quiet text inside the panel, no chips. The mode's name with
 * a small icon for each option that differs from the baseline, then "Model · Effort", then the context ring at
 * the end. Each piece has a 48dp touch target and shows an accent wash only while its sheet is open. It stays
 * enabled while a reply runs: a change is saved to the chat at once and the line shows it.
 */
@Composable
internal fun ModeLine(
    state: ModeState?,
    modelName: String?,
    effortText: String?,
    modeOpen: Boolean,
    modelOpen: Boolean,
    enabled: Boolean,
    onMode: () -> Unit,
    onModel: () -> Unit,
    modifier: Modifier = Modifier,
    ring: (@Composable () -> Unit)? = null,
) {
    val p = Nekko.palette
    val name = modeLineName(state)
    val parts = state?.let { SavedModesIcons.of(it) }.orEmpty()
    val modeLabel = stringResource(R.string.mode_line_mode)
    val modelLabel = stringResource(R.string.mode_line_model_effort)
    val modelText = listOfNotNull(modelName ?: stringResource(R.string.model_choose), effortText).joinToString(" · ")
    Row(modifier.fillMaxWidth().testTag(ModeLineTags.LINE), verticalAlignment = Alignment.CenterVertically) {
      Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
        LinePiece(
            open = modeOpen, enabled = enabled, onClick = onMode,
            modifier = Modifier.weight(1f, fill = false).testTag(ModeLineTags.MODE).semantics(mergeDescendants = true) {
                contentDescription = modeLabel
                stateDescription = listOf(name).plus(parts.map { it.label }).joinToString(", ")
            },
        ) { ink ->
            Icon(savedModeGlyph(state?.named?.icon), contentDescription = null, tint = if (modeOpen) p.accent else p.inkFaint, modifier = Modifier.size(15.dp))
            Text(name, style = Nekko.chip, color = if (modeOpen) p.accent else if (enabled) p.ink else p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            if (parts.isNotEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
                parts.forEach { part -> summaryPartGlyph(part)?.let { Icon(it, contentDescription = null, tint = ink, modifier = Modifier.size(13.dp)) } }
            }
            Caret(ink)
        }
        Text("·", style = Nekko.chip, color = p.inkFaint, modifier = Modifier.padding(horizontal = 1.dp))
        LinePiece(
            open = modelOpen, enabled = enabled, onClick = onModel,
            modifier = Modifier.weight(1f, fill = false).testTag(ModeLineTags.MODEL).semantics(mergeDescendants = true) {
                contentDescription = modelLabel
                stateDescription = modelText
            },
        ) { ink ->
            Text(modelText, style = Nekko.chip, color = if (modelOpen) p.accent else if (enabled) p.inkSoft else p.inkFaint, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f, fill = false))
            Caret(ink)
        }
      }
        ring?.invoke()
    }
}

/** The icons the line draws for a chat's current options. */
internal object SavedModesIcons {
    fun of(state: ModeState): List<SavedModeSummaryPart> =
        com.nekko.protocol.SavedModes.iconParts(state.current).filter { summaryPartGlyph(it) != null }.take(4)
}

@Composable
private fun Caret(tint: Color) {
    Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = tint, modifier = Modifier.size(12.dp))
}

/** One piece of the line: a 48dp target around a 30dp pill that is washed in the accent only while its sheet is open. */
@Composable
private fun LinePiece(
    open: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable RowScope.(ink: Color) -> Unit,
) {
    val p = Nekko.palette
    val ink = if (open) p.accent else p.inkFaint
    Box(
        modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(24.dp)).clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.height(30.dp).background(if (open) p.accentSoft else Color.Transparent, RoundedCornerShape(15.dp)).padding(horizontal = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) { content(ink) }
    }
}
