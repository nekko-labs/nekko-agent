package com.nekko.android.ui.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.security.YoloWarning
import com.nekko.android.ui.security.YoloWarningDialog
import com.nekko.android.ui.security.skipsYoloWarning
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.PcSettings.ChatMode
import com.nekko.protocol.SavedMode

/**
 * New chat's Configurations sheet (#5567, #5569): where the chat runs, its Approvals and, in Advanced, the saved
 * configuration it starts in. The chat does not exist yet, so nothing is saved or renamed here; its other settings are
 * the configuration's.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun NewChatConfigurationsSheet(
    configurations: List<SavedMode>,
    /** The one the chat starts in; null with none starred or picked. */
    current: SavedMode?,
    /** The computer's own start for new chats. */
    starredId: String?,
    approvals: ChatMode,
    onPick: (SavedMode) -> Unit,
    onApprovals: (ChatMode) -> Unit,
    onDismiss: () -> Unit,
    /** The computer and folder rows ([PlaceRow]), which New chat owns. */
    place: @Composable () -> Unit,
) {
    val p = Nekko.palette
    val simple = LocalSimple.current
    val skipWarning = skipsYoloWarning()
    // What turning on No restrictions goes on to do, while its warning shows.
    var afterWarning by remember { mutableStateOf<(() -> Unit)?>(null) }
    fun raise(to: ChatMode, then: () -> Unit) {
        if (YoloWarning.needed(approvals, to, skipWarning)) afterWarning = then else then()
    }
    val pickApprovals: (ChatMode) -> Unit = { m -> raise(m) { onApprovals(m) } }
    val sandboxed = current?.options?.executionMode == "sandbox"
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(bottom = 12.dp).testTag("newChat.configurationsSheet")) {
            ViewSwitch(simple.expert, simple.setExpert, Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp))
            if (simple.expert && configurations.isNotEmpty()) FlowRow(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                configurations.forEach { c ->
                    ConfigurationPill(ModePill(c, if (c.id == current?.id) PillStyle.ACTIVE else PillStyle.PLAIN, c.id == starredId), "newChat.configuration.${c.id}") {
                        raise(c.options.mode) { onPick(c) }
                    }
                }
            }
            Section(stringResource(R.string.configurations_where))
            place()
            if (sandboxed) Text(stringResource(R.string.mode_sheet_needs_computer), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
            if (simple.shown("asks")) {
                Section(stringResource(R.string.mode_sheet_approvals))
                if (simple.expert) ApprovalSegments(approvals, locked = false, enabled = true, pickApprovals)
                else ApprovalRows(approvals, locked = false, enabled = true, pickApprovals)
            }
        }
    }
    afterWarning?.let { go -> YoloWarningDialog(onKeepAsking = { afterWarning = null }, onTurnOn = { afterWarning = null; go() }) }
}

/** A row of the sheet whose value is a menu: the computer, the folder. */
@Composable
internal fun PlaceRow(icon: @Composable () -> Unit, title: String, value: String, tag: String, menu: @Composable (close: () -> Unit) -> Unit) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button) { open = true }.heightIn(min = 52.dp).padding(horizontal = 20.dp).semantics(mergeDescendants = true) {}.testTag(tag),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) { icon() }
            Text(title, style = MaterialTheme.typography.bodyLarge, color = p.ink)
            Text(value, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, textAlign = TextAlign.End, modifier = Modifier.weight(1f))
            Icon(Icons.Outlined.UnfoldMore, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(18.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.surface, shape = RoundedCornerShape(14.dp)) { menu { open = false } }
    }
}
