package com.nekko.android.ui.screens

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.text.format.DateUtils
import android.webkit.MimeTypeMap
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Redo
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.outlined.CloudSync
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.nekko.android.NekkoApp
import com.nekko.android.R
import com.nekko.android.data.LibraryFileStore
import com.nekko.android.data.PhonePrefs
import com.nekko.android.previews.PreviewLoader
import com.nekko.android.previews.PreviewSource
import com.nekko.android.previews.PreviewWeb
import com.nekko.android.ui.chat.MarkdownText
import com.nekko.android.ui.chat.PhotoViewer
import com.nekko.android.ui.chat.ViewerPhoto
import com.nekko.android.ui.components.RowsSkeleton
import com.nekko.android.ui.library.DiscardDialog
import com.nekko.android.ui.library.HeldBanner
import com.nekko.android.ui.library.LibraryFirstVisit
import com.nekko.android.ui.library.LibraryPicture
import com.nekko.android.ui.library.LibraryShareSheet
import com.nekko.android.ui.library.LibrarySharing
import com.nekko.android.ui.library.LibraryToast
import com.nekko.android.ui.library.OwnBanner
import com.nekko.android.ui.library.LiveEditing
import com.nekko.android.ui.library.LiveFaces
import com.nekko.android.ui.library.LiveFollowBar
import com.nekko.android.ui.library.LiveTarget
import com.nekko.android.ui.library.ShareDone
import com.nekko.android.ui.library.ShareDoneToast
import com.nekko.android.ui.library.ShareFaces
import com.nekko.android.ui.library.SharedEditing
import com.nekko.android.ui.library.SharedEditor
import com.nekko.android.ui.library.ShelfChips
import com.nekko.android.ui.library.ShelfList
import com.nekko.android.ui.library.ShelfState
import com.nekko.android.ui.library.checkLine
import com.nekko.android.ui.library.isHeld
import com.nekko.android.ui.library.kindLabel
import com.nekko.android.ui.library.liveLine
import com.nekko.android.ui.library.liveText
import com.nekko.android.ui.library.rememberShelfListState
import com.nekko.android.ui.simple.SlimDivider
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.CloudSync
import com.nekko.protocol.CopyCheck
import com.nekko.protocol.Keep
import com.nekko.protocol.LibraryAction
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryGate
import com.nekko.protocol.LibraryNeed
import com.nekko.protocol.LibraryPage
import com.nekko.protocol.LibraryShelf
import com.nekko.protocol.LibraryTour
import com.nekko.protocol.PreviewUrls
import com.nekko.protocol.RelayException
import com.nekko.protocol.SharePerson
import com.nekko.protocol.ShareRecord
import com.nekko.protocol.ShareSheet
import com.nekko.protocol.SharedCopy
import com.nekko.protocol.SharedEdits
import com.nekko.protocol.SharedLinks
import com.nekko.protocol.SharedOpening
import com.nekko.protocol.TextMerge
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File

/** The server's readme, where "How to run it" goes. */
internal const val ARTIFACT_SERVER_README = "https://github.com/nekko-labs/nekko-agent/tree/main/apps/artifact-server#readme"

/**
 * Library (#4388, spec/phone/phone-library.md): the artifacts the account's computers sync through Nekko Cloud,
 * read-only. With nothing to read from it names both ways in: Nekko Cloud, or a server of your own. Android shows
 * no price, no trial and no call to buy: the neutral line and the Account screen's "Manage billing" link (see
 * AccountScreen.kt for why).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryScreen(app: NekkoApp, onBack: () -> Unit, onCloud: () -> Unit, openKey: String? = null) {
    val view by app.cloud.view.collectAsStateWithLifecycle()
    val shared by app.sharedCopies.copies.collectAsStateWithLifecycle()
    val opening by app.sharedLinks.opening.collectAsStateWithLifecycle()
    val toured by app.phonePrefs.flow(LIBRARY_TOURED).collectAsStateWithLifecycle()
    LibraryContent(
        view, app.libraryFiles,
        sync = {
            app.cloud.syncQuietly()
            // A file shared from here changes for the people on it when it changes here.
            app.cloudScope.launch { app.librarySharing.shares.refreshAll() }
        },
        sharing = app.librarySharing, onBack = onBack, onCloud = onCloud,
        shared = SharedInLibrary(shared, app.sharedCopies::fileOrNull, app.sharedCopies::remove),
        opening = opening, onOpeningClosed = app.sharedLinks::dismiss, openKey = openKey,
        toured = toured, onToured = { app.phonePrefs.set(LIBRARY_TOURED, true) },
    )
}

/** The first-visit welcome has been: it comes once per install, and again from Watch the tour. */
private val LIBRARY_TOURED = PhonePrefs.boolean("library.toured", default = false)

/**
 * The copies opened from share links (#4729), listed as Shared with you, and of this phone's own shared files once
 * someone changed one ([own], #5727), which show in place of the synced file.
 */
class SharedInLibrary(
    val copies: List<SharedCopy> = emptyList(),
    val file: (String) -> File? = { null },
    val remove: suspend (String) -> Unit = {},
) {
    val entries: List<LibraryEntry> = copies.filter { it.own == null }.map(SharedLinks::entry)
    fun own(e: LibraryEntry): SharedCopy? = copies.firstOrNull { it.own == e.key }
    fun copy(e: LibraryEntry): SharedCopy? = SharedLinks.idOf(e)?.let { id -> copies.firstOrNull { it.id == id } }
}

/** The page for a given sync [view]: what the screen draws, apart from where the view and the files come from. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryContent(
    view: CloudSync.View,
    store: LibraryFileStore,
    sync: suspend () -> Unit,
    onBack: () -> Unit,
    onCloud: () -> Unit,
    shared: SharedInLibrary = SharedInLibrary(),
    /** A share link on its way in: the loader card over the page. */
    opening: SharedOpening? = null,
    onOpeningClosed: () -> Unit = {},
    /** A record to open as the page arrives (Open in Library on a chat's card, #5181), once. */
    openKey: String? = null,
    /** The first-visit welcome and tour have been (or were skipped). */
    toured: Boolean = true,
    onToured: () -> Unit = {},
    /** Reduced motion: the welcome starts finished, and the tour and the chips cut between places. */
    still: Boolean = rememberReduceMotion(),
    /** Sharing a file with people, and joining one; without it Share is the system's. */
    sharing: LibrarySharing? = null,
) {
    val p = Nekko.palette
    var opened by remember { mutableStateOf<LibraryEntry?>(null) }
    var pendingKey by remember(openKey) { mutableStateOf(openKey) }
    var query by remember { mutableStateOf("") }
    val shelf = remember { ShelfState() }
    val list = rememberShelfListState()
    var visiting by rememberSaveable { mutableStateOf(false) }
    var skipped by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    val picture: suspend (LibraryEntry) -> ByteArray? = remember(store) { { e -> store.thumbBytes(e.key) } }
    var refreshing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val page = LibraryGate.page(view.signedIn, view.phase, view.account?.canSync == true, view.account?.libraryCloud == true, view.library.isNotEmpty(), view.synced)
    // Synced files and the copies opened from share links, one list.
    val all = remember(view.library, shared.entries) { view.library + shared.entries }
    // The sync loop reads on launch and on foreground; opening the page also asks once, so it is never older than this visit.
    LaunchedEffect(Unit) { runCatching { sync() } }
    LaunchedEffect(all, pendingKey) {
        val key = pendingKey ?: return@LaunchedEffect
        all.firstOrNull { it.key == key }?.let { opened = it; pendingKey = null }
    }
    // A file that leaves while it is open closes the viewer.
    LaunchedEffect(all) { opened?.let { o -> if (all.none { it.key == o.key }) opened = null } }
    // A share link's copy is kept: it opens, and the card fades over it.
    LaunchedEffect(opening?.opened, all) {
        val key = opening?.opened ?: return@LaunchedEffect
        val e = all.firstOrNull { it.key == key } ?: return@LaunchedEffect
        opened = e
        delay(150)
        onOpeningClosed()
    }
    // The welcome comes the first time Library lists files, never over a file or a link on its way in.
    val welcomes = LibraryTour.welcomes(toured, page is LibraryPage.Entries, all.size, opening != null) && opened == null && pendingKey == null
    LaunchedEffect(welcomes) { if (welcomes) visiting = true }
    LaunchedEffect(skipped) { if (skipped) { delay(TOAST_MS); skipped = false } }
    BackHandler(enabled = opened != null) { opened = null }
    // What people with Can edit saved comes in while Library is on screen: at most every minute, sooner with such a file open.
    val lifecycle = LocalLifecycleOwner.current
    val sharedOpen = opened?.let { view.shares[it.key] } != null
    if (sharing != null && view.shares.isNotEmpty()) LaunchedEffect(sharedOpen, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(if (sharedOpen) SharedEdits.LOOK_EVERY_MS else SharedEdits.CHECK_EVERY_MS)
                sharing.scope.launch { sharing.shares.refreshAll() }
            }
        }
    }
    // An edit from someone a file was shared with says so, and can be taken back out.
    var arrival by remember { mutableStateOf<ShareDone?>(null) }
    var watching by remember { mutableStateOf<String?>(null) }
    val res = LocalResources.current
    if (sharing != null) LaunchedEffect(sharing) {
        val edits = sharing.shares.edits
        edits.arrivals.collect { a ->
            // Watched live, it is on screen as it happens.
            if (a.theirs && a.copy.own != null && a.copy.id != watching) arrival = ShareDone(
                res.getString(R.string.library_edit_arrived, sharing.cloud.view.value.library.firstOrNull { it.key == a.copy.own }?.name ?: a.copy.name),
                undo = { edits.undo(a); true }, undone = R.string.library_edit_undone,
            )
        }
    }
    // Back on a link that could not open closes its card.
    BackHandler(enabled = opening?.problem != null) { onOpeningClosed() }

    Box(Modifier.fillMaxSize()) {
    Scaffold(
        // Under the welcome and the tour, nothing here is on screen to read or reach.
        modifier = if (visiting) Modifier.clearAndSetSemantics {} else Modifier,
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.library_title), style = MaterialTheme.typography.titleLarge) },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("library.back")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.library_back), tint = p.inkSoft)
                    }
                },
                actions = {
                    if (page is LibraryPage.Entries && all.isNotEmpty()) Box {
                        IconButton(onClick = { menu = true }, modifier = Modifier.testTag("library.more")) {
                            Icon(Icons.Filled.MoreHoriz, contentDescription = stringResource(R.string.library_more), tint = p.inkSoft)
                        }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = p.surface2, shape = RoundedCornerShape(12.dp)) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.library_watch_tour)) }, leadingIcon = { Icon(Icons.Filled.Replay, contentDescription = null, tint = p.inkSoft) },
                                onClick = { menu = false; skipped = false; visiting = true }, modifier = Modifier.testTag("library.tour.again"),
                            )
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.library_cloud_sync)) }, leadingIcon = { Icon(Icons.Outlined.CloudSync, contentDescription = null, tint = p.inkSoft) },
                                onClick = { menu = false; onCloud() }, modifier = Modifier.testTag("library.more.sync"),
                            )
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            when (val pg = page) {
                // Without sync, the copies opened from share links still list, above what Library needs.
                is LibraryPage.Needs -> WithShared(shared.entries, store, { opened = it }) { NeedsPage(pg, onCloud) }
                LibraryPage.Loading -> WithShared(shared.entries, store, { opened = it }) { RowsSkeleton(Modifier.padding(horizontal = 20.dp).testTag("library.loading")) }
                LibraryPage.Failed -> WithShared(shared.entries, store, { opened = it }) { Message(stringResource(R.string.library_failed), "library.failed") }
                is LibraryPage.Entries -> {
                    val empty = pg.empty && shared.entries.isEmpty()
                    val sharedWords = stringResource(R.string.library_shared_with_you)
                    val groups = remember(all, query, shelf.built, sharedWords) { LibraryShelf.groups(all, query, sharedWords, shelf.built) }
                    // A new search starts at its first match.
                    LaunchedEffect(query) { list.scrollToItem(0) }
                    Column(Modifier.fillMaxSize()) {
                        if (!empty) {
                            SearchField(query) { query = it }
                            if (groups.size > 1) ShelfChips(groups, shelf, list, still)
                        }
                        PullToRefreshBox(
                            isRefreshing = refreshing,
                            onRefresh = {
                                scope.launch {
                                    refreshing = true
                                    try { sync() } finally { refreshing = false }
                                }
                            },
                            modifier = Modifier.weight(1f),
                        ) {
                            when {
                                empty -> Message(stringResource(R.string.library_empty), "library.empty")
                                groups.isEmpty() -> Message(stringResource(R.string.library_no_match), "library.noMatch")
                                else -> ShelfList(groups, shelf, list, still, picture, onOpen = { opened = it }, people = { view.shares[it.key]?.people.orEmpty() })
                            }
                        }
                    }
                }
            }
            opened?.let { e ->
                LibraryViewer(e, store, shared.copy(e), shared.own(e), shared.file, sharing, view.signedIn, view.shares[e.key]?.people.orEmpty(), still, onRemove = { id -> scope.launch { runCatching { shared.remove(id) } } }, onWatching = { watching = it }, record = view.shares[e.key], onClose = { opened = null })
            }
            if (sharing != null) arrival?.let { d -> ShareDoneToast(d, sharing, Modifier.align(Alignment.BottomCenter).imePadding().padding(20.dp)) { arrival = it } }
            opening?.let { o -> SharedLoader(o, sharing, onClose = onOpeningClosed) }
            AnimatedVisibility(
                skipped, Modifier.align(Alignment.BottomCenter).padding(20.dp),
                enter = fadeIn(tween(200)) + slideInVertically(tween(200)) { if (still) 0 else it / 4 }, exit = fadeOut(tween(200)),
            ) { LibraryToast(stringResource(R.string.library_tour_toast), Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("library.toast")) }
        }
    }
    if (visiting) LibraryFirstVisit(all, picture, still, writingTogether = view.account?.writingTogether == true) { skip ->
        onToured()
        visiting = false
        skipped = skip
    }
    }
}

private const val TOAST_MS = 4_000L

/** The copies opened from share links, under their heading, above [rest] (a page without synced files). */
@Composable
private fun WithShared(entries: List<LibraryEntry>, store: LibraryFileStore, onOpen: (LibraryEntry) -> Unit, rest: @Composable () -> Unit) {
    if (entries.isEmpty()) {
        rest()
        return
    }
    val p = Nekko.palette
    Column(Modifier.fillMaxSize()) {
        Text(
            stringResource(R.string.library_shared_with_you), style = MaterialTheme.typography.titleSmall, color = p.inkSoft,
            modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 8.dp).testTag("library.shared.heading"),
        )
        Column(Modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState()).testTag("library.shared.list")) {
            entries.sortedByDescending { it.modifiedAt }.forEach { e ->
                EntryRow(e, store) { onOpen(e) }
                SlimDivider()
            }
        }
        Box(Modifier.weight(1f)) { rest() }
    }
}

@Composable
private fun Message(text: String, tag: String) {
    val p = Nekko.palette
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp).testTag(tag)) {
        Text(text, style = MaterialTheme.typography.bodyLarge, color = p.inkSoft)
    }
}

@Composable
private fun SearchField(query: String, onQuery: (String) -> Unit) {
    val p = Nekko.palette
    TextField(
        value = query,
        onValueChange = onQuery,
        placeholder = { Text(stringResource(R.string.library_search)) },
        leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null, tint = p.inkFaint) },
        singleLine = true,
        colors = TextFieldDefaults.colors(
            focusedContainerColor = p.surface2, unfocusedContainerColor = p.surface2,
            focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
        ),
        shape = RoundedCornerShape(24.dp),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).heightIn(min = 48.dp).testTag("library.search"),
    )
}

@Composable
private fun EntryRow(e: LibraryEntry, store: LibraryFileStore, onOpen: () -> Unit) {
    val p = Nekko.palette
    val kind = stringResource(kindLabel(e.kind))
    val date = remember(e.modifiedAt) { DateUtils.getRelativeTimeSpanString(e.modifiedAt.toLong(), System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString() }
    // A copy from a share link says so where a chat's name would be.
    val sharedWithYou = stringResource(R.string.library_shared_with_you)
    val isShared = SharedLinks.isShared(e)
    val chat = if (isShared) sharedWithYou else e.chat
    val description = if (isShared) stringResource(R.string.library_shared_row_description, e.name, kind, date)
    else stringResource(R.string.library_row_description, e.name, kind, e.device.ifBlank { "?" }, date)
    val line = listOf(e.device, chat, date).filter { it.isNotBlank() }.joinToString(" \u00b7 ")
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .clickable(role = Role.Button, onClick = onOpen)
            .padding(horizontal = 20.dp, vertical = 8.dp)
            // Before clearAndSetSemantics, which would clear a tag that came after it.
            .testTag("library.row")
            .clearAndSetSemantics { contentDescription = description },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Thumbnail(e, store, 48)
        Column(Modifier.weight(1f)) {
            Text(e.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(line, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** The thumbnail the computer made, in a square of [size]; a kind glyph when there is none. */
@Composable
private fun Thumbnail(e: LibraryEntry, store: LibraryFileStore, size: Int) =
    LibraryPicture(e, { store.thumbBytes(it.key) }, Modifier.size(size.dp).clip(RoundedCornerShape(8.dp)))

// ---- What Library needs ----

@Composable
private fun NeedsPage(page: LibraryPage.Needs, onCloud: () -> Unit) {
    val p = Nekko.palette
    val context = LocalContext.current
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp).testTag("library.needs"), verticalArrangement = Arrangement.spacedBy(20.dp)) {
        Text(stringResource(R.string.library_needs_title), style = MaterialTheme.typography.titleMedium, color = p.ink)
        // Way one: Nekko Cloud.
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.library_cloud_title), style = MaterialTheme.typography.titleSmall, color = p.inkSoft)
            when (page.state) {
                LibraryNeed.NO_PLAN, LibraryNeed.NOT_SWITCHED_ON ->
                    Text(stringResource(R.string.library_plan_line), style = MaterialTheme.typography.bodyLarge, color = p.ink)
                else -> {
                    Text(stringResource(R.string.library_cloud_body), style = MaterialTheme.typography.bodyLarge, color = p.ink)
                    val state = when (page.state) {
                        LibraryNeed.NOT_SET_UP -> R.string.library_state_set_up
                        LibraryNeed.NEEDS_JOIN -> R.string.library_state_join
                        LibraryNeed.AWAITING_APPROVAL -> R.string.library_state_waiting
                        else -> null
                    }
                    state?.let { Text(stringResource(it), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.testTag("library.needs.state")) }
                }
            }
            when (page.action) {
                LibraryAction.SIGN_IN -> ActionLink(stringResource(R.string.panel_sign_in), "library.action.signIn", onCloud)
                LibraryAction.OPEN_SYNC -> ActionLink(stringResource(R.string.library_open_sync), "library.action.sync", onCloud)
                LibraryAction.MANAGE_BILLING -> ActionLink(stringResource(R.string.account_manage_billing), "library.action.billing") { openUrl(context, "https://nekkoagent.com/account") }
            }
        }
        // Way two: a server of your own.
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.library_own_title), style = MaterialTheme.typography.titleSmall, color = p.inkSoft)
            Text(stringResource(R.string.library_own_body), style = MaterialTheme.typography.bodyLarge, color = p.ink)
            ActionLink(stringResource(R.string.library_how_to), "library.howTo") { openUrl(context, ARTIFACT_SERVER_README) }
        }
    }
}

@Composable
private fun ActionLink(text: String, tag: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.heightIn(min = 48.dp).testTag(tag)) {
        Text(text, color = Nekko.palette.accent, style = MaterialTheme.typography.bodyLarge)
    }
}

private fun openUrl(context: Context, url: String) {
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    } catch (_: ActivityNotFoundException) { /* no browser */ }
}

// ---- The viewer: read-only, but for a file shared with Can edit ----

/** Longer text than this scrolls and types too slowly in one field on a phone. */
private const val MAX_EDIT = 100_000L

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LibraryViewer(
    e: LibraryEntry,
    store: LibraryFileStore,
    /** Set for a copy opened from a share link: with View on the web and Remove from Library instead of Share, and Edit with Can edit. */
    shared: SharedCopy?,
    /** Set for a file shared from here once someone changed it: the shared version, shown in place of the synced file. */
    own: SharedCopy?,
    sharedFile: (String) -> File?,
    sharing: LibrarySharing?,
    signedIn: Boolean,
    /** Who it is shared with, from here. */
    people: List<SharePerson>,
    still: Boolean,
    onRemove: (String) -> Unit,
    /** The share being edited together on this page, or null. */
    onWatching: (String?) -> Unit,
    /** Set for a file shared from here. */
    record: ShareRecord?,
    onClose: () -> Unit,
) {
    val p = Nekko.palette
    val context = LocalContext.current
    val kind = LibraryGate.viewer(e)
    val copy = shared ?: own
    // What is on disk changes under the same name: the version read is part of what a page is drawn from.
    val version = copy?.let { "${it.id} ${it.keptAt} ${it.size}" } ?: e.modifiedAt.toString()
    val file = remember(e.key, version) { copy?.let { sharedFile(it.id) } ?: store.fileOrNull(e.key) }
    val scope = rememberCoroutineScope()
    var note by remember { mutableStateOf<String?>(null) }
    val noApp = stringResource(R.string.library_no_app)
    // Sharing with people: one sheet for this file, kept while a Send is still going when the sheet is closed.
    val shares = sharing?.takeIf { shared == null && file != null }
    var sheet by remember(e.key) { mutableStateOf<ShareSheet?>(null) }
    var sheetUp by remember(e.key) { mutableStateOf(false) }
    var done by remember(e.key) { mutableStateOf<ShareDone?>(null) }
    val share = { s: LibrarySharing ->
        done = null
        if (sheet?.view?.value?.busy != true) sheet = ShareSheet(e, s.shares)
        sheetUp = true
    }

    // Can edit, and what looking for newer versions found.
    val edits = sharing?.shares?.edits
    val check = edits?.results?.collectAsStateWithLifecycle()?.value?.get(copy?.id)
    val mayEdit = shared != null && edits != null && signedIn && file != null && SharedEdits.canEdit(shared)
    val unsent by produceState(false, copy, check) { value = copy != null && edits?.isUnsent(copy.id) == true }
    val held = shared != null && isHeld(check, unsent)
    var editing by remember(e.key) { mutableStateOf<SharedEditing?>(null) }
    /** The text was opened to type in, so the keyboard comes with it. */
    var typing by remember(e.key) { mutableStateOf(false) }
    var discard by remember(e.key) { mutableStateOf(false) }
    val tooLong = stringResource(R.string.library_edit_too_long)
    val elsewhere = stringResource(R.string.library_live_conflict)
    // Editing together (#5722): someone who can edit writes there, and whoever views or shared it from here watches.
    // The file on the computer is the owner's, so this phone doesn't write to it.
    val target = when {
        edits == null || sharing.live == null || !signedIn || file == null || held || (copy?.size ?: e.size) > MAX_EDIT -> null
        shared != null && SharedEdits.editable(shared.name, SharedLinks.kindOf(shared.name)) -> LiveTarget(shared.id, shared.key, mayEdit)
        shared == null && record != null && SharedEdits.editable(e.path, e.kind) -> LiveTarget(record.id, record.key, false)
        else -> null
    }
    // The text as it is written is open, to type in or to follow someone in.
    var written by remember(e.key) { mutableStateOf(false) }
    val here by rememberUpdatedState(file)
    val live = remember(e.key, target) {
        if (target == null || sharing == null || edits == null) return@remember null
        lateinit var seat: LiveEditing
        seat = LiveEditing(target, edits, sharing.live!!, sharing.scope, sharing.liveTimes, saved = { withContext(Dispatchers.IO) { runCatching { here?.readText() }.getOrNull() } }, events = object : LiveEditing.Events {
            override fun joined() {
                // Can edit was just taken away: that editor closes by itself.
                val ed = editing?.takeIf { target.writes } ?: return
                seat.takeOver(ed.handOver(), ed.value)
                written = true
                editing = null
            }
            override fun over(value: TextFieldValue, lost: Boolean) {
                // Typing goes on in the ordinary editor, from the copy the room left.
                if (written && target.writes) editing = SharedEditing(target.id, edits, sharing.scope, value.text, value.selection)
                written = false
                // The role may be what changed.
                if (!lost && shared != null) sharing.scope.launch { edits.sync(target.id) }
            }
            override fun conflict() { note = elsewhere }
        })
        seat
    }
    DisposableEffect(live) { live?.join(); onDispose { live?.leave() } }
    LifecycleEventEffect(Lifecycle.Event.ON_START) { live?.back() }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { live?.away() }
    val together = live?.takeIf { it.on }
    DisposableEffect(together) { onWatching(together?.target?.id); onDispose { onWatching(null) } }
    val open = editing != null || (written && together != null)
    val finish = {
        editing?.let { it.also { ed -> sharing?.scope?.launch { ed.close(); if (editing === ed) editing = null } } }
        if (written) { written = false; live?.follow(null); live?.save() }
    }
    val lifecycle = LocalLifecycleOwner.current
    if (edits != null && shared != null) LaunchedEffect(shared.id, mayEdit, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            sharing.scope.launch { edits.look(shared.id) }
            while (mayEdit) {
                delay(SharedEdits.LOOK_EVERY_MS)
                sharing.scope.launch { edits.look(shared.id, SharedEdits.LOOK_EVERY_MS) }
            }
        }
    }
    // Can edit was taken away: what is typed is kept here, and the page says so.
    LaunchedEffect(mayEdit) { if (!mayEdit) finish() }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { editing?.flush() }
    DisposableEffect(e.key) { onDispose { finish() } }
    BackHandler(enabled = open) { finish() }
    LaunchedEffect(note) { if (note == tooLong || note == elsewhere) { delay(if (note == elsewhere) 2 * TOAST_MS else TOAST_MS); note = null } }
    val res = LocalResources.current
    val choose = { which: Keep ->
        if (edits != null && copy != null) sharing.scope.launch {
            if (own != null) sharing.shares.choose(e, which) else {
                val mine = edits.copies.read(copy.id)?.text
                val result = edits.sync(copy.id, which)
                if (which == Keep.THEIRS && result == CopyCheck.Current && mine != null) done = ShareDone(
                    res.getString(R.string.library_edit_theirs_now), undo = { edits.replace(copy.id, mine); true }, undone = R.string.library_edit_yours_back,
                )
            }
        }
        Unit
    }
    // The shared version differs from the computer's file, or both changed the same lines.
    val differs by produceState(false, own, e.modifiedAt) {
        value = own != null && withContext(Dispatchers.IO) { runCatching { store.fileOrNull(e.key)?.readText()?.let(TextMerge::lf) != sharedFile(own.id)?.readText()?.let(TextMerge::lf) }.getOrDefault(false) }
    }
    // An image opens in the chat's own viewer, which has its own close and share.
    val photo = kind == LibraryGate.Viewer.IMAGE && file != null
    if (photo) {
        val url by produceState<String?>(null, e.key) { value = withContext(Dispatchers.IO) { dataUrl(e, file) } }
        url?.let {
            PhotoViewer(
                listOf(ViewerPhoto(it)), 0, label = { _: Int -> e.name }, onDismiss = onClose,
                share = shares?.let { s -> { ShareAction(people, Color.Black, Color.White) { share(s) } } },
                foot = shares?.let { s -> { done?.let { d -> ShareDoneToast(d, s) { n -> done = n } } } },
            )
        }
    } else     Column(Modifier.fillMaxSize().background(p.paper).testTag("library.viewer")) {
        TopAppBar(
            // The page is already below the status bar.
            windowInsets = WindowInsets(0),
            title = {
                Column {
                    Text(e.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (shared != null) Text(together?.let { liveLine(it) } ?: checkLine(check, held, mayEdit) ?: stringResource(R.string.library_shared_with_you), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = if (together != null) 2 else 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("library.viewer.shared"))
                    else if (together != null && together.people.isNotEmpty()) Text(liveLine(together), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("library.live.line"))
                    else if (e.device.isNotBlank()) Text(stringResource(R.string.library_from, e.device), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1)
                }
            },
            navigationIcon = {
                IconButton(onClick = onClose, modifier = Modifier.testTag("library.viewer.back")) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.library_back), tint = p.inkSoft)
                }
            },
            actions = {
                if (open && together?.target?.writes == true) {
                    IconButton(onClick = together::undo, enabled = together.canUndo, modifier = Modifier.testTag("library.live.undo")) {
                        Icon(Icons.AutoMirrored.Filled.Undo, contentDescription = stringResource(R.string.library_live_undo), tint = if (together.canUndo) p.inkSoft else p.inkFaint.copy(alpha = 0.4f))
                    }
                    IconButton(onClick = together::redo, enabled = together.canRedo, modifier = Modifier.testTag("library.live.redo")) {
                        Icon(Icons.AutoMirrored.Filled.Redo, contentDescription = stringResource(R.string.library_live_redo), tint = if (together.canRedo) p.inkSoft else p.inkFaint.copy(alpha = 0.4f))
                    }
                }
                if (open) TextButton(onClick = finish, modifier = Modifier.heightIn(min = 48.dp).testTag("library.edit.done")) {
                    Text(stringResource(R.string.library_edit_done), color = p.accent, style = MaterialTheme.typography.bodyLarge)
                } else if (shared != null) {
                    if (mayEdit) IconButton(onClick = {
                        if (shared.size > MAX_EDIT) note = tooLong
                        else if (together != null) { typing = true; written = true }
                        else sharing.scope.launch { edits.copies.read(shared.id)?.let { editing = SharedEditing(shared.id, edits, sharing.scope, it.text) } }
                    }, modifier = Modifier.testTag("library.edit")) {
                        Icon(Icons.Outlined.Edit, contentDescription = stringResource(R.string.library_edit), tint = p.inkSoft)
                    }
                    // The link's page, and forgetting the copy.
                    IconButton(onClick = { openUrl(context, shared.link.web) }, modifier = Modifier.testTag("library.shared.web")) {
                        Icon(Icons.Outlined.Language, contentDescription = stringResource(R.string.library_shared_web), tint = p.inkSoft)
                    }
                    IconButton(onClick = { if (unsent && together == null) discard = true else { onRemove(shared.id); onClose() } }, modifier = Modifier.testTag("library.shared.remove")) {
                        Icon(Icons.Outlined.Delete, contentDescription = stringResource(R.string.library_shared_remove), tint = p.inkSoft)
                    }
                } else if (shares != null) ShareAction(people, p.paper, p.inkSoft) { share(shares) }
                else if (file != null) IconButton(onClick = {
                    scope.launch { if (!shareFile(context, e, file, send = true)) note = noApp }
                }, modifier = Modifier.testTag("library.share")) {
                    Icon(Icons.Filled.Share, contentDescription = stringResource(R.string.library_share), tint = p.inkSoft)
                }
            },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
        )
        if (together != null) LiveFaces(together) { who ->
            // Carets are in the text as it is written, so following opens that.
            if (who != null && !written) { typing = false; written = true }
            together.follow(who)
        }
        if (held) HeldBanner(check, choose) { scope.launch { if (file != null && !shareFile(context, e, file, send = true)) note = noApp } }
        else if (own != null && (differs || check == CopyCheck.Conflict)) OwnBanner(e.device.ifBlank { "?" }, check == CopyCheck.Conflict, choose) {
            sharing?.scope?.launch {
                val shares = sharing.shares
                val everyone = sharing.cloud.view.value.shares[e.key] != null
                shares.useComputers(e)?.let { undo ->
                    done = ShareDone(res.getString(if (everyone) R.string.library_edit_computers_now else R.string.library_edit_computers_here), undo = { undo(); true }, undone = R.string.library_edit_edits_back)
                }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            val ordinary = editing
            val now = liveText(together)
            if (open) SharedEditor(
                ordinary?.value ?: together!!.value, { v -> editing?.change(v) ?: together?.change(v) }, together, readOnly = ordinary == null && together?.target?.writes != true,
                typing = ordinary != null || typing, markdown = kind == LibraryGate.Viewer.MARKDOWN, plain = e.path.endsWith(".txt", ignoreCase = true), still = still,
            )
            else when {
                kind == LibraryGate.Viewer.THUMB_ONLY -> ThumbOnly(e, store, R.string.library_too_big)
                file == null -> ThumbOnly(e, store, R.string.library_not_here)
                else -> when (kind) {
                    LibraryGate.Viewer.MARKDOWN -> TextBody(file, version, now) { MarkdownText(it, p.ink, Modifier.padding(20.dp)) }
                    LibraryGate.Viewer.DIAGRAM -> TextBody(file, version, now) { MarkdownText("```mermaid\n$it\n```", p.ink, Modifier.padding(20.dp)) }
                    LibraryGate.Viewer.TABLE -> TextBody(file, version, now) { MarkdownText(csvTable(it), p.ink, Modifier.padding(20.dp)) }
                    LibraryGate.Viewer.TEXT -> TextBody(file, version, now) {
                        SelectionContainer { Text(it, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = p.ink, modifier = Modifier.padding(20.dp)) }
                    }
                    // While others type, a page is loaded again for each stored version, not each pause.
                    LibraryGate.Viewer.WEB -> key(if (together != null && copy != null) "${copy.id} ${copy.revision}" else version) { LocalPage(e, file) }
                    else -> OfficeBody(e, file, onNote = { note = it })
                }
            }
            if (open) together?.let { LiveFollowBar(it, still) }
            if (sharing != null) done?.let { d -> ShareDoneToast(d, sharing, Modifier.align(Alignment.BottomCenter).imePadding().padding(20.dp)) { done = it } }
            note?.let { n -> Text(n, color = if (n == tooLong || n == elsewhere) p.inkSoft else p.danger, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.align(Alignment.BottomCenter).padding(20.dp).testTag("library.note")) }
        }
    }
    if (discard && shared != null) DiscardDialog(e.name, onRemove = { discard = false; onRemove(shared.id); onClose() }) { discard = false }
    val up = sheet
    if (sheetUp && up != null && shares != null && file != null) LibraryShareSheet(
        up, shares, still, onDismiss = { sheetUp = false }, onDone = { done = it },
        onSendCopy = { scope.launch { if (!shareFile(context, e, file, send = true)) { sheetUp = false; note = noApp } } },
    )
}

/** Share, with the faces of the people it is shared with beside it. */
@Composable
private fun ShareAction(people: List<SharePerson>, ring: Color, tint: Color, onShare: () -> Unit) = Row(verticalAlignment = Alignment.CenterVertically) {
    ShareFaces(people, ring)
    IconButton(onClick = onShare, modifier = Modifier.testTag("library.share")) { Icon(Icons.Filled.Share, contentDescription = stringResource(R.string.library_share), tint = tint) }
}

/** The file's text, read off the main thread and capped, drawn by [content]. */
@Composable
private fun TextBody(file: File, version: String, live: String?, content: @Composable (String) -> Unit) {
    val kept by produceState<String?>(null, file, version) { value = withContext(Dispatchers.IO) { runCatching { shown(file.readText()) }.getOrNull() ?: "" } }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) { (live?.let(::shown) ?: kept)?.let { content(it) } }
}

private fun shown(text: String) = if (text.length > 200_000) text.take(200_000) + "\n…" else text

/** A CSV as a Markdown table (the first 200 rows), so it draws with the chat's own table. */
internal fun csvTable(csv: String): String {
    val rows = parseCsv(csv).take(201)
    if (rows.isEmpty()) return ""
    val width = rows.maxOf { it.size }.coerceAtMost(12)
    fun cell(r: List<String>, i: Int) = r.getOrElse(i) { "" }.replace("|", "\\|").replace("\n", " ")
    val sb = StringBuilder()
    sb.append("| ").append((0 until width).joinToString(" | ") { cell(rows[0], it) }).append(" |\n")
    sb.append("|").append(" --- |".repeat(width)).append("\n")
    rows.drop(1).forEach { r -> sb.append("| ").append((0 until width).joinToString(" | ") { cell(r, it) }).append(" |\n") }
    return sb.toString()
}

internal fun parseCsv(text: String): List<List<String>> {
    val rows = mutableListOf<List<String>>()
    var row = mutableListOf<String>()
    val cell = StringBuilder()
    var quoted = false
    var i = 0
    fun endCell() { row.add(cell.toString()); cell.clear() }
    fun endRow() { endCell(); if (row.any { it.isNotEmpty() } || row.size > 1) rows.add(row); row = mutableListOf() }
    while (i < text.length && rows.size < 400) {
        val c = text[i]
        when {
            quoted && c == '"' && text.getOrNull(i + 1) == '"' -> { cell.append('"'); i++ }
            c == '"' -> quoted = !quoted
            !quoted && c == ',' -> endCell()
            !quoted && c == '\n' -> endRow()
            !quoted && c == '\r' -> {}
            else -> cell.append(c)
        }
        i++
    }
    if (cell.isNotEmpty() || row.isNotEmpty()) endRow()
    return rows
}

/**
 * A page or a design: the app's isolated preview web view, with a loader that answers only this one file from disk.
 * No network (the web view answers every request itself and refuses all but its own hosts), no file or content access,
 * and any other path the page asks for is refused.
 */
@Composable
private fun LocalPage(e: LibraryEntry, file: File) {
    val path = e.path.replace('\\', '/')
    val source = remember(e.key, e.modifiedAt) {
        val loader = PreviewLoader(read = { req ->
            val asked = (req.args.getOrNull(1) as? JsonPrimitive)?.content?.replace('\\', '/')
            if (asked != path) throw RelayException("Not part of this artifact.")
            withContext(Dispatchers.IO) { artifactJson(path, e.name, file) }
        })
        PreviewSource("library", loader, PreviewUrls.artifactUrl(path), null)
    }
    var web by remember { mutableStateOf<android.webkit.WebView?>(null) }
    AndroidView(
        factory = { ctx -> PreviewWeb.create(ctx, source, interactive = true, onState = { }).also { web = it } },
        modifier = Modifier.fillMaxSize().testTag("library.web"),
    )
    DisposableEffect(source) { onDispose { web?.let(PreviewWeb::dispose) } }
}

/** The one artifact as `artifact:read` answers: text as text, anything else as base64. */
private fun artifactJson(path: String, name: String, file: File): JsonElement {
    val bytes = file.readBytes()
    val mime = PreviewUrls.mime(path)
    val text = mime.startsWith("text/") || mime == "image/svg+xml" || mime == "application/json"
    return JsonObject(buildMap {
        put("path", JsonPrimitive(path)); put("name", JsonPrimitive(name)); put("mime", JsonPrimitive(mime)); put("size", JsonPrimitive(bytes.size))
        if (text) { put("kind", JsonPrimitive("text")); put("content", JsonPrimitive(bytes.toString(Charsets.UTF_8))) }
        else { put("kind", JsonPrimitive("binary")); put("base64", JsonPrimitive(java.util.Base64.getEncoder().encodeToString(bytes))) }
    })
}

@Composable
private fun OfficeBody(e: LibraryEntry, file: File, onNote: (String?) -> Unit) {
    val p = Nekko.palette
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val noApp = stringResource(R.string.library_no_app)
    Column(Modifier.fillMaxSize().padding(20.dp).testTag("library.office"), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Text(stringResource(R.string.library_office_note), style = MaterialTheme.typography.bodyLarge, color = p.inkSoft)
        TextButton(onClick = {
            scope.launch { if (!shareFile(context, e, file, send = false)) onNote(noApp) }
        }, modifier = Modifier.heightIn(min = 48.dp).testTag("library.openWith")) {
            Text(stringResource(R.string.library_open_with), color = p.accent, style = MaterialTheme.typography.bodyLarge)
        }
    }
}

@Composable
private fun ThumbOnly(e: LibraryEntry, store: LibraryFileStore, message: Int) {
    val p = Nekko.palette
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp).testTag("library.thumbOnly"), verticalArrangement = Arrangement.spacedBy(20.dp)) {
        if (e.hasThumb) Thumbnail(e, store, 160)
        Text(stringResource(message, e.device.ifBlank { "?" }), style = MaterialTheme.typography.bodyLarge, color = p.inkSoft)
    }
}

// ---- Handing a file to another app ----

private fun dataUrl(e: LibraryEntry, file: File): String? = runCatching {
    "data:${mimeOf(e).takeIf { it.startsWith("image/") } ?: "image/png"};base64," + java.util.Base64.getEncoder().encodeToString(file.readBytes())
}.getOrNull()

private fun mimeOf(e: LibraryEntry): String =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(e.path.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

/**
 * Hands the file to the system: one copy under its real name in the cache, shared through the app's FileProvider and
 * replaced by the next one. [send] is the share sheet; otherwise the system's open-with. False when nothing can take it.
 */
private suspend fun shareFile(context: Context, e: LibraryEntry, file: File, send: Boolean): Boolean {
    val uri = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "library-share").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val name = e.path.substringAfterLast('/').substringAfterLast('\\').ifBlank { "file" }.replace(Regex("[^A-Za-z0-9._ -]"), "_")
        val copy = File(dir, name)
        file.copyTo(copy, overwrite = true)
        FileProvider.getUriForFile(context, "${context.packageName}.photos", copy)
    }
    val mime = mimeOf(e)
    return try {
        val intent = if (send) Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri)
        else Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
        context.startActivity(Intent.createChooser(intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), null))
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (c: CancellationException) {
        throw c
    }
}
