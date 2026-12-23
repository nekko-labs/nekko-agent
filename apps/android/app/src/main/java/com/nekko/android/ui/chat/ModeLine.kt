package com.nekko.android.ui.chat

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.AltRoute
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Code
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
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.nekko.android.R
import com.nekko.protocol.Effort
import com.nekko.protocol.LimitLine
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
 * The row on the shelf under a chat's box, the same as the desktop's and the iPhone's (#5418): the configuration, the
 * model over its effort and usage bars, and how much context is used. It stays enabled while a reply runs: a change
 * is saved to the chat at once and the line shows it.
 */
@Composable
internal fun ModeLine(
    state: ModeState?,
    /** The chat's Approvals level, for a configuration with no glyph of its own. */
    approvals: ChatMode,
    model: ModelChipState,
    modeOpen: Boolean,
    modelOpen: Boolean,
    enabled: Boolean,
    onMode: () -> Unit,
    onModel: () -> Unit,
    modifier: Modifier = Modifier,
    context: (@Composable () -> Unit)? = null,
) {
    ShelfRow(modifier.testTag(ModeLineTags.LINE), end = context) {
        ConfigurationChip(
            state?.named?.icon?.let(::savedModeGlyph), approvals, modeLineName(state), state?.let { SavedModesIcons.of(it) }.orEmpty(),
            onMode, Modifier.testTag(ModeLineTags.MODE), open = modeOpen, enabled = enabled,
        )
        ModelChip(model.name, model.levels, model.effort, model.usage, onModel, Modifier.testTag(ModeLineTags.MODEL), model.provider, open = modelOpen, enabled = enabled)
    }
}

/** What the model chip shows: the model's name, its effort levels and the account's tightest limit. */
internal class ModelChipState(val name: String?, val levels: List<Effort> = emptyList(), val effort: Effort? = null, val usage: LimitLine? = null, val provider: String? = null)

/** The icons the line draws for a chat's current options. */
internal object SavedModesIcons {
    fun of(state: ModeState): List<SavedModeSummaryPart> =
        com.nekko.protocol.SavedModes.iconParts(state.current).filter { summaryPartGlyph(it) != null }.take(4)
}
