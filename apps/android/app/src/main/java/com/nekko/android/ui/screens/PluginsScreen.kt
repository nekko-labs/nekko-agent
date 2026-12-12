package com.nekko.android.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.ThemePrefs
import com.nekko.android.plugins.PluginsController
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.PluginInfo
import com.nekko.protocol.RelayState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Settings → On <computer> → Plugins (#4340, decision 0179): the computer's
 * plugins with their switches. A phone turns any plugin off, and Style and Mod
 * plugins on; a Full access plugin is turned on at the computer. The themes of
 * the plugins that are on are kept for Settings → Appearance.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PluginsScreen(repo: ComputersRepository, themePrefs: ThemePrefs, onBack: () -> Unit) {
    val controller = remember(repo) {
        PluginsController(
            read = { channel -> repo.caller.call(channel) },
            change = { channel, args -> repo.callChange(channel, args) },
        )
    }
    val p = Nekko.palette
    val c by repo.state.collectAsStateWithLifecycle()
    val computer = c.active?.name ?: stringResource(R.string.your_computer)
    val online = c.conn == RelayState.ONLINE
    val res = LocalResources.current
    val scope = rememberCoroutineScope()
    var plugins by remember { mutableStateOf<List<PluginInfo>?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    var switching by remember { mutableStateOf(emptySet<String>()) }
    var error by remember { mutableStateOf<String?>(null) }

    // The list and the themes of the plugins that are on; the themes stay as they were when the read fails.
    suspend fun load() {
        try {
            plugins = controller.list()
            themePrefs.setPluginThemes(controller.themes())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (plugins == null) error = e.message ?: res.getString(R.string.plugins_load_failed)
        }
    }

    fun flip(plugin: PluginInfo, on: Boolean) {
        switching = switching + plugin.id
        scope.launch {
            try {
                val now = controller.setEnabled(plugin, on)
                plugins = plugins?.map { if (it.id == now.id) now else it }
                load()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.message ?: res.getString(R.string.plugins_change_failed)
            } finally {
                switching = switching - plugin.id
            }
        }
    }

    LaunchedEffect(online, c.active?.id) {
        if (online) load()
    }

    Box(Modifier.fillMaxSize().background(p.paper), contentAlignment = Alignment.TopCenter) {
        Box(Modifier.widthIn(max = 720.dp).fillMaxSize()) {
            Scaffold(
                containerColor = p.paper,
                topBar = {
                    TopAppBar(
                        colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                        title = { Text(stringResource(R.string.plugins_title), modifier = Modifier.semantics { heading() }) },
                        navigationIcon = {
                            IconButton(onClick = onBack) {
                                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.settings_back))
                            }
                        },
                    )
                },
            ) { padding ->
                PullToRefreshBox(
                    isRefreshing = refreshing,
                    onRefresh = { scope.launch { refreshing = true; try { if (online) load() } finally { refreshing = false } } },
                    modifier = Modifier.fillMaxSize().padding(padding),
                ) {
                    LazyColumn(Modifier.fillMaxSize().testTag("plugins.list"), contentPadding = PaddingValues(vertical = 8.dp)) {
                        if (!online) item { Note(stringResource(R.string.plugins_connect, computer)) }
                        if (online && plugins?.isEmpty() == true) item { Note(stringResource(R.string.plugins_none, computer)) }
                        items(plugins.orEmpty(), key = { it.id }) { plugin ->
                            PluginRow(plugin, online, plugin.id in switching) { flip(plugin, it) }
                            HorizontalDivider(color = p.line, modifier = Modifier.padding(start = 16.dp))
                        }
                        item { Note(stringResource(R.string.plugins_footer)) }
                    }
                }
            }
        }
    }
    error?.let { e ->
        AlertDialog(onDismissRequest = { error = null }, text = { Text(e) }, confirmButton = { TextButton(onClick = { error = null }) { Text(stringResource(R.string.settings_ok)) } })
    }
}

@Composable
private fun PluginRow(plugin: PluginInfo, online: Boolean, busy: Boolean, onSwitch: (Boolean) -> Unit) {
    val p = Nekko.palette
    val level = when (plugin.level) {
        PluginInfo.Level.STYLE -> stringResource(R.string.plugins_level_style)
        PluginInfo.Level.MOD -> stringResource(R.string.plugins_level_mod)
        PluginInfo.Level.FULL -> stringResource(R.string.plugins_level_full)
    }
    val detail = listOfNotNull(plugin.version.takeIf { it.isNotEmpty() }, level.takeIf { plugin.showsLevel }).joinToString(" · ")
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 16.dp, vertical = 8.dp).testTag("plugins.row"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(plugin.name, style = MaterialTheme.typography.bodyLarge, color = if (plugin.enabled) p.ink else p.inkSoft)
            if (detail.isNotEmpty()) Text(detail, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
            if (plugin.blocked) {
                val why = plugin.blockedReason.orEmpty()
                Text(
                    if (why.isEmpty()) stringResource(R.string.plugins_blocked_no_reason) else stringResource(R.string.plugins_blocked, why),
                    style = MaterialTheme.typography.bodySmall,
                    color = p.danger,
                )
            } else if (plugin.needsComputer) {
                Text(stringResource(R.string.plugins_turn_on_at_computer), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
            }
        }
        if (busy) CircularProgressIndicator(color = p.accent, strokeWidth = 2.dp, modifier = Modifier.padding(end = 12.dp).size(20.dp))
        // A change on the computer (the fingerprint or screen lock); the row waits for its answer.
        if (plugin.canSwitch) {
            Switch(
                checked = plugin.enabled, onCheckedChange = onSwitch, enabled = online && !busy,
                colors = SwitchDefaults.colors(checkedTrackColor = p.success),
                modifier = Modifier.semantics { contentDescription = plugin.name },
            )
        }
    }
}

@Composable
private fun Note(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkFaint, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp))
}
