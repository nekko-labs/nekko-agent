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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.chat.ChatEnvironment
import com.nekko.android.chat.RepoOutcome
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.RemoteRepo
import com.nekko.protocol.RemoteRepoList
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The connected GitHub and GitLab repositories (#2415, decision 0136): search, pick one, and it is
 * cloned on the computer (or reused) and added to this chat's folders. The phone cannot connect a
 * provider or choose the repositories folder, so those cases say to do it on the computer.
 *
 * [onAdded] is called with a successful add (the question card closes the sheet and records it);
 * without it the sheet stays open and says where the repository went.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RepositoriesSheet(env: ChatEnvironment, onDismiss: () -> Unit, onAdded: ((RepoOutcome) -> Unit)? = null) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var query by remember { mutableStateOf("") }
    var list by remember { mutableStateOf<RemoteRepoList?>(null) }
    var loading by remember { mutableStateOf(true) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var selected by remember { mutableStateOf<RemoteRepo?>(null) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }

    // One read on open, then a search on the computer a moment after typing stops; the last list stays meanwhile.
    LaunchedEffect(query) {
        if (query.isNotEmpty()) delay(300)
        loading = true
        try {
            list = env.listRepos(query)
            loadError = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            loadError = e.message ?: resources.getString(R.string.chat_reach_failed)
        } finally {
            loading = false
        }
    }

    fun add(repo: RemoteRepo) {
        busy = true
        problem = null
        message = null
        scope.launch {
            try {
                when (val outcome = env.addRepo(repo)) {
                    is RepoOutcome.NeedsFolder -> problem = resources.getString(R.string.repos_needs_folder)
                    is RepoOutcome.Added -> {
                        message = resources.getString(R.string.repos_added, outcome.fullName)
                        onAdded?.invoke(outcome)
                    }
                    is RepoOutcome.Sandbox -> {
                        message = resources.getString(R.string.repos_sandbox, outcome.fullName)
                        onAdded?.invoke(outcome)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                problem = e.message ?: resources.getString(R.string.repos_add_failed)
            } finally {
                busy = false
            }
        }
    }

    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = p.paper, modifier = Modifier.testTag("chat.repos.sheet")) {
        Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                stringResource(R.string.repos_title), style = MaterialTheme.typography.titleMedium, color = p.ink,
                modifier = Modifier.semantics { heading() },
            )
            val shown = list
            when {
                shown != null && shown.noProviders -> Text(stringResource(R.string.repos_connect), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                else -> {
                    OutlinedTextField(
                        value = query, onValueChange = { query = it }, singleLine = true, enabled = !busy,
                        placeholder = { Text(stringResource(R.string.repos_search)) },
                        modifier = Modifier.fillMaxWidth().testTag("chat.repos.search"),
                    )
                    when {
                        shown == null && loading -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.accent) }
                        shown == null -> Text(loadError.orEmpty(), style = MaterialTheme.typography.bodySmall, color = p.danger)
                        shown.repos.isEmpty() -> Text(
                            shown.failure ?: stringResource(R.string.repos_none),
                            style = MaterialTheme.typography.bodyMedium, color = p.inkSoft,
                        )
                        else -> LazyColumn(Modifier.fillMaxWidth().heightIn(max = 360.dp).testTag("chat.repos.list")) {
                            items(shown.repos, key = { "${it.provider}:${it.fullName}" }) { r ->
                                RepoRow(r, selected = selected?.let { it.provider == r.provider && it.fullName == r.fullName } == true, enabled = !busy) { selected = r }
                            }
                        }
                    }
                    if (loadError != null && shown != null) Text(loadError.orEmpty(), style = MaterialTheme.typography.bodySmall, color = p.danger)
                }
            }
            problem?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.testTag("chat.repos.problem")) }
            message?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.success, modifier = Modifier.testTag("chat.repos.added")) }
            if (list?.noProviders != true) {
                Button(
                    onClick = { selected?.let(::add) },
                    enabled = selected != null && !busy,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("chat.repos.add"),
                ) { Text(stringResource(if (busy) R.string.repos_adding else R.string.repos_add)) }
            }
            Box(Modifier.size(16.dp))
        }
    }
}

@Composable
private fun RepoRow(repo: RemoteRepo, selected: Boolean, enabled: Boolean, onPick: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(enabled = enabled, onClick = onPick).padding(vertical = 8.dp).testTag("chat.repos.row"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        RadioButton(selected = selected, onClick = null, enabled = enabled)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(repo.fullName, style = MaterialTheme.typography.bodyLarge, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (repo.private) Icon(Icons.Outlined.Lock, contentDescription = stringResource(R.string.repos_private), tint = p.inkFaint, modifier = Modifier.size(14.dp))
            }
            Text(repo.providerLabel, style = MaterialTheme.typography.labelSmall, color = p.inkFaint)
            if (repo.description.isNotBlank()) Text(repo.description, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}
