package com.nekko.android.ui.chat

import androidx.compose.material.icons.outlined.Settings
import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.data.ComputersState
import com.nekko.android.data.ModelChoice
import com.nekko.android.data.ModelGroup
import com.nekko.android.data.ModelPick
import com.nekko.android.data.ModelScope
import com.nekko.android.data.ModelSection
import com.nekko.android.data.ModelSections
import com.nekko.android.data.modelGroups
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.TextSegments
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Effort
import com.nekko.protocol.LimitLine
import com.nekko.protocol.LocalProviders
import com.nekko.protocol.ModelCuration
import com.nekko.protocol.ModelInfo
import com.nekko.protocol.ModelMeta
import com.nekko.protocol.ModelSnapshots
import com.nekko.protocol.ProviderAccounts
import com.nekko.protocol.ProviderLimits
import com.nekko.protocol.PublicProvider
import com.nekko.protocol.catalogEffort
import com.nekko.protocol.covering
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** The model picker as a sheet, in a chat and in New chat (#5573, design nekko-designs/phone-model-picker-design.html). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ModelPickerSheet(
    computers: ComputersState,
    selected: ModelPick?,
    effort: Effort?,
    onPick: (ModelPick) -> Unit,
    onEffort: (Effort) -> Unit,
    /** Read the computer's models and limits; true asks again even for lists it has. */
    onLoad: suspend (force: Boolean) -> Unit,
    onDismiss: () -> Unit,
    busy: Effort? = null,
    enabled: Boolean = true,
    error: String? = null,
    setup: ModelSetupCall? = null,
) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = Nekko.palette.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        // The foot runs to the screen's edge and pads itself over the navigation bar.
        contentWindowInsets = { BottomSheetDefaults.windowInsets.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal) }) {
        ModelPickerPage(computers, selected, effort, onPick, onEffort, onLoad, onDismiss, busy, enabled, error, setup)
    }
}

/**
 * Every enabled provider's models on the computer, in the desktop picker's order: Recent and Starred, then Cloud and
 * Local, each provider showing its current models with the rest behind Show N more. A search lists everything, with
 * pills to narrow it to the cloud or the local model servers. The foot holds the picked model's effort and its
 * account's usage limits, and steps aside while the search keyboard is up.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ModelPickerPage(
    computers: ComputersState,
    selected: ModelPick?,
    effort: Effort?,
    onPick: (ModelPick) -> Unit,
    onEffort: (Effort) -> Unit,
    onLoad: suspend (force: Boolean) -> Unit,
    onDone: () -> Unit,
    busy: Effort? = null,
    enabled: Boolean = true,
    error: String? = null,
    setup: ModelSetupCall? = null,
) {
    val p = Nekko.palette
    val simple = LocalSimple.current
    val work = rememberCoroutineScope()
    var query by rememberSaveable { mutableStateOf("") }
    var scope by rememberSaveable { mutableStateOf(ModelScope.ALL) }
    // Which Claude account the pills show, once the user taps one.
    var viewing by rememberSaveable { mutableStateOf<String?>(null) }
    // Models whose dated snapshots show (`provider::model`), and providers whose models all show.
    var unfolded by remember { mutableStateOf(emptySet<String>()) }
    var expanded by remember { mutableStateOf(emptySet<String>()) }
    fun load(force: Boolean) = work.launch { try { onLoad(force) } catch (e: CancellationException) { throw e } catch (_: Exception) { } }
    LaunchedEffect(Unit) { load(false) }
    LaunchedEffect(query.isBlank()) { if (query.isBlank()) scope = ModelScope.ALL }

    val groups = modelGroups(computers)
    val searching = query.isNotBlank()
    val recent = remember(computers.summaries, computers.models, computers.providers) {
        ModelChoice.starred(groups, ModelCuration.recent(computers.summaries)).take(5)
    }
    val starred = ModelChoice.starred(groups, computers.defaults.favoriteModels).filter { it !in recent }
    val rows = Rows(computers, selected, onPick, enabled, setup)

    Column(Modifier.fillMaxWidth().testTag("modelPicker")) {
        Column(Modifier.padding(horizontal = 20.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.model_section), style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold), color = p.ink, modifier = Modifier.weight(1f).semantics { heading() })
                TextButton(onClick = onDone, modifier = Modifier.heightIn(min = 48.dp).testTag("modelPicker.done")) {
                    Text(stringResource(R.string.chats_done), style = MaterialTheme.typography.titleSmall, color = p.accent)
                }
            }
            SearchPill(query) { query = it }
            if (searching) ModelScopeTabs(scope) { scope = it }
        }
        LazyColumn(Modifier.weight(1f, fill = true).fillMaxWidth().testTag("modelPicker.list"), contentPadding = PaddingValues(start = 8.dp, end = 8.dp, bottom = 20.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
            if (groups.isEmpty()) item { Note(stringResource(R.string.chats_no_providers)) }
            fun sections(shown: List<ModelGroup>) = ModelSections.of(shown, viewing, selected, searching).forEach { section ->
                val group = when (section) { is ModelSection.Provider -> section.group; is ModelSection.Accounts -> section.shown }
                item {
                    when (section) {
                        is ModelSection.Provider -> ModelHeading(ProviderAccounts.title(group.provider), ProviderAccounts.caption(group.provider, accountWords()), "modelPicker.provider.${group.provider.id}")
                        is ModelSection.Accounts -> {
                            ModelHeading(stringResource(R.string.chats_account_family_claude))
                            AccountPills(section) { g ->
                                viewing = g.provider.id
                                ModelSections.switchTo(section, g, selected)?.let(onPick)
                            }
                        }
                    }
                    // The picked account's limits are in the foot; another one says so here only as it runs out.
                    if (group.provider.id != selected?.providerId) LimitLine.tightest(computers.limits[group.provider.id])
                        ?.takeIf { it.level != LimitLine.Level.QUIET }?.let { LimitLineView(it, Modifier.padding(horizontal = 12.dp)) }
                }
                models(group, searching, rows, computers, selected, unfolded, expanded,
                    onUnfold = { unfolded = if (it in unfolded) unfolded - it else unfolded + it },
                    onExpand = { expanded = if (it in expanded) expanded - it else expanded + it },
                    keep = { kept(it, group.provider.id, computers, selected, recent + starred) }, onRetry = { load(true) })
            }
            if (searching) {
                val inScope = scope.groups(groups)
                val shown = ModelChoice.filter(inScope, query)
                if (inScope.isEmpty() && groups.isNotEmpty()) item {
                    Note(stringResource(if (scope == ModelScope.LOCAL) R.string.chats_scope_no_local else R.string.chats_scope_no_cloud), "modelPicker.emptyScope")
                } else if (shown.isEmpty()) item { Note(stringResource(R.string.chats_no_models_match, query.trim())) }
                sections(shown)
            } else {
                pinned(R.string.model_recent, recent, "modelPicker.recent", rows)
                pinned(R.string.chats_starred, starred, "modelPicker.starred", rows)
                listOf(ModelScope.CLOUD to R.string.chats_scope_cloud, ModelScope.LOCAL to R.string.chats_scope_local).forEach { (side, title) ->
                    val theirs = side.groups(groups)
                    if (theirs.isNotEmpty()) {
                        item {
                            Text(stringResource(title), style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold), color = p.ink,
                                modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 28.dp).semantics { heading() }.testTag("modelPicker.side.${side.name.lowercase()}"))
                        }
                        sections(theirs)
                    }
                }
            }
        }
        error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("modelPicker.error")) }
        if (!WindowInsets.isImeVisible) {
            val levels = computers.models.catalogEffort(selected?.providerId, selected?.modelId)?.takeIf { simple.shown("effort") && it.levels.isNotEmpty() }
            val account = computers.providers.firstOrNull { it.id == selected?.providerId }
            val limits = selected?.let { computers.limits[it.providerId] }
            val windows = limits?.covering(selected.modelId).orEmpty()
            if (levels != null || windows.isNotEmpty()) Column(
                Modifier
                    .fillMaxWidth()
                    .shadow(12.dp, FOOT, ambientColor = Color.Black.copy(alpha = 0.3f), spotColor = Color.Black.copy(alpha = 0.3f))
                    .background(p.surface, FOOT)
                    .navigationBarsPadding()
                    .padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 12.dp)
                    .animateContentSize(),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (levels != null) PickerEffort(selected?.modelId.orEmpty(), effort, busy, enabled, levels, onEffort)
                if (windows.isNotEmpty() && account != null) PickerLimits(
                    if (ProviderAccounts.isClaudeLogin(account)) ProviderAccounts.shortName(account) else account.label,
                    (account.account?.plan ?: limits?.planType)?.replaceFirstChar { it.uppercase() }, windows,
                )
            }
        }
    }
}

private val FOOT = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)

/** The models of [provider] never folded away: the pick, the default, the starred and the recent ones. */
private fun kept(folds: List<ModelSnapshots.Fold>, provider: String, computers: ComputersState, selected: ModelPick?, pinned: List<Pair<PublicProvider, ModelInfo>>): Set<String> {
    val ids = pinned.filter { it.first.id == provider }.map { it.second.id }.toMutableSet()
    selected?.takeIf { it.providerId == provider }?.let { ids += it.modelId }
    computers.defaults.defaultModelId?.takeIf { computers.defaults.defaultProviderId == provider }?.let { ids += it }
    return folds.filter { f -> f.main in ids || f.dated.any { it in ids } }.map { it.main }.toSet()
}

/** What every row of the list needs besides its model. */
private class Rows(val computers: ComputersState, val selected: ModelPick?, val onPick: (ModelPick) -> Unit, val enabled: Boolean, val setup: ModelSetupCall?) {
    @Composable
    fun Row(provider: PublicProvider, m: ModelInfo, named: Boolean = false, modifier: Modifier = Modifier) {
        val key = ModelPick(provider.id, m.id)
        val d = computers.defaults
        val local = LocalProviders.isLocal(provider.kind) || provider.id.startsWith("computer:")
        val name = if (local) m.name.substringAfterLast('/').substringAfterLast('\\').removeSuffix(".gguf") else m.name
        androidx.compose.foundation.layout.Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            ModelRow(
                m, name, detail = listOfNotNull(m.id.takeIf { !local && it != m.name }, if (named) ProviderAccounts.shortName(provider) else null).joinToString(" · "),
                meta = if (local) null else modelMeta(provider, m), selected = key == selected, isDefault = d.defaultProviderId == provider.id && d.defaultModelId == m.id,
                plan = planWords(provider, computers.limits[provider.id], m.id), enabled = enabled, modifier = Modifier.weight(1f),
            ) { onPick(key) }
            if (local) LocalModelInfo(m, name, computers.activeId, setup.takeIf { provider.id == com.nekko.protocol.ENGINE_PROVIDER_ID })
        }
    }
}

/** A group of picked-out models above the providers; nothing when it is empty. */
private fun LazyListScope.pinned(title: Int, models: List<Pair<PublicProvider, ModelInfo>>, tag: String, rows: Rows) {
    if (models.isEmpty()) return
    item { ModelHeading(stringResource(title), tag = tag) }
    items(models.size) { i -> rows.Row(models[i].first, models[i].second, named = true) }
}

/** One provider's models, or why there are none yet. */
private fun LazyListScope.models(
    g: ModelGroup, searching: Boolean, rows: Rows, computers: ComputersState, selected: ModelPick?, unfolded: Set<String>, expanded: Set<String>,
    onUnfold: (String) -> Unit, onExpand: (String) -> Unit, keep: (List<ModelSnapshots.Fold>) -> Set<String>, onRetry: () -> Unit,
) {
    val id = g.provider.id
    val list = g.models
    when {
        g.error != null -> item { Failed(stringResource(R.string.chats_list_models_failed, g.error), Nekko.palette.danger, onRetry) }
        list == null -> item {
            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CircularProgressIndicator(color = Nekko.palette.accent, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                Text(stringResource(R.string.chats_asking), style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkSoft)
            }
        }
        list.isEmpty() -> item { Failed(stringResource(R.string.chats_no_models), Nekko.palette.inkSoft, onRetry) }
        // A search lists every id, unfolded.
        searching -> items(list.size) { i -> rows.Row(g.provider, list[i]) }
        else -> {
            // Dated snapshots fold under the model they pin (#2950).
            val byId = list.associateBy { it.id }
            val folds = ModelSnapshots.fold(list.map { it.id })
            val foldOf = folds.associateBy { it.main }
            val curated = ModelCuration.curate(folds.mapNotNull { byId[it.main] }, LocalProviders.isLocal(g.provider.kind), keep(folds))
            val all = id in expanded
            (if (all) curated.featured + curated.more else curated.featured).forEach { m ->
                item { rows.Row(g.provider, m) }
                val dated = foldOf[m.id]?.dated.orEmpty()
                if (dated.isEmpty()) return@forEach
                val key = "$id::${m.id}"
                // A chosen snapshot keeps its fold open so its check shows.
                val open = key in unfolded || (selected?.providerId == id && selected.modelId in dated)
                item {
                    TextButton(onClick = { onUnfold(key) }, modifier = Modifier.heightIn(min = 48.dp).testTag("modelPicker.dated.${m.id}")) {
                        Text(
                            if (open) stringResource(R.string.model_dated_hide) else if (dated.size == 1) stringResource(R.string.model_dated_one) else stringResource(R.string.model_dated_many, dated.size),
                            style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkSoft,
                        )
                    }
                }
                if (open) items(dated.size) { i -> byId[dated[i]]?.let { rows.Row(g.provider, it, modifier = Modifier.padding(start = 16.dp)) } }
            }
            if (curated.more.isNotEmpty()) item {
                TextButton(onClick = { onExpand(id) }, modifier = Modifier.heightIn(min = 48.dp).testTag("modelPicker.more.$id")) {
                    Text(if (all) stringResource(R.string.chats_show_fewer) else stringResource(R.string.chats_show_more, curated.more.size), style = MaterialTheme.typography.labelLarge, color = Nekko.palette.inkSoft)
                }
            }
        }
    }
}

@Composable
private fun Note(text: String, tag: String = "modelPicker.note") =
    Text(text, style = MaterialTheme.typography.bodyMedium, color = Nekko.palette.inkSoft, modifier = Modifier.padding(12.dp).testTag(tag))

@Composable
private fun Failed(text: String, color: Color, onRetry: () -> Unit) {
    Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.bodySmall, color = color, modifier = Modifier.weight(1f))
        TextButton(onClick = onRetry) { Text(stringResource(R.string.chats_retry), color = Nekko.palette.accent) }
    }
}

@Composable
private fun SearchPill(query: String, onQuery: (String) -> Unit) {
    val p = Nekko.palette
    val label = stringResource(R.string.chats_search_models)
    Row(
        Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 8.dp).background(p.ink.copy(alpha = 0.08f), CircleShape).heightIn(min = 48.dp).padding(start = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(Icons.Outlined.Search, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(20.dp))
        BasicTextField(
            query, onQuery, singleLine = true, textStyle = MaterialTheme.typography.bodyLarge.copy(color = p.ink), cursorBrush = SolidColor(p.accent),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, imeAction = ImeAction.Search),
            modifier = Modifier.weight(1f).padding(vertical = 12.dp).semantics { contentDescription = label }.testTag("modelPicker.search"),
            decorationBox = { inner ->
                if (query.isEmpty()) Text(label, style = MaterialTheme.typography.bodyLarge, color = p.inkFaint, maxLines = 1)
                inner()
            },
        )
        if (query.isNotEmpty()) IconButton(onClick = { onQuery("") }) {
            Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.model_clear_search), tint = p.inkSoft, modifier = Modifier.size(18.dp))
        }
    }
}

/** A heading over a stretch of models: a provider or account, with what tells it apart beside it. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ModelHeading(title: String, caption: String? = null, tag: String = "") {
    val p = Nekko.palette
    FlowRow(
        Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 20.dp, bottom = 4.dp).semantics(mergeDescendants = true) { heading() }.testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.Bottom,
    ) {
        Text(title, style = MaterialTheme.typography.titleSmall, color = p.ink)
        caption?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.MiddleEllipsis) }
    }
}

/** One model. The picked one carries the accent, a wash and a check. */
@Composable
private fun ModelRow(
    m: ModelInfo, name: String, detail: String, meta: String?, selected: Boolean, isDefault: Boolean, plan: PlanWords, enabled: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit,
) {
    val p = Nekko.palette
    val small = MaterialTheme.typography.bodySmall
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(if (selected) p.accentSoft else Color.Transparent)
            // A model behind a spent window, or one Claude Code refused for want of usage credits, cannot be picked (#2465).
            .selectable(selected, enabled = enabled && !plan.blocked, role = Role.RadioButton, onClick = onClick)
            .heightIn(min = 52.dp)
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .testTag("modelPicker.row.${m.id}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(name, style = MaterialTheme.typography.bodyLarge, fontWeight = if (selected) FontWeight.SemiBold else null, color = if (plan.blocked) p.inkFaint else if (selected) p.accent else p.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (detail.isNotEmpty()) Text(detail, style = small, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            // The desktop shows this on hover; a phone has none, so it sits under the name.
            plan.detail?.let { Text(it, style = small, color = p.inkSoft, modifier = Modifier.testTag("modelPicker.planDetail.${m.id}")) }
        }
        when {
            plan.blocked && plan.note != null -> Text(plan.note, style = small, color = p.danger, maxLines = 1, modifier = Modifier.testTag("modelPicker.blocked.${m.id}"))
            // In place of the context, as the desktop puts it in place of the price.
            plan.note != null -> Text(plan.note, style = small, color = p.inkSoft, maxLines = 1, modifier = Modifier.testTag("modelPicker.planNote.${m.id}"))
            meta != null -> Text(meta, style = small, color = p.inkSoft, maxLines = 1)
        }
        if (isDefault) Text(stringResource(R.string.settings_default), style = small, color = p.accent, maxLines = 1)
        if (m.loaded) Text(stringResource(R.string.chats_loaded), style = small, color = p.success, maxLines = 1)
        if (selected) Icon(Icons.Outlined.Check, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LocalModelInfo(model: ModelInfo, name: String, computer: String?, setup: ModelSetupCall?) {
    val editable = setup != null && computer != null
    var open by remember(model.id, model.providerId, computer) { mutableStateOf(false) }
    val p = Nekko.palette
    IconButton(onClick = { open = true }, modifier = Modifier.size(48.dp).testTag(if (editable) "modelPicker.configure" else "modelPicker.info")) {
        Icon(if (editable) Icons.Outlined.Settings else Icons.Outlined.Info, stringResource(if (editable) R.string.setup_configure else R.string.picker_info, name), tint = p.inkSoft)
    }
    if (!open) return
    ModalBottomSheet(onDismissRequest = { open = false }, containerColor = p.paper,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(name, style = MaterialTheme.typography.titleLarge, color = p.ink)
            if (setup != null && computer != null) ModelSetupEditor(computer, model.id, setup)
            val d = model.details
            val c = model.loadSettings
            val path = d["path"] ?: model.id.takeIf { '/' in it || '\\' in it }
            val fields = listOf(
                R.string.picker_params to (model.parameters ?: d["parameter_size"]),
                R.string.picker_active to (d["activeParams"] ?: d["activeParameters"] ?: d["active_params"]),
                R.string.picker_context to model.contextLength?.toString(),
                R.string.picker_configured to c["contextTokens"],
                R.string.picker_quant to (d["quantization"] ?: d["quantization_level"] ?: d["quant"]),
                R.string.picker_gpu to c["gpuLayers"], R.string.picker_cache to c["kvCacheDtype"],
                R.string.picker_slots to c["parallelSlots"], R.string.picker_draft to c["draftModelId"],
                R.string.picker_spec to c["speculative"]?.toBooleanStrictOrNull()?.let { stringResource(if (it) R.string.picker_on else R.string.picker_off) },
                R.string.picker_size to model.sizeBytes?.let { android.text.format.Formatter.formatFileSize(androidx.compose.ui.platform.LocalContext.current, it) },
                R.string.picker_path to path, R.string.picker_id to model.id.takeUnless { it == path },
            )
            for ((label, value) in fields) if (!value.isNullOrBlank()) {
                Column {
                    Text(stringResource(label), style = MaterialTheme.typography.labelMedium, color = p.inkSoft)
                    Text(value, style = MaterialTheme.typography.bodyMedium, color = p.ink)
                }
            }
        }
    }
}

/** A cloud model's context (#2950). */
@Composable
private fun modelMeta(provider: PublicProvider, m: ModelInfo): String? {
    val res = LocalResources.current
    return ModelMeta.line(
        local = LocalProviders.isLocal(provider.kind), parameters = m.parameters, sizeBytes = m.sizeBytes, contextLength = m.contextLength,
        context = { res.getString(R.string.model_context, it) },
    )
}

/** The usage limits of the account the chat will use: each window that counts for the model, how much of it is spent and when it resets (#5572). */
@Composable
private fun PickerLimits(title: String, plan: String?, windows: List<ProviderLimits.Window>) {
    val p = Nekko.palette
    val small = MaterialTheme.typography.bodySmall
    Column(Modifier.fillMaxWidth().testTag("modelPicker.limits"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = p.ink, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f, fill = false))
            plan?.let { Text(it, style = small, color = p.inkSoft, maxLines = 1) }
        }
        windows.chunked(2).forEach { pair ->
            Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                pair.forEach { w ->
                    val line = LimitLine(w)
                    val tone = limitTone(line.level)
                    Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(line.shortLabel, style = small, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            Text("${line.percent}%", style = small.copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"), color = if (line.level == LimitLine.Level.QUIET) p.ink else tone)
                        }
                        ThinBar(line.percent / 100f, tone, 3.dp, Modifier.fillMaxWidth())
                        w.resetAt?.takeIf { it > 0 }?.let { Text(stringResource(R.string.model_limit_resets, resetTime(it)), style = MaterialTheme.typography.labelSmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    }
                }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}

/** "13:30" today, "Thu 13:30" this week, "Jan 4" after that. */
@Composable
private fun resetTime(at: Long): String {
    val context = LocalContext.current
    val time = DateFormat.getTimeFormat(context).format(Date(at))
    return when {
        DateUtils.isToday(at) -> time
        at - System.currentTimeMillis() < 6 * DateUtils.DAY_IN_MILLIS -> DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY) + " " + time
        else -> DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_NO_YEAR)
    }
}

/**
 * The desktop's account slider: one pill per Claude login ("Personal · Max", "Acme Inc · Team"), and under it the email
 * and which account the one on show is. Tapping a pill shows that account's models; when the pick is on another of
 * these accounts it also moves to the same model there.
 */
@Composable
private fun AccountPills(section: ModelSection.Accounts, onTap: (ModelGroup) -> Unit) {
    val words = accountWords()
    val labels = ProviderAccounts.tabLabels(section.groups.map { it.provider }, words)
    val switcher = stringResource(R.string.chats_account_switcher)
    Column(Modifier.padding(horizontal = 8.dp)) {
        Box(Modifier.horizontalScroll(rememberScrollState())) {
            TextSegments(
                section.groups.map { it.provider.id }, section.shown.provider.id, { id -> section.groups.firstOrNull { it.provider.id == id }?.let(onTap) },
                label = { labels[it].orEmpty() }, modifier = Modifier.semantics { contentDescription = switcher }.testTag("modelPicker.accounts"), scrolls = true,
            )
        }
        ProviderAccounts.whoLine(section.shown.provider, words)?.let { who ->
            Text(who, style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkSoft, maxLines = 1, overflow = TextOverflow.MiddleEllipsis,
                modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp).testTag("modelPicker.account.${section.shown.provider.id}"))
        }
    }
}

/** All, Cloud and Local over a model list, after the desktop picker's Model source group. An empty side says so in the list. */
@Composable
internal fun ModelScopeTabs(scope: ModelScope, onScope: (ModelScope) -> Unit) {
    val source = stringResource(R.string.chats_model_source)
    val names = mapOf(
        ModelScope.ALL to stringResource(R.string.chats_scope_all), ModelScope.CLOUD to stringResource(R.string.chats_scope_cloud), ModelScope.LOCAL to stringResource(R.string.chats_scope_local),
    )
    TextSegments(ModelScope.entries, scope, onScope, label = names::getValue, modifier = Modifier.semantics { contentDescription = source }.testTag("modelPicker.scope"))
}

/** The caption words for [ProviderAccounts], in the phone's language. */
@Composable
internal fun accountWords(): ProviderAccounts.Words = ProviderAccounts.Words(
    signedOut = stringResource(R.string.chats_account_signed_out),
    personalPlan = stringResource(R.string.chats_account_personal_plan),
    organization = stringResource(R.string.chats_account_organization),
)
