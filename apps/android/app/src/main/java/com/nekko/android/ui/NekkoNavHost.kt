package com.nekko.android.ui

import androidx.compose.ui.res.stringResource
import com.nekko.android.R
import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.saveable.rememberSaveable
import com.nekko.android.data.FirstRun
import com.nekko.android.ui.screens.FirstRunIntro
import kotlinx.coroutines.flow.first
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import com.nekko.android.data.ModelPick
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.nekko.android.DeepLink
import com.nekko.android.share.ShareInbox
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.NewChatDefaults
import com.nekko.android.voice.AndroidMic
import com.nekko.android.voice.Dictation
import com.nekko.android.data.PhonePrefs
import com.nekko.android.ui.settings.SimpleModeScreen
import com.nekko.android.haptics.AndroidHaptics
import com.nekko.android.data.ThemePrefs
import com.nekko.android.ui.files.FilesScreen
import com.nekko.android.ui.files.LogsScreen
import com.nekko.android.ui.screens.ProvidersScreen
import com.nekko.android.ui.screens.TailscaleSetupSheet
import com.nekko.android.ui.screens.AutomationQuestionScreen
import com.nekko.android.ui.screens.AutomationsScreen
import com.nekko.android.ui.components.NextUpPanelHost
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.screens.UsageScreen
import com.nekko.android.ui.screens.ChatsScreen
import com.nekko.android.ui.screens.ComputerScreen
import com.nekko.android.ui.screens.ComputersScreen
import com.nekko.android.ui.screens.NewChatScreen
import com.nekko.android.ui.screens.PairScreen
import com.nekko.android.ui.screens.SettingsScreen
import com.nekko.android.ui.settings.LicensesScreen
import com.nekko.android.ui.settings.SettingsDeps
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.Box
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import com.nekko.android.data.DEFAULT_COMPUTER_NAME
import com.nekko.android.ui.components.PairSuccessOverlay
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.nekko.android.data.PaneLayouts
import com.nekko.android.monitors.MonitorsViewModel
import com.nekko.android.ui.panes.PaneChatChoice
import com.nekko.android.ui.panes.PaneLabels
import com.nekko.android.ui.panes.PaneSlot
import com.nekko.android.ui.panes.PanesHost
import com.nekko.android.ui.panes.PanesViewModel
import com.nekko.android.ui.panes.WindowPosture
import com.nekko.android.ui.panes.rememberWindowPosture
import com.nekko.android.ui.screens.MonitorsScreen
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.util.plainText
import com.nekko.protocol.Activity
import com.nekko.protocol.PaneContent
import com.nekko.protocol.PaneMode
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

object Routes {
    const val CHATS = "chats"
    const val PHONE = "phone?chat={chat}&open={open}"
    const val VOICE = "voice"
    const val CHAT = "chat/{id}"
    const val NEW = "new?kind={kind}&attach={attach}"
    const val NEW_WITH_ATTACHMENT = "new?attach=true"
    const val PAIR = "pair?link={link}"
    const val COMPUTERS = "computers"
    const val COMPUTER = "computers/{id}"
    const val FLEET_SETUP = "fleet-setup"
    fun computer(id: String) = "computers/${Uri.encode(id)}"
    const val SETTINGS = "settings"
    const val LICENSES = "settings/licenses"
    const val MONITORS = "monitors"
    const val AUTOMATIONS = "settings/automations"
    /** What one waiting run asks, and the answer (#5806). */
    const val AUTOMATION_QUESTION = "automation/{computer}/{run}"
    fun automationQuestion(computerId: String, runId: String) = "automation/${Uri.encode(computerId)}/${Uri.encode(runId)}"
    const val USAGE = "settings/usage"
    const val FILES = "settings/files"
    /** Library: the artifacts synced through Nekko Cloud (#4388). */
    const val LIBRARY = "library"
    /** Library with one record's viewer open: Open in Library on a chat's card (#5181). */
    const val LIBRARY_OPEN = "library/open?key={key}"
    fun libraryOpen(key: String) = "library/open?key=${Uri.encode(key)}"
    const val LOGS = "settings/logs"
    const val PROVIDERS = "settings/providers"
    const val CONNECTORS = "settings/connectors"
    const val PULL_REQUESTS = "pull-requests"
    const val SIMPLE_MODE = "settings/simple"
    const val CUSTOMIZE = "settings/customize"
    const val PERMISSIONS = "settings/permissions"
    const val CLOUD = "settings/cloud"
    const val ACCOUNT = "settings/account"
    const val ACCOUNT_SESSIONS = "settings/account/sessions"
    const val ACCOUNT_CLOSE = "settings/account/close"
    const val ACCOUNT_DELETE = "settings/account/delete"

    /** New chat, opened on [kind] (a Photo or Video row of a chat's **+**) or as an agent chat. */
    fun new(kind: com.nekko.protocol.NewChatKind? = null) = if (kind == null) "new" else "new?kind=${kind.wire}"
    fun chat(id: String) = "chat/${Uri.encode(id)}"
    /** This phone's chats, opened on [chat] when one is given (a row of the chat list, #2108). */
    fun phone(chat: String? = null) = if (chat == null) "phone" else "phone?chat=${Uri.encode(chat)}"
    /** This phone's providers (Settings → Models on This phone, #2940); [add] opens Add provider on them. */
    fun phoneProviders(add: Boolean = false) = "phone?open=${if (add) "add" else "providers"}"
    /** One of this phone's providers, on its own page (#2939). */
    fun phoneProvider(id: String) = "phone?open=${Uri.encode("provider:$id")}"
    fun pair(link: String? = null) = if (link == null) "pair" else "pair?link=${Uri.encode(link)}"
}

@Composable
fun NekkoNavHost(
    repo: ComputersRepository,
    themePrefs: ThemePrefs,
    phonePrefs: PhonePrefs,
    shareInbox: ShareInbox,
    haptics: AndroidHaptics? = null,
    incomingLink: StateFlow<DeepLink?>,
    onLinkHandled: (DeepLink) -> Unit,
    nav: NavHostController = rememberNavController(),
) {
    // Folding phones: closed is today's one-column app; open shows two panes (PanesHost).
    val window = rememberWindowPosture()
    // "Start Talk in that chat" never outlives the app going to the background or locking.
    val talkOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    androidx.compose.runtime.DisposableEffect(talkOwner) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, e -> if (e == androidx.lifecycle.Lifecycle.Event.ON_STOP) com.nekko.android.voice.PendingTalk.clear() }
        talkOwner.lifecycle.addObserver(observer)
        onDispose { talkOwner.lifecycle.removeObserver(observer) }
    }
    val talkLock = com.nekko.android.lock.LocalAppLock.current
    val talkLocked = talkLock?.status?.collectAsStateWithLifecycle()?.value
    val talkCovered = talkLock?.covered?.collectAsStateWithLifecycle()?.value
    androidx.compose.runtime.LaunchedEffect(talkLocked, talkCovered) { if (talkLock?.locked == true || talkCovered == true) com.nekko.android.voice.PendingTalk.clear() }
    val mode = window.mode
    val panes: PanesViewModel = viewModel(key = "panes") { PanesViewModel(PaneLayouts(phonePrefs)) }
    // The panes follow the active computer; collected in an effect so composition never reads StateFlow.value.
    LaunchedEffect(repo) { repo.state.map { it.activeId }.distinctUntilChanged().collect { panes.attach(it) } }
    LaunchedEffect(mode) {
        val was = panes.onMode(mode)
        // Closing the phone returns to the one-column app on the pane that had the keyboard.
        if (was != null && was != PaneMode.ONE && mode == PaneMode.ONE && nav.currentDestination?.route == Routes.CHATS) {
            val l = panes.layout.value
            when (val c = l[l.zoomed ?: l.focused]) {
                is PaneContent.Chat -> c.id?.let { nav.navigate(Routes.chat(it)) }
                PaneContent.Monitors -> nav.navigate(Routes.MONITORS)
                PaneContent.Chats -> Unit
            }
        }
    }
    val paneLayout by panes.layout.collectAsStateWithLifecycle()
    // A chat or Monitors that left both panes stops listening; one that only moved keeps its state.
    LaunchedEffect(paneLayout.first.key, paneLayout.second.key) {
        panes.stores.keepOnly(setOf(paneLayout.first.key, paneLayout.second.key))
    }

    val link by incomingLink.collectAsStateWithLifecycle()
    LaunchedEffect(link) {
        val l = link ?: return@LaunchedEffect
        when (l) {
            is DeepLink.Pair -> nav.navigate(Routes.pair(l.raw)) { launchSingleTop = true }
            is DeepLink.Chat -> nav.navigate(Routes.chat(l.id)) { launchSingleTop = true }
            is DeepLink.Automation -> nav.navigate(Routes.automationQuestion(l.computerId, l.runId)) { launchSingleTop = true }
            is DeepLink.Computer -> nav.navigate(Routes.computer(l.id)) { launchSingleTop = true }
            // Over whatever is open; Back from New chat returns there.
            DeepLink.NewChat -> if (nav.currentDestination?.route != Routes.NEW) nav.navigate(Routes.new())
            DeepLink.Share -> nav.navigate(Routes.new()) { launchSingleTop = true }
            DeepLink.Talk -> nav.navigate(Routes.VOICE) { launchSingleTop = true }
            is DeepLink.OpenRouterKey, DeepLink.ChatGptSignedIn -> nav.navigate(Routes.phone()) { launchSingleTop = true }
            is DeepLink.CloudCallback -> nav.navigate(Routes.CLOUD) { launchSingleTop = true }
            is DeepLink.Shared -> nav.navigate(Routes.LIBRARY) { launchSingleTop = true }
            DeepLink.Dashboard -> nav.navigate(Routes.CHATS) { popUpTo(Routes.CHATS) { inclusive = true }; launchSingleTop = true }
        }
        onLinkHandled(l)
    }

    // Start fresh from Simple's "chat getting long" line: New chat opens on that chat's model.
    var freshPick by remember { mutableStateOf<ModelPick?>(null) }
    val startFresh: (ModelPick?) -> Unit = { freshPick = it; nav.navigate(Routes.new()) }

    // A phone paired before the first run existed never sees it.
    LaunchedEffect(repo) { FirstRun.atLaunch(phonePrefs, repo.state.first { it.ready }.computers.isNotEmpty()) }

    // A pairing just worked: celebrate over whatever screen is now underneath (PairSuccessOverlay).
    var justPaired by rememberSaveable { mutableStateOf<String?>(null) }
    // Paired over Tailscale (#2856): after the celebration, the steps that are left.
    var tailscaleSetup by rememberSaveable { mutableStateOf<String?>(null) }

    Box(Modifier.fillMaxSize()) {
        androidx.compose.runtime.CompositionLocalProvider(
            com.nekko.android.previews.LocalOpenInLibrary provides { key: String -> nav.navigate(Routes.libraryOpen(key)) },
        ) {
        // A chat just started takes New chat's place at once: its message is what moves.
        fun starting(to: androidx.navigation.NavBackStackEntry) =
            to.destination.route == Routes.CHAT && com.nekko.android.ui.chat.ChatStarts.of(to.arguments?.getString("id")) != null
        NavHost(
            navController = nav, startDestination = Routes.CHATS,
            enterTransition = { if (starting(targetState)) androidx.compose.animation.EnterTransition.None else androidx.compose.animation.fadeIn(androidx.compose.animation.core.tween(700)) },
            exitTransition = { if (starting(targetState)) androidx.compose.animation.ExitTransition.None else androidx.compose.animation.fadeOut(androidx.compose.animation.core.tween(700)) },
        ) {
            composable(Routes.VOICE) {
                val context = LocalContext.current
                val app = context.applicationContext as com.nekko.android.NekkoApp
                com.nekko.android.ui.screens.NekkoVoiceSheet(repo, phonePrefs, app.connection.card) {
                    nav.navigate(Routes.CHATS) { popUpTo(Routes.CHATS) { inclusive = true }; launchSingleTop = true }
                }
            }
            composable(
                Routes.PHONE,
                arguments = listOf(
                    androidx.navigation.navArgument("chat") { type = androidx.navigation.NavType.StringType; nullable = true; defaultValue = null },
                    androidx.navigation.navArgument("open") { type = androidx.navigation.NavType.StringType; nullable = true; defaultValue = null },
                ),
            ) { entry ->
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                val open = entry.arguments?.getString("open")
                NextUpPanelHost(repo, enabled = open == null) {
                    com.nekko.android.phone.PhoneScreen(app.phoneChats, startChat = entry.arguments?.getString("chat"), openProviders = open != null, addProvider = open == "add", startProvider = open?.removePrefix("provider:")?.takeIf { open.startsWith("provider:") }) { nav.popBackStack() }
                }
            }
            composable(Routes.CHATS) {
                val chatsPhone = (LocalContext.current.applicationContext as? com.nekko.android.NekkoApp)?.phoneChats?.state?.collectAsStateWithLifecycle()?.value
                Column(Modifier.fillMaxSize()) {
                    // Only while the beta setting is on (Settings → Beta).
                    if (chatsPhone?.available == true) {
                        androidx.compose.material3.TextButton(onClick = { nav.navigate(Routes.phone()) }, modifier = Modifier.padding(top = 24.dp)) { Text(stringResource(R.string.chats_this_phone)) }
                    }
                    Box(Modifier.weight(1f)) {
                        PhoneComputerHome(repo, phonePrefs, mode, window, panes, shareInbox, nav, startFresh)
                    }
                }
            }
            composable(Routes.MONITORS) {
                if (mode != PaneMode.ONE) {
                    // Opened (or the phone unfolded) on Monitors: it joins the panes beside the chat.
                    LaunchedEffect(Unit) {
                        panes.update { l ->
                            if (l.first == PaneContent.Monitors || l.second == PaneContent.Monitors) l
                            else l.replace(if (l[l.focused] is PaneContent.Chat) l.focused.other else l.focused, PaneContent.Monitors)
                        }
                        nav.onMain { backToChats() }
                    }
                    return@composable
                }
                val vm = viewModel(key = "monitors") { MonitorsViewModel(repo) }
                MonitorsScreen(vm = vm, repo = repo, onOpenChat = { nav.navigate(Routes.chat(it)) }, onBack = { nav.popBackStack() })
            }
            composable(Routes.CHAT, arguments = listOf(navArgument("id") { type = NavType.StringType })) { entry ->
                val id = entry.arguments?.getString("id").orEmpty()
                val folded = mode != PaneMode.ONE
                var routed by remember(id, folded) { mutableStateOf(false) }
                LaunchedEffect(id, folded) {
                    repo.state.first { it.ready || it.activeId != null }
                    if (!repo.focusChat(id)) {
                        nav.popBackStack()
                        return@LaunchedEffect
                    }
                    if (folded) {
                        // Route before opening the pane, so a same-id copy cannot keep its old controller.
                        val s = repo.state.value
                        panes.attach(s.activeId)
                        panes.update(s.activity.keys) { it.open(id) }
                        nav.onMain { backToChats() }
                    } else {
                        routed = true
                    }
                }
                if (!routed) return@composable
                val context = LocalContext.current
                val owner = remember(id) { repo.state.value.activeId }
                val vm = viewModel(key = "chat:$owner:$id") { ChatViewModel(id, repo, AndroidMic(context), phonePrefs) }
                // Text shared into a chat that was just created; taken once, never sent by itself.
                val draft = remember(id) { shareInbox.takeDraft(id) }
                val dictationOn by phonePrefs.flow(Dictation.ENABLED).collectAsStateWithLifecycle()
                NextUpPanelHost(repo) {
                    ChatScreen(
                        vm = vm, initialDraft = draft, dictationOn = dictationOn, onBack = { nav.popBackStack() },
                        onOpenChat = { newId, text ->
                            text?.let { shareInbox.putDraft(newId, it) }
                            nav.navigate(Routes.chat(newId))
                        },
                        onNewChat = { nav.navigate(Routes.new()) },
                        onNewKind = { nav.navigate(Routes.new(it)) },
                        onSettings = { nav.navigate(Routes.SETTINGS) },
                        onStartFresh = startFresh,
                    )
                }
            }
            composable(Routes.NEW, arguments = listOf(
                navArgument("kind") { type = NavType.StringType; nullable = true; defaultValue = null },
                navArgument("attach") { type = NavType.BoolType; defaultValue = false },
            )) { entry ->
                val startPick = remember { freshPick.also { freshPick = null } }
                NewChatDestination(
                    repo, phonePrefs, shareInbox, nav, startPick,
                    attach = entry.arguments?.getBoolean("attach") == true,
                    kind = com.nekko.protocol.NewChatKind.parse(entry.arguments?.getString("kind")),
                    minimize = false,
                    onBack = { shareInbox.clear(); nav.popBackStack() },
                    onQueued = { shareInbox.clear(); nav.popBackStack() },
                )
            }
            composable(
                Routes.PAIR,
                arguments = listOf(navArgument("link") { type = NavType.StringType; nullable = true; defaultValue = null }),
            ) { entry ->
                PairScreen(
                    repo = repo,
                    initialLink = entry.arguments?.getString("link"),
                    onBack = { nav.popBackStack() },
                    onPaired = { id ->
                        FirstRun.paired(phonePrefs)
                        justPaired = id
                        val relay = repo.state.value.computers.firstOrNull { it.id == id }?.relayUrl
                        if (relay != null && com.nekko.protocol.RelayRoute.of(relay) == com.nekko.protocol.RelayRoute.TAILSCALE) tailscaleSetup = id
                        nav.onMain { backToChats() }
                    },
                )
            }
            composable(Routes.SETTINGS) {
                val phone = phoneChats()
                val cloud = (LocalContext.current.applicationContext as? com.nekko.android.NekkoApp)?.cloud
                val deps = remember(nav, phone) {
                    SettingsDeps(repo, themePrefs, phonePrefs, haptics, open = { route -> nav.navigate(route) { launchSingleTop = true } }, phone = phone, cloud = cloud)
                }
                SettingsScreen(deps = deps, onBack = { nav.popBackStack() })
            }
            composable(Routes.CUSTOMIZE) {
                // Customize (#2426): Settings is opened by going back to it when it is underneath.
                val phone = phoneChats()
                val cloud = (LocalContext.current.applicationContext as? com.nekko.android.NekkoApp)?.cloud
                val deps = remember(nav, phone) {
                    SettingsDeps(repo, themePrefs, phonePrefs, haptics, open = { route ->
                        nav.navigate(route) {
                            if (route == Routes.SETTINGS) popUpTo(Routes.SETTINGS)
                            launchSingleTop = true
                        }
                    }, phone = phone, cloud = cloud)
                }
                com.nekko.android.ui.screens.CustomizeScreen(deps, phoneChats(), onBack = { nav.popBackStack() })
            }
            composable(Routes.CLOUD) {
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                com.nekko.android.ui.screens.CloudScreen(app, onBack = { nav.popBackStack() },
                    onAccount = { nav.navigate(Routes.ACCOUNT) { launchSingleTop = true } })
            }
            composable(Routes.ACCOUNT) {
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                com.nekko.android.ui.screens.AccountScreen(
                    app = app,
                    onBack = { nav.popBackStack() },
                    onSessions = { nav.navigate(Routes.ACCOUNT_SESSIONS) { launchSingleTop = true } },
                    onClose = { nav.navigate(Routes.ACCOUNT_CLOSE) { launchSingleTop = true } },
                    onDelete = { nav.navigate(Routes.ACCOUNT_DELETE) { launchSingleTop = true } },
                    onSignedOut = { nav.navigate(Routes.CLOUD) { popUpTo(Routes.SETTINGS) { inclusive = false }; launchSingleTop = true } },
                )
            }
            composable(Routes.ACCOUNT_SESSIONS) {
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                com.nekko.android.ui.screens.AccountSessionsScreen(app.cloud, onBack = { nav.popBackStack() })
            }
            composable(Routes.ACCOUNT_CLOSE) {
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                com.nekko.android.ui.screens.AccountCloseScreen(
                    cloud = app.cloud,
                    onBack = { nav.popBackStack() },
                    onClosed = {
                        // Server revoked all tokens and signOut() ran; go back to the Cloud sign-in screen.
                        nav.navigate(Routes.CLOUD) { popUpTo(Routes.SETTINGS) { inclusive = false }; launchSingleTop = true }
                    },
                )
            }
            composable(Routes.ACCOUNT_DELETE) {
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                val v by app.cloud.view.collectAsStateWithLifecycle()
                val email = v.account?.email.orEmpty()
                com.nekko.android.ui.screens.AccountDeleteScreen(
                    cloud = app.cloud,
                    accountEmail = email,
                    onBack = { nav.popBackStack() },
                    onDeleted = {
                        nav.navigate(Routes.CLOUD) { popUpTo(Routes.SETTINGS) { inclusive = false }; launchSingleTop = true }
                    },
                )
            }
            composable(Routes.PERMISSIONS) {
                com.nekko.android.permissions.PermissionsScreen(phonePrefs, onBack = { nav.popBackStack() })
            }
            composable(Routes.SIMPLE_MODE) {
                SimpleModeScreen(prefs = phonePrefs, onBack = { nav.popBackStack() })
            }
            composable(Routes.LICENSES) {
                LicensesScreen(onBack = { nav.popBackStack() })
            }
            composable(Routes.AUTOMATIONS) {
                AutomationsScreen(repo = repo, prefs = phonePrefs, onBack = { nav.popBackStack() },
                    onQuestion = { computer, run -> nav.navigate(Routes.automationQuestion(computer, run)) { launchSingleTop = true } },
                    onOpenChat = { chat -> nav.navigate(Routes.chat(chat)) { launchSingleTop = true } })
            }
            composable(Routes.AUTOMATION_QUESTION, arguments = listOf("computer", "run").map { navArgument(it) { type = NavType.StringType } }) { entry ->
                AutomationQuestionScreen(repo, entry.arguments?.getString("computer").orEmpty(), entry.arguments?.getString("run").orEmpty(),
                    onBack = { nav.popBackStack() })
            }
            composable(Routes.PULL_REQUESTS) {
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                com.nekko.android.ui.screens.PullRequestsScreen(
                    repo = repo, connectors = app.connectors, model = app.pullRequests,
                    onBack = { nav.popBackStack() },
                    onConnectors = { nav.navigate(Routes.CONNECTORS) },
                    // The prompt is New chat's text to edit; nothing goes until Start.
                    onStartChat = { text -> shareInbox.offer(text); nav.navigate(Routes.new()) },
                )
            }
            composable(Routes.CONNECTORS) {
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                com.nekko.android.ui.screens.ConnectorsScreen(app.connectors, onBack = { nav.popBackStack() })
            }
            composable(Routes.PROVIDERS) {
                ProvidersScreen(repo = repo, onBack = { nav.popBackStack() })
            }
            composable(Routes.LOGS) {
                LogsScreen(repo = repo, onBack = { nav.popBackStack() })
            }
            composable(Routes.LIBRARY) {
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                com.nekko.android.ui.screens.LibraryScreen(
                    app = app,
                    onBack = { nav.popBackStack() },
                    onCloud = { nav.navigate(Routes.CLOUD) { launchSingleTop = true } },
                )
            }
            composable(Routes.LIBRARY_OPEN, arguments = listOf(navArgument("key") { type = NavType.StringType })) { entry ->
                val app = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
                com.nekko.android.ui.screens.LibraryScreen(
                    app = app,
                    onBack = { nav.popBackStack() },
                    onCloud = { nav.navigate(Routes.CLOUD) { launchSingleTop = true } },
                    openKey = entry.arguments?.getString("key"),
                )
            }
            composable(Routes.FILES) {
                FilesScreen(repo = repo, onBack = { nav.popBackStack() })
            }
            composable(Routes.USAGE) {
                val app = LocalContext.current.applicationContext as? com.nekko.android.NekkoApp
                UsageScreen(repo = repo, onBack = { nav.popBackStack() }, phonePrefs = phonePrefs, phone = app?.phoneChats)
            }
            composable(Routes.COMPUTERS) {
                ComputersScreen(
                    repo = repo,
                    onBack = { nav.popBackStack() },
                    onPair = { nav.navigate(Routes.pair()) },
                    onOpen = { id -> nav.navigate(Routes.computer(id)) },
                    onFleetSetup = { nav.navigate(Routes.FLEET_SETUP) { launchSingleTop = true } },
                )
            }
            composable(Routes.FLEET_SETUP) {
                com.nekko.android.ui.screens.FleetSetupScreen(repo = repo, onBack = { nav.popBackStack() }, onPair = { nav.navigate(Routes.pair()) })
            }
            composable(Routes.COMPUTER, arguments = listOf(navArgument("id") { type = NavType.StringType })) { entry ->
                ComputerScreen(
                    repo = repo,
                    computerId = entry.arguments?.getString("id").orEmpty(),
                    onBack = { nav.popBackStack() },
                    onProviders = { nav.navigate(Routes.PROVIDERS) },
                )
            }
        }
        }
        AnimatedVisibility(visible = justPaired != null, enter = fadeIn(tween(200)), exit = fadeOut(tween(250))) {
            // Held while it fades out, after justPaired is already cleared.
            val id = remember { justPaired.orEmpty() }
            val state by repo.state.collectAsStateWithLifecycle()
            val name = state.computers.firstOrNull { it.id == id }?.name?.takeIf { it != DEFAULT_COMPUTER_NAME }
            PairSuccessOverlay(name) { justPaired = null }
        }
        if (justPaired == null) tailscaleSetup?.let { id -> TailscaleSetupSheet(repo, id) { tailscaleSetup = null } }
    }
}

/**
 * The open folding phone's two panes (spec/phone/folding-phones-two-chats-and-monitors.md):
 * each pane holds the chat list, Monitors or a chat, the same screens as the closed
 * phone with the pane's header actions added. Two chat panes are two ChatViewModels,
 * each with its own ChatController, on the one connection the repository holds.
 */
@Composable
private fun Panes(
    window: WindowPosture,
    panes: PanesViewModel,
    repo: ComputersRepository,
    phonePrefs: PhonePrefs,
    shareInbox: ShareInbox,
    nav: NavHostController,
    startFresh: (ModelPick?) -> Unit,
) {
    val layout by panes.layout.collectAsStateWithLifecycle()
    val tip by panes.tip.collectAsStateWithLifecycle()
    val s by repo.state.collectAsStateWithLifecycle()
    val noteDismissed by phonePrefs.flow(PaneLayouts.FOLDABLE_NOTE_DISMISSED).collectAsStateWithLifecycle()
    val dictationOn by phonePrefs.flow(Dictation.ENABLED).collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val running = s.activity.keys
    val waiting = remember(s.activity) { s.activity.filterValues { it == Activity.NEEDS_YOU }.keys }
    val newChat = stringResource(R.string.chats_new_chat)
    val chatsLabel = stringResource(R.string.chats_title)
    val monitorsLabel = stringResource(R.string.chats_monitors)
    val chatLabel = stringResource(R.string.chats_chat)
    val titles = remember(s.summaries, newChat) { s.summaries.associate { it.id to plainText(it.title).ifEmpty { newChat } } }
    val chats = remember(s.summaries) {
        s.summaries.filter { it.archivedAt == null }.sortedByDescending { it.updatedAt }.map { PaneChatChoice(it.id, titles.getValue(it.id)) }
    }
    val labels = remember(titles, chatsLabel, monitorsLabel, chatLabel) {
        PaneLabels { c ->
            when (c) {
                PaneContent.Chats -> chatsLabel
                PaneContent.Monitors -> monitorsLabel
                is PaneContent.Chat -> c.id?.let(titles::get) ?: chatLabel
            }
        }
    }
    PanesHost(
        window = window,
        layout = layout,
        onChange = { change ->
            val after = change(panes.layout.value)
            val id = (after[after.focused] as? PaneContent.Chat)?.id
            val before = repo.state.value
            val owner = id?.let(before::chatOwner)
            if (id == null || owner == null || owner == before.activeId) {
                panes.update(running, change)
            } else scope.launch {
                if (repo.focusChat(id)) {
                    val current = repo.state.value
                    panes.attach(current.activeId)
                    panes.update(current.activity.keys) { if (current.activeId == before.activeId) change(it) else it.open(id) }
                }
            }
        },
        labels = labels,
        chats = chats,
        waiting = waiting,
        tip = tip,
        onTakeTip = panes::takeTip,
        onDismissTip = panes::dismissTip,
        noteDismissed = noteDismissed,
        onDismissNote = { phonePrefs.set(PaneLayouts.FOLDABLE_NOTE_DISMISSED, true) },
    ) { slot ->
        when (val c = slot.content) {
            PaneContent.Chats -> ChatsScreen(
                repo = repo,
                onOpenChat = slot.open,
                onNewChat = { nav.navigate(Routes.new()) },
                onPair = { nav.navigate(Routes.pair()) },
                onComputers = { nav.navigate(Routes.COMPUTERS) },
                onSettings = { nav.navigate(Routes.SETTINGS) },
                onPullRequests = { nav.navigate(Routes.PULL_REQUESTS) },
                onMonitors = { panes.update(running) { l -> if (l[slot.side.other] == PaneContent.Monitors) l else l.replace(slot.side.other, PaneContent.Monitors) } },
                pane = slot,
                phonePrefs = phonePrefs,
                phone = phoneChats(),
                onAttachNewChat = { nav.navigate(Routes.NEW_WITH_ATTACHMENT) },
                onOpenPhone = { nav.navigate(Routes.phone(it)) },
                onCustomize = { nav.navigate(Routes.CUSTOMIZE) { launchSingleTop = true } },
                onCloud = { nav.navigate(Routes.CLOUD) { launchSingleTop = true } },
                onRoute = { nav.navigate(it) { launchSingleTop = true } },
            )
            PaneContent.Monitors -> {
                val vm = viewModel(viewModelStoreOwner = panes.stores.owner(c.key), key = c.key) { MonitorsViewModel(repo) }
                MonitorsScreen(vm = vm, repo = repo, onOpenChat = slot.open, pane = slot)
            }
            is PaneContent.Chat -> {
                val id = c.id
                if (id == null) {
                    EmptyChatPane(slot, onNewChat = { nav.navigate(Routes.new()) })
                } else {
                    val vm = viewModel(viewModelStoreOwner = panes.stores.owner(c.key), key = "${s.activeId}:${c.key}") {
                        ChatViewModel(id, repo, AndroidMic(context), phonePrefs)
                    }
                    // Text shared into a chat that was just created; taken once, never sent by itself.
                    val draft = remember(id) { shareInbox.takeDraft(id) }
                    ChatScreen(
                        vm = vm, initialDraft = draft, dictationOn = dictationOn, onBack = slot.back, pane = slot,
                        onOpenChat = { newId, text ->
                            text?.let { shareInbox.putDraft(newId, it) }
                            slot.open(newId)
                        },
                        onNewChat = { nav.navigate(Routes.new()) },
                        onNewKind = { nav.navigate(Routes.new(it)) },
                        onStartFresh = startFresh,
                    )
                }
            }
        }
    }
}

/** A chat pane with nothing picked yet: say how to fill it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EmptyChatPane(slot: PaneSlot, onNewChat: () -> Unit) {
    val p = Nekko.palette
    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.chats_chat), style = MaterialTheme.typography.titleMedium) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                actions = slot.actions,
            )
        },
    ) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                stringResource(R.string.chats_empty_pane),
                style = MaterialTheme.typography.bodyLarge,
                color = p.inkSoft,
                textAlign = TextAlign.Center,
            )
            OutlinedButton(onClick = onNewChat) { Text(stringResource(R.string.chats_new_chat)) }
        }
    }
}

/**
 * Navigation must run on the main thread. These callbacks come at the end of
 * suspend work (pairing, creating a chat), and a coroutine is not guaranteed to
 * resume on the main thread: under Compose UI tests the effect dispatcher
 * resumes wherever the last suspension finished, and navigating from there
 * threw "Method setCurrentState must be called on the main thread"
 * (the emulator journey, apps/android/scripts/emulator-journey.sh).
 */
/**
 * Draws the first run's step 1 (no computer paired yet) or step 3 (just paired)
 * in place of the chat list; false when neither is due.
 */
@Composable
private fun firstRunStep(repo: ComputersRepository, prefs: PhonePrefs): Boolean {
    val c by repo.state.collectAsStateWithLifecycle()
    val done by prefs.flow(FirstRun.DONE).collectAsStateWithLifecycle()
    val notifyStep by prefs.flow(FirstRun.NOTIFY_STEP).collectAsStateWithLifecycle()
    var introSeen by rememberSaveable { mutableStateOf(false) }
    val context = LocalContext.current
    if (!c.ready) return false
    if (notifyStep && c.computers.isNotEmpty()) {
        // Step 3: the permissions checklist (#2251, the iPhone's #2249). Nothing is required;
        // Continue ends the first run, and alerts left off turn Notify me off, as Not now did.
        androidx.compose.foundation.layout.Box(
            Modifier.fillMaxSize().background(com.nekko.android.ui.theme.Nekko.palette.paper)
                .safeDrawingPadding(),
        ) {
            com.nekko.android.permissions.PermissionChecklist(
                prefs,
                step = { com.nekko.android.ui.screens.StepLabel(3) },
                onDone = {
                    val alerts = com.nekko.android.permissions.PermissionStates.read(
                        context, com.nekko.android.permissions.PermissionItem.ALERTS, emptySet(), { false }, verified = false,
                    )
                    FirstRun.finish(prefs, allowNotifications = alerts == com.nekko.android.permissions.PermissionState.ALLOWED)
                },
            )
        }
        return true
    }
    if (!done && !introSeen && c.computers.isEmpty()) {
        FirstRunIntro(onContinue = { introSeen = true }, onSkip = { FirstRun.skip(prefs) })
        return true
    }
    return false
}

/** Step 2's Skip on the welcome, only while the first run is on. */
@Composable
private fun firstRunSkip(prefs: PhonePrefs): (() -> Unit)? {
    val done by prefs.flow(FirstRun.DONE).collectAsStateWithLifecycle()
    return if (done) null else { { FirstRun.skip(prefs) } }
}

private fun NavHostController.onMain(block: NavHostController.() -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) block() else Handler(Looper.getMainLooper()).post { block() }
}

/** Back to the chat list, dropping whatever was stacked on top (pairing, settings). */
private fun NavHostController.backToChats() {
    if (!popBackStack(Routes.CHATS, inclusive = false)) {
        navigate(Routes.CHATS) { popUpTo(graph.id) { inclusive = true }; launchSingleTop = true }
    }
}

@Composable
private fun PhoneComputerHome(
    repo: ComputersRepository,
    phonePrefs: PhonePrefs,
    mode: PaneMode,
    window: WindowPosture,
    panes: PanesViewModel,
    shareInbox: ShareInbox,
    nav: NavHostController,
    startFresh: (ModelPick?) -> Unit,
) {

    // First run (IO-31): step 1 before pairing, step 3 right after the first pairing.
    if (firstRunStep(repo, phonePrefs)) return
    // The slim bar on Agents is the composer: it opens in place, over the list, never as a pushed screen.
    // It is hosted over the two panes as well, so turning or unfolding the phone keeps the open composer as it is.
    val morph = com.nekko.android.ui.chat.rememberComposerMorph()
    com.nekko.android.ui.chat.ComposerMorphHost(
        morph = morph,
        agents = { barHidden ->
            NextUpPanelHost(repo, enabled = !barHidden) {
                if (mode != PaneMode.ONE) Panes(window, panes, repo, phonePrefs, shareInbox, nav, startFresh)
                else ChatsScreen(
                    repo = repo,
                    barHidden = barHidden,
                    onOpenChat = { nav.navigate(Routes.chat(it)) },
                    onNewChat = { morph.open() },
                    onPair = { nav.navigate(Routes.pair()) },
                    onComputers = { nav.navigate(Routes.COMPUTERS) },
                    onSettings = { nav.navigate(Routes.SETTINGS) },
                    onMonitors = { nav.navigate(Routes.MONITORS) },
                    onPullRequests = { nav.navigate(Routes.PULL_REQUESTS) },
                    onSkipFirstRun = firstRunSkip(phonePrefs),
                    phonePrefs = phonePrefs,
                    phone = phoneChats(),
                    onAttachNewChat = { morph.open(withAttach = true) },
                    onOpenPhone = { nav.navigate(Routes.phone(it)) },
                    onCustomize = { nav.navigate(Routes.CUSTOMIZE) { launchSingleTop = true } },
                    onCloud = { nav.navigate(Routes.CLOUD) { launchSingleTop = true } },
                    onRoute = { nav.navigate(it) { launchSingleTop = true } },
                )
            }
        },
        composer = {
            NewChatDestination(
                repo, phonePrefs, shareInbox, nav, startPick = null,
                attach = morph.attach, kind = com.nekko.protocol.NewChatKind.AGENT, minimize = true,
                // An unsent message stays in the slim bar (the draft), and no empty chat is created.
                onBack = { morph.minimize() },
                onQueued = { morph.minimize() },
                onCreated = { id ->
                    shareInbox.handOff(id)
                    morph.minimize()
                    nav.onMain { navigate(Routes.chat(id)) }
                },
            )
        },
    )

}

/** New chat: the pushed route, and the screen the phone's Agents opens in place ([ComposerMorphHost]). */
@Composable
private fun NewChatDestination(
    repo: ComputersRepository,
    phonePrefs: PhonePrefs,
    shareInbox: ShareInbox,
    nav: NavHostController,
    startPick: ModelPick?,
    attach: Boolean,
    kind: com.nekko.protocol.NewChatKind,
    minimize: Boolean,
    onBack: () -> Unit,
    onQueued: () -> Unit,
    onCreated: ((String) -> Unit)? = null,
) {
    // The phone's default model for the active computer (Settings → New chats).
    val defaults = remember(phonePrefs) { NewChatDefaults(phonePrefs) }
    val c by repo.state.collectAsStateWithLifecycle()
    val models by defaults.modelsFlow.collectAsStateWithLifecycle()
    val phonePick = remember(models, c.activeId) { c.activeId?.let(defaults::model) }
    // Text shared from another app (Share to Nekko), editable here, never sent by itself.
    val shared by shareInbox.shared.collectAsStateWithLifecycle()
    val newChatApp = LocalContext.current.applicationContext as com.nekko.android.NekkoApp
    val newChatPhone by newChatApp.phoneChats.state.collectAsStateWithLifecycle()
    val cloudView by newChatApp.cloud.view.collectAsStateWithLifecycle()
    val accountId = cloudView.account?.id.takeIf { cloudView.signedIn }
    var firstName by remember(accountId) { mutableStateOf<String?>(null) }
    LaunchedEffect(accountId) {
        if (accountId != null) try {
            firstName = newChatApp.cloud.greetingFirstName()
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            // The bundled greeting is just as usable without a profile name.
        }
    }
    NewChatScreen(
        repo = repo,
        greetingFirstName = firstName,
        openAttach = attach,
        startKind = kind,
        minimize = minimize,
        phonePick = phonePick,
        startPick = startPick,
        shared = shared,
        onEditShared = shareInbox::edit,
        onBack = onBack,
        onPair = { nav.navigate(Routes.pair()) },
        onQueued = onQueued,
        onCreated = onCreated ?: { id ->
            shareInbox.handOff(id)
            nav.onMain { navigate(Routes.chat(id)) { popUpTo(Routes.NEW) { inclusive = true } } }
        },
        onThisPhone = if (newChatPhone.available) { { nav.navigate(Routes.phone()) { popUpTo(Routes.NEW) { inclusive = true } } } } else null,
        onFolders = { nav.navigate(Routes.FILES) },
        onConnectors = { nav.navigate(Routes.CONNECTORS) },
        connectors = newChatApp.connectors.state,
        phoneSent = newChatPhone.chats.any { chat -> chat.messages.any { it.role == "assistant" } },
    )
}

/** This phone's own chats, listed with the computers' (#2108); none in previews and tests without the app. */
@Composable
private fun phoneChats(): com.nekko.android.phone.PhoneChats? =
    (LocalContext.current.applicationContext as? com.nekko.android.NekkoApp)?.phoneChats
