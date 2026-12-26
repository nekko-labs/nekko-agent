package com.nekko.android.ui.screens

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.nekko.android.R
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.FleetSetupComputer
import com.nekko.android.data.FleetSetupShown
import com.nekko.android.data.fleetSetupComputers
import com.nekko.android.data.openFleetSetup
import com.nekko.android.ui.components.ComputerTileIcon
import com.nekko.android.ui.components.NCard
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.RelayException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val DOWNLOAD = "https://nekkoagent.com/"

/** Computers' way in to Fleet (#5794), shown while a connected computer offers it. */
@Composable
fun FleetSetupCard(onSetUp: () -> Unit) {
    val p = Nekko.palette
    NCard(Modifier.padding(horizontal = 16.dp, vertical = 12.dp).testTag("fleetSetup.card")) {
        Text(stringResource(R.string.fleet_setup_heading), style = MaterialTheme.typography.titleMedium, color = p.ink)
        Text(stringResource(R.string.fleet_setup_intro), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
        Button(onClick = onSetUp, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("fleetSetup.now")) {
            Text(stringResource(R.string.fleet_setup_now))
        }
    }
}

/**
 * *Set up now on my computer* (#5794): pick a computer and Fleet setup opens on its screen. With
 * none to pick, how to get one. Fleet itself is set up there, not here.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FleetSetupScreen(repo: ComputersRepository, onBack: () -> Unit, onPair: () -> Unit) {
    val s by repo.state.collectAsStateWithLifecycle()
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var rows by remember { mutableStateOf<List<FleetSetupComputer>?>(null) }
    var askedFor by rememberSaveable { mutableStateOf(false) }
    var shownOn by rememberSaveable { mutableStateOf<String?>(null) }
    var shown by rememberSaveable { mutableStateOf(FleetSetupShown.WINDOW) }
    var opening by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    /** Too old to open it: known once it refused. */
    var old by remember { mutableStateOf(emptySet<String>()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle, s.computers.map { it.id to s.connOf(it.id) }) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                rows = repo.fleetSetupComputers()
                delay(10_000)
            }
        }
    }
    fun open(id: String) {
        if (opening != null) return
        opening = id
        problem = null
        scope.launch {
            try {
                shown = repo.openFleetSetup(id)
                shownOn = id
            } catch (e: RelayException) {
                if (e.refusal?.code == "channel-denied") old = old + id
                problem = e.message
            } finally {
                opening = null
            }
        }
    }
    val target = s.computers.firstOrNull { it.id == shownOn }
    val listed = rows
    // Nothing paired, or asked for: how to get a computer. It turns into the list once one is there.
    val install = target == null && (s.computers.isEmpty() || askedFor)
    var known by remember { mutableStateOf(s.computers.size) }
    LaunchedEffect(s.computers.size) {
        if (s.computers.size > known) askedFor = false
        known = s.computers.size
    }
    val back = {
        when {
            target != null -> { shownOn = null; problem = null }
            askedFor && s.computers.isNotEmpty() -> askedFor = false
            else -> onBack()
        }
    }
    BackHandler(onBack = back)

    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.fleet_setup_title)) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                navigationIcon = {
                    IconButton(onClick = back) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.settings_back)) }
                },
            )
        },
    ) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            when {
                target != null -> {
                    val notice = shown == FleetSetupShown.NOTICE
                    Heading(
                        stringResource(if (notice) R.string.fleet_setup_notice_title else R.string.fleet_setup_open_title, target.name),
                        stringResource(if (notice) R.string.fleet_setup_notice_text else R.string.fleet_setup_open_text),
                        Modifier.testTag("fleetSetup.shown").semantics { liveRegion = LiveRegionMode.Polite },
                    )
                    Problem(problem)
                    Button(onClick = onBack, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(stringResource(R.string.fleet_setup_done)) }
                    OutlinedButton(onClick = { open(target.id) }, enabled = opening == null, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("fleetSetup.again")) {
                        Text(stringResource(R.string.fleet_setup_again))
                    }
                    TextButton(onClick = { shownOn = null; problem = null }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(stringResource(R.string.fleet_setup_another)) }
                }
                install -> Install(onPair)
                else -> {
                    Heading(stringResource(R.string.fleet_setup_pick_title), stringResource(R.string.fleet_setup_pick_text))
                    Problem(problem)
                    NCard {
                        (listed ?: s.computers.map { FleetSetupComputer(it, FleetSetupComputer.State.CONNECTING) }).forEachIndexed { i, row ->
                            if (i > 0) HorizontalDivider(color = p.line)
                            ComputerRow(row, old = row.computer.id in old, opening = opening == row.computer.id, enabled = opening == null) { open(row.computer.id) }
                        }
                    }
                    TextButton(onClick = { askedFor = true; problem = null }, modifier = Modifier.heightIn(min = 48.dp).testTag("fleetSetup.other")) { Text(stringResource(R.string.fleet_setup_other)) }
                }
            }
        }
    }
}

@Composable
private fun Heading(title: String, text: String, modifier: Modifier = Modifier) {
    Column(modifier.padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, style = MaterialTheme.typography.headlineSmall, color = Nekko.palette.ink, modifier = Modifier.semantics { heading() })
        Text(text, style = MaterialTheme.typography.bodyLarge, color = Nekko.palette.inkSoft)
    }
}

@Composable
private fun Problem(text: String?) {
    if (text != null) Text(text, style = MaterialTheme.typography.bodyMedium, color = Nekko.palette.danger, modifier = Modifier.testTag("fleetSetup.problem").semantics { liveRegion = LiveRegionMode.Assertive })
}

@Composable
private fun ComputerRow(row: FleetSetupComputer, old: Boolean, opening: Boolean, enabled: Boolean, onOpen: () -> Unit) {
    val p = Nekko.palette
    val ready = row.ready && !old
    val line = when {
        old -> R.string.fleet_setup_row_old
        else -> when (row.state) {
            FleetSetupComputer.State.FREE -> R.string.fleet_setup_row_free
            FleetSetupComputer.State.IN_USE -> R.string.fleet_setup_row_in_use
            FleetSetupComputer.State.ONLINE -> R.string.settings_state_online
            FleetSetupComputer.State.CONNECTING -> R.string.settings_state_connecting_dots
            FleetSetupComputer.State.AWAY -> R.string.fleet_setup_row_away
        }
    }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = ready && enabled, role = Role.Button, onClick = onOpen).testTag("fleetSetup.computer"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        ComputerTileIcon(row.computer.icon, 24.dp, if (ready) p.ink else p.inkFaint)
        Column(Modifier.weight(1f)) {
            Text(row.computer.name, style = MaterialTheme.typography.titleMedium, color = if (ready) p.ink else p.inkSoft)
            Text(stringResource(line), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
        }
        when {
            opening -> CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            ready -> Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint)
        }
    }
}

@Composable
private fun Install(onPair: () -> Unit) {
    val p = Nekko.palette
    val context = LocalContext.current
    Heading(stringResource(R.string.fleet_setup_none_title), stringResource(R.string.fleet_setup_none_text), Modifier.testTag("fleetSetup.none"))
    NCard {
        Step(1, stringResource(R.string.fleet_setup_step_1))
        Step(2, stringResource(R.string.fleet_setup_step_2))
        Step(3, stringResource(R.string.fleet_setup_step_3))
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
        Text(stringResource(R.string.fleet_setup_looking), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
    }
    Button(
        onClick = {
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, DOWNLOAD)
            context.startActivity(Intent.createChooser(send, null))
        },
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
    ) { Text(stringResource(R.string.fleet_setup_share)) }
    OutlinedButton(onClick = onPair, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(stringResource(R.string.settings_pair_computer)) }
}
