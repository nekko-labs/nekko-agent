package com.nekko.android.ui.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.chat.ChatEnvironment
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.WorkspaceFolder
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * "Choose the folder…" from an agent's question (`pickFolder`, #2415). A phone cannot browse the
 * computer's disk (`dir:list` is never allowed), so it offers the folders saved on the computer that
 * the chat does not have yet, and *Another folder…* for a typed path. [onAdded] gets the line the
 * agent reads, as the desktop's folder picker writes it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FolderPickerSheet(env: ChatEnvironment, onDismiss: () -> Unit, onAdded: (String) -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var folders by remember { mutableStateOf<List<WorkspaceFolder>?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var selected by remember { mutableStateOf<WorkspaceFolder?>(null) }
    var other by remember { mutableStateOf(false) }
    var path by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        try {
            val list = env.foldersToPick()
            folders = list
            // With nothing saved to offer, the typed path is the only way.
            if (list.isEmpty()) other = true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            loadError = e.message ?: resources.getString(R.string.chat_reach_failed)
            other = true
        }
    }

    fun add() {
        busy = true
        problem = null
        scope.launch {
            try {
                val chosen = selected
                onAdded(if (other || chosen == null) env.addTypedFolder(path) else env.addSavedFolder(chosen))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                problem = e.message ?: resources.getString(R.string.folders_add_failed)
            } finally {
                busy = false
            }
        }
    }

    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = p.paper, modifier = Modifier.testTag("chat.folders.sheet")) {
        Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                stringResource(R.string.folders_title), style = MaterialTheme.typography.titleMedium, color = p.ink,
                modifier = Modifier.semantics { heading() },
            )
            val shown = folders
            when {
                shown == null && loadError == null -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.accent) }
                loadError != null -> Text(loadError.orEmpty(), style = MaterialTheme.typography.bodySmall, color = p.danger)
                shown.isNullOrEmpty() -> Text(stringResource(R.string.folders_none), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                else -> LazyColumn(Modifier.fillMaxWidth().heightIn(max = 320.dp).testTag("chat.folders.list")) {
                    items(shown, key = { it.id }) { f ->
                        FolderRow(f.name, f.path, selected = !other && selected?.id == f.id, enabled = !busy) { selected = f; other = false }
                    }
                    item(key = "other") {
                        FolderRow(stringResource(R.string.folders_other), null, selected = other, enabled = !busy, tag = "chat.folders.other") { other = true }
                    }
                }
            }
            if (other) {
                OutlinedTextField(
                    value = path, onValueChange = { path = it }, singleLine = true, enabled = !busy,
                    label = { Text(stringResource(R.string.folders_path)) },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri),
                    modifier = Modifier.fillMaxWidth().testTag("chat.folders.path"),
                )
            }
            problem?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.testTag("chat.folders.problem")) }
            Button(
                onClick = ::add,
                enabled = !busy && (if (other) path.isNotBlank() else selected != null),
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("chat.folders.add"),
            ) { Text(stringResource(if (busy) R.string.repos_adding else R.string.folders_add)) }
            Box(Modifier.size(16.dp))
        }
    }
}

@Composable
private fun FolderRow(name: String, path: String?, selected: Boolean, enabled: Boolean, tag: String = "chat.folders.row", onPick: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(enabled = enabled, onClick = onPick).padding(vertical = 8.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        RadioButton(selected = selected, onClick = null, enabled = enabled)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(name, style = MaterialTheme.typography.bodyLarge, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!path.isNullOrBlank()) Text(path, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 2, overflow = TextOverflow.MiddleEllipsis)
        }
    }
}
