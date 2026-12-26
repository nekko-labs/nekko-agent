package com.nekko.android.ui.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.StarBorder
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.chat.ChatEnvironment
import com.nekko.android.chat.ChatUi
import com.nekko.android.chat.RepoOutcome
import com.nekko.android.data.ComputersState
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ChatFolders
import com.nekko.protocol.RelayState
import com.nekko.protocol.WorkspaceFolder
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** The most folders Configurations names before it says how many more, as on the desktop. */
private const val SHOWN = 4

/** A folder or repository in one glyph: its provider's mark, or a folder. */
@Composable
private fun FolderMark(folder: WorkspaceFolder) {
    val p = Nekko.palette
    Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
        when (folder.repo?.provider) {
            // GitHub's mark is one colour, so it takes the ink; GitLab keeps its own.
            "github" -> androidx.compose.foundation.Image(painterResource(R.drawable.connector_github), "GitHub", Modifier.size(18.dp), colorFilter = ColorFilter.tint(p.ink))
            "gitlab" -> androidx.compose.foundation.Image(painterResource(R.drawable.connector_gitlab), "GitLab", Modifier.size(18.dp))
            else -> Icon(Icons.Outlined.Folder, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
        }
    }
}

/** A folder's name with [main] beside it, and its path under it in the sheet. */
@Composable
private fun FolderName(folder: WorkspaceFolder, main: Boolean, path: Boolean, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    Column(modifier) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(folder.label, style = MaterialTheme.typography.bodyLarge, color = p.ink, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f, fill = false))
            if (main) Text(stringResource(R.string.folders_main), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 1)
        }
        if (path && !folder.path.isNullOrBlank()) Text(folder.path.orEmpty(), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
    }
}

@Composable
private fun RemoveFolder(name: String, enabled: Boolean, tag: String, onClick: () -> Unit) {
    val label = stringResource(R.string.folders_remove, name)
    IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.size(48.dp).semantics { contentDescription = label }.testTag(tag)) {
        Icon(Icons.Outlined.Close, contentDescription = null, tint = Nekko.palette.inkSoft, modifier = Modifier.size(18.dp))
    }
}

/** Whether [id] can leave the chat from here: a started chat's main folder can't, and nothing can while a reply runs. */
private fun ModeSheetActions.canRemove(chat: ChatUi, id: String) = !chat.running && (makeMain != null || id != chat.workspaceId)

/**
 * Configurations' Folders row and, under it, what the chat has: each folder and repository by name, main one first, with
 * a way out (#5860). The desktop panel's list at a phone's row height; the row opens [FoldersSheet]. The iPhone's twin is
 * `ConnectedFolderRows`.
 */
@Composable
internal fun ConnectedFolders(chat: ChatUi, computers: ComputersState, actions: ModeSheetActions, tag: String, onFailure: (String) -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var open by remember { mutableStateOf(false) }
    val folders = ChatFolders.connected(computers.workspaces, chat.workspaceId, chat.supportingWorkspaceIds, stringResource(R.string.folders_unknown))
    Column(Modifier.fillMaxWidth()) {
        SettingRow(Icons.Outlined.Folder, stringResource(R.string.folders_heading), null, Modifier.clickable(role = Role.Button) { open = true }.testTag(tag)) {
            Text(stringResource(if (folders.isEmpty()) R.string.folders_no else R.string.folders_change), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint)
        }
        folders.take(SHOWN).forEach { f ->
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 54.dp, end = 8.dp).testTag("connected.${f.id}"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                FolderMark(f)
                FolderName(f, main = folders.size > 1 && f.id == chat.workspaceId, path = false, Modifier.weight(1f))
                if (actions.canRemove(chat, f.id)) RemoveFolder(f.label, enabled = true, "connected.remove.${f.id}") {
                    scope.launch {
                        try { actions.removeFolder(f.id) } catch (x: CancellationException) { throw x } catch (x: Exception) { onFailure(x.message ?: resources.getString(R.string.chat_change_failed)) }
                    }
                }
            }
        }
        if (folders.size > SHOWN) Text(
            stringResource(R.string.folders_more, folders.size - SHOWN), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft,
            modifier = Modifier.padding(start = 86.dp, top = 4.dp, bottom = 8.dp).testTag("connected.more"),
        )
    }
    if (open) FoldersSheet(chat, computers, actions, onDismiss = { open = false })
}

/** What the sheet is doing: a folder's id, or the typed path. */
private const val TYPED = "typed"

/**
 * The chat's folders and repositories (#5860): what is in the chat first, main one on top, then the saved ones that could
 * join it, then a typed path or, in a started chat, a repository to clone. The star connects one in every new chat. A
 * started chat's main folder is set when it starts, so only New chat can change it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FoldersSheet(chat: ChatUi, computers: ComputersState, actions: ModeSheetActions, onDismiss: () -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    val env = actions.environment
    var error by remember { mutableStateOf<String?>(null) }
    var working by remember { mutableStateOf<String?>(null) }
    var typing by remember { mutableStateOf(false) }
    var path by remember { mutableStateOf("") }
    var browsing by remember { mutableStateOf(false) }
    val inChat = ChatFolders.connected(computers.workspaces, chat.workspaceId, chat.supportingWorkspaceIds, stringResource(R.string.folders_unknown))
    val others = ChatFolders.pickable(computers.workspaces, chat.workspaceId, chat.supportingWorkspaceIds)
    val (repositories, folders) = others.partition { it.repo != null }
    val blocked = chat.running || working != null

    fun act(id: String, work: suspend () -> Unit) {
        if (working != null) return
        working = id
        error = null
        scope.launch {
            try { work() } catch (x: CancellationException) { throw x } catch (x: Exception) { error = x.message ?: resources.getString(R.string.folders_add_failed) } finally { working = null }
        }
    }
    fun addPath() {
        if (path.isBlank() || env == null) return
        act(TYPED) { env.addTypedFolder(path); actions.reload(); path = ""; typing = false }
    }
    // The computer's list may have changed since the phone last read it; the one it has shows until then.
    LaunchedEffect(Unit) { try { env?.foldersToPick() } catch (x: CancellationException) { throw x } catch (_: Exception) { } }

    @Composable fun star(f: WorkspaceFolder) {
        val starred = f.id in computers.pcSettings.defaultWorkspaceIds
        val label = stringResource(if (starred) R.string.folders_unstar else R.string.folders_star, f.label)
        IconButton(
            onClick = { act(f.id) { actions.setDefaultFolder(f.id, !starred) } }, enabled = working == null && computers.conn == RelayState.ONLINE,
            modifier = Modifier.size(48.dp).semantics { contentDescription = label }.testTag("folders.star.${f.id}"),
        ) { Icon(if (starred) Icons.Filled.Star else Icons.Outlined.StarBorder, contentDescription = null, tint = if (starred) p.accent else p.inkSoft, modifier = Modifier.size(20.dp)) }
    }

    @Composable fun other(f: WorkspaceFolder) = Row(Modifier.fillMaxWidth().padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f).clickable(enabled = !blocked && env != null, onClickLabel = stringResource(R.string.folders_join, f.label), role = Role.Button) {
                act(f.id) { env?.addSavedFolder(f); actions.reload() }
            }.heightIn(min = 56.dp).padding(start = 20.dp, end = 8.dp).semantics(mergeDescendants = true) {}.testTag("folders.other.${f.id}"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            FolderMark(f)
            FolderName(f, main = false, path = true, Modifier.weight(1f))
            Working(working == f.id) { Icon(Icons.Outlined.Add, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp)) }
        }
        star(f)
    }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(bottom = 24.dp).testTag("mode.adv.foldersSheet")) {
            Text(stringResource(R.string.folders_heading), style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(horizontal = 20.dp).testTag("folders.error")) }

            Section(stringResource(R.string.folders_in_chat) + if (inChat.isEmpty()) "" else "  ${inChat.size}")
            if (inChat.isEmpty()) Text(stringResource(R.string.folders_no), style = MaterialTheme.typography.bodyLarge, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp).testTag("folders.none"))
            inChat.forEach { f ->
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 20.dp, end = 8.dp).testTag("folders.${f.id}"), verticalAlignment = Alignment.CenterVertically) {
                    FolderMark(f)
                    FolderName(f, main = inChat.size > 1 && f.id == chat.workspaceId, path = true, Modifier.weight(1f).padding(start = 14.dp, end = 8.dp))
                    star(f)
                    if (actions.canRemove(chat, f.id)) RemoveFolder(f.label, !blocked, "folders.remove.${f.id}") { act(f.id) { actions.removeFolder(f.id) } }
                    // The main folder's star stays in line with the others.
                    else if (inChat.size > 1) Box(Modifier.size(48.dp))
                }
            }
            actions.makeMain?.takeIf { inChat.size > 1 }?.let { makeMain ->
                PlaceRow(
                    { Icon(Icons.Outlined.Home, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp)) },
                    stringResource(R.string.folders_main_row), inChat.first().label, "newChat.folder",
                ) { close ->
                    inChat.forEach { f ->
                        DropdownMenuItem(
                            text = { Text(f.label, color = if (f.id == chat.workspaceId) p.accent else p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis) }, leadingIcon = { FolderMark(f) },
                            onClick = { close(); makeMain(f.id) }, modifier = Modifier.testTag("newChat.folder.${f.id}"),
                        )
                    }
                }
            }
            val note = if (chat.running) R.string.folders_busy else if (actions.makeMain == null && chat.workspaceId != null) R.string.folders_main_fixed else null
            note?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)) }

            Section(stringResource(R.string.folders_heading))
            folders.forEach { other(it) }
            if (env != null) {
                if (typing) {
                    val focus = remember { FocusRequester() }
                    LaunchedEffect(Unit) { focus.requestFocus() }
                    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        // A phone can't browse the computer's disk (`dir:list` is never allowed), so another folder is typed.
                        OutlinedTextField(
                            value = path, onValueChange = { path = it }, singleLine = true, enabled = !blocked, label = { Text(stringResource(R.string.folders_path)) },
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { addPath() }),
                            modifier = Modifier.weight(1f).focusRequester(focus).testTag("folders.path"),
                        )
                        Working(working == TYPED, 48.dp) {
                            TextButton(::addPath, enabled = !blocked && path.isNotBlank(), modifier = Modifier.heightIn(min = 48.dp).testTag("folders.path.add")) { Text(stringResource(R.string.folders_add_short), color = p.accent) }
                        }
                    }
                } else AddRow(stringResource(R.string.folders_new), !blocked, "folders.add") { typing = true }
            }

            val clones = env as? ChatEnvironment
            if (repositories.isNotEmpty() || clones != null) {
                Section(stringResource(R.string.repos_title))
                repositories.forEach { other(it) }
                if (clones != null) AddRow(stringResource(R.string.folders_new_repo), !blocked, "folders.addRepository") { browsing = true }
            }
            if (computers.workspaces.isNotEmpty()) Text(
                stringResource(R.string.folders_starred), style = MaterialTheme.typography.bodySmall, color = p.inkSoft,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp).testTag("folders.starred"),
            )
        }
    }
    if (browsing) (env as? ChatEnvironment)?.let { clones ->
        RepositoriesSheet(clones, onDismiss = { browsing = false }, onAdded = { outcome ->
            if (outcome !is RepoOutcome.NeedsFolder) { browsing = false; scope.launch { runCatching { actions.reload() } } }
        })
    }
}

/** [idle], or a spinner in its place while [busy]. */
@Composable
private fun Working(busy: Boolean, size: Dp = 18.dp, idle: @Composable () -> Unit) {
    if (busy) Box(Modifier.size(size), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(18.dp), color = Nekko.palette.accent, strokeWidth = 2.dp) } else idle()
}

@Composable
private fun AddRow(label: String, enabled: Boolean, tag: String, onClick: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = onClick).heightIn(min = 48.dp).padding(horizontal = 20.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Icon(Icons.Outlined.Add, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp))
        Text(label, style = MaterialTheme.typography.bodyLarge, color = p.accent)
    }
}
