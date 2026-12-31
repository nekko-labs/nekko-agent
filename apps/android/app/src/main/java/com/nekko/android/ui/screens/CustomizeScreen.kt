package com.nekko.android.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.AutoFixHigh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.phone.PhoneChats
import com.nekko.android.ui.Routes
import com.nekko.android.ui.customize.Choices
import com.nekko.android.ui.customize.EDGE
import com.nekko.android.ui.customize.ROW_EDGE
import com.nekko.android.ui.customize.Section
import com.nekko.android.ui.customize.ThemeSection
import com.nekko.android.ui.customize.ToneSection
import com.nekko.android.ui.customize.WorkingStepsSection
import com.nekko.android.ui.settings.SettingsDeps
import com.nekko.android.ui.settings.SettingsRow
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Channels
import com.nekko.protocol.RelayState
import com.nekko.protocol.SkillSummary
import kotlinx.coroutines.CancellationException

/** The page's tabs, as on the iPhone; Connectors joins them with its own page (#2109). */
private enum class CustomizeTab(val label: Int, val tag: String) {
    EXPERIENCE(R.string.customize_tab_experience, "customize.Experience"),
    SKILLS(R.string.customize_tab_skills, "customize.Skills"),
}

/**
 * Customize (the iPhone's CustomizeView, #2426, #6212): the look, how replies sound, how agents
 * work, what shows and Working steps, then the connected computer's skills. The tone is the only
 * thing it saves on the computer; nothing here grants tool access.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CustomizeScreen(deps: SettingsDeps, phone: PhoneChats?, onBack: () -> Unit) {
    val p = Nekko.palette
    var tab by rememberSaveable { mutableStateOf(CustomizeTab.EXPERIENCE) }
    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.customize_title)) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.settings_back)) }
                },
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            // The tabs: capsules across the top, Experience first.
            Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CustomizeTab.entries.forEach { t ->
                    val on = t == tab
                    Box(
                        Modifier
                            .heightIn(min = 44.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .background(if (on) p.surface2 else Color.Transparent)
                            .clickable(role = Role.Tab) { tab = t }
                            .semantics { selected = on }
                            .padding(horizontal = 18.dp)
                            .testTag(t.tag),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(stringResource(t.label), style = MaterialTheme.typography.labelLarge, color = if (on) p.ink else p.inkSoft)
                    }
                }
            }
            when (tab) {
                CustomizeTab.EXPERIENCE -> Experience(deps, phone)
                CustomizeTab.SKILLS -> Skills(deps)
            }
        }
    }
}

@Composable
private fun Experience(deps: SettingsDeps, phone: PhoneChats?) {
    val simple = LocalSimple.current
    val c by deps.repo.state.collectAsStateWithLifecycle()
    // Sections, apart by space alone.
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).testTag("customize.experience").padding(top = 12.dp, bottom = 48.dp),
        verticalArrangement = Arrangement.spacedBy(40.dp),
    ) {
        ThemeSection(deps)
        ToneSection(deps, phone)
        Section(stringResource(R.string.customize_how_agents_work)) {
            Column(Modifier.padding(horizontal = ROW_EDGE)) {
                SettingsRow(stringResource(R.string.customize_behavior), onClick = { deps.open(Routes.SETTINGS) })
                if (c.computers.isNotEmpty()) SettingsRow(stringResource(R.string.chats_monitors), onClick = { deps.open(Routes.MONITORS) })
            }
        }
        // The same choice as the chat list's and the chat's menus.
        Section(stringResource(R.string.customize_what_shows)) {
            Choices(
                stringResource(R.string.customize_what_shows),
                listOf(false to stringResource(R.string.mode_simple), true to stringResource(R.string.mode_expert)),
                simple.expert, tag = { if (it) "mode.switch.detailed" else "mode.switch.simple" }, modifier = Modifier.padding(start = EDGE, end = EDGE, top = 8.dp),
            ) { simple.setExpert(it) }
            Column(Modifier.padding(start = ROW_EDGE, end = ROW_EDGE, top = 8.dp)) {
                SettingsRow(stringResource(R.string.customize_visible_controls), onClick = { deps.open(Routes.SIMPLE_MODE) })
            }
        }
        WorkingStepsSection(deps)
    }
}

/** What the Skills tab shows: still asking, the computer's list, or why there is none. */
private sealed interface SkillsLoad {
    data object Loading : SkillsLoad
    data class Loaded(val skills: List<SkillSummary>) : SkillsLoad
    data object Unreachable : SkillsLoad
}

/**
 * The active computer's skills (`skills:runnable`), to run with /name in a chat. Read-only, as on
 * the iPhone; reloaded when another computer becomes active, and on a pull down.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Skills(deps: SettingsDeps) {
    val p = Nekko.palette
    val c by deps.repo.state.collectAsStateWithLifecycle()
    var load by remember { mutableStateOf<SkillsLoad>(SkillsLoad.Loading) }
    var reloads by remember { mutableIntStateOf(0) }
    var pulling by remember { mutableStateOf(false) }
    val online = c.conn == RelayState.ONLINE
    LaunchedEffect(c.activeId, online, reloads) {
        if (load !is SkillsLoad.Loaded) load = SkillsLoad.Loading
        load = try {
            if (!online) SkillsLoad.Unreachable
            else SkillsLoad.Loaded(SkillSummary.list(deps.repo.caller.call(Channels.SKILLS_RUNNABLE)).sortedBy { it.name.lowercase() })
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            SkillsLoad.Unreachable
        }
        pulling = false
    }
    PullToRefreshBox(isRefreshing = pulling, onRefresh = { pulling = true; reloads++ }, modifier = Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize().testTag("customize.skills")) {
            item {
                Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(R.string.customize_tab_skills), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = p.ink)
                    Text(stringResource(R.string.customize_skills_intro), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                }
            }
            when (val l = load) {
                SkillsLoad.Loading -> item { Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.accent) } }
                SkillsLoad.Unreachable -> item {
                    Text(stringResource(R.string.customize_skills_offline), color = p.warning, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 20.dp).testTag("customize.skills.offline"))
                }
                is SkillsLoad.Loaded -> if (l.skills.isEmpty()) item {
                    Text(stringResource(R.string.customize_skills_none), color = p.inkSoft, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 20.dp))
                } else items(l.skills, key = { it.name }) { s -> SkillRow(s) }
            }
        }
    }
}

@Composable
private fun SkillRow(s: SkillSummary) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp).testTag("customize.skill.${s.name}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(44.dp).background(p.surface2, CircleShape), contentAlignment = Alignment.Center) {
            Icon(Icons.Outlined.AutoFixHigh, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(s.name, style = MaterialTheme.typography.titleSmall, color = p.ink)
            if (s.description.isNotBlank()) Text(s.description, style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
        }
    }
}
