package com.nekko.android

import android.app.Application
import android.os.Build
import android.provider.Settings
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.nekko.android.connection.ConnectionKeeper
import com.nekko.android.connection.RoutePolicy
import com.nekko.android.data.AndroidSecureStore
import com.nekko.android.data.ChatListFiles
import com.nekko.android.data.OfflineFileStore
import com.nekko.android.data.NewChatDefaults
import com.nekko.android.data.PaneLayouts
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.RelayRemoteFactory
import com.nekko.android.data.ThemePrefs
import com.nekko.android.haptics.AndroidHaptics
import com.nekko.android.haptics.EventHaptics
import com.nekko.android.lock.AppLock
import com.nekko.android.security.ActivityOwnerCheck
import com.nekko.android.security.KeystoreChangeSigner
import com.nekko.android.share.ShareInbox
import com.nekko.android.widget.StatusSnapshot
import com.nekko.android.widget.StatusStore
import com.nekko.android.widget.StatusTile
import com.nekko.android.widget.StatusWidget
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import com.nekko.android.data.asCloudSecrets
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.withContext
import kotlinx.coroutines.launch

/** App-scoped singletons (manual DI). */
class NekkoApp : Application() {
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    lateinit var phoneChats: com.nekko.android.phone.PhoneChats
    lateinit var connectors: com.nekko.android.data.Connectors
    lateinit var pullRequests: com.nekko.android.data.PullRequests
        private set
    lateinit var computers: ComputersRepository
        private set
    /** Nekko Cloud on this phone (#2835): sign-in, sync, and the account's computers (decision 0128). */
    lateinit var cloud: com.nekko.protocol.CloudSync
        private set
    /** The Library files synced through Nekko Cloud (#4388), in the no-backup folder. */
    lateinit var libraryFiles: com.nekko.android.data.LibraryFileStore
        private set
    /** Files opened from a Nekko Cloud share link (#4729), one copy per share, listed in Library as Shared with you. */
    lateinit var sharedCopies: com.nekko.android.data.SharedCopyStore
        private set
    /** Changing shared files with Can edit, and hearing of others' changes (#5727). Used on [cloudScope]. */
    lateinit var sharedEdits: com.nekko.protocol.SharedEdits
        private set
    /** Sharing a Library file, and joining one (#5711). */
    lateinit var librarySharing: com.nekko.android.ui.library.LibrarySharing
        private set
    /** A share link on its way into Library: the loader card's state. */
    lateinit var sharedLinks: com.nekko.android.data.SharedLinkOpener
        private set
    /** Nekko Cloud's saved sign-in is read (after the first unlock): a share link waits for it, so it is fetched as the account. */
    private val cloudReady = kotlinx.coroutines.flow.MutableStateFlow(false)
    /** Every Nekko Cloud call runs here, on the main thread: [com.nekko.protocol.CloudSync] takes one caller at a time. */
    val cloudScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    /** The browser sign-in on its way back to `nekko-agent://cloud-callback`. */
    // shortcut: memory only, so a sign-in whose app process ended in the browser starts again; persist it if that bites.
    var cloudOAuth: com.nekko.protocol.CloudSync.OAuthStart? = null
    /** What went wrong finishing a browser sign-in, for Settings → Nekko Cloud to show. */
    val cloudSignInError = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)

    val browserSignIn = com.nekko.android.ui.screens.BrowserSignIn(cloudSignInError) { cloudOAuth = it }

    /** The browser came back to `nekko-agent://cloud-callback`: trade its code for this phone's sign-in. */
    fun finishCloudSignIn(callback: String) {
        val start = cloudOAuth ?: return
        cloudOAuth = null
        cloudScope.launch {
            cloudSignInError.value = try {
                cloud.finishOAuth(callback, start.verifier)
                null
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                (e as? com.nekko.protocol.CloudError)?.message ?: "Sign-in didn't finish. Try again."
            }
        }
    }
    private lateinit var cloudLoop: com.nekko.protocol.AccountSyncLoop
    private var cloudLoaded = false
    lateinit var themePrefs: ThemePrefs
        private set
    lateinit var phonePrefs: PhonePrefs
        private set
    lateinit var appLock: AppLock
        private set
    lateinit var newChatDefaults: NewChatDefaults
    /** The folding-phone pane arrangement per computer (phone only). */
    lateinit var paneLayouts: PaneLayouts
        private set
    /** Text shared from other apps on its way to a chat's composer; memory only. */
    val shareInbox = ShareInbox()
    /** The approval notification's **Always allow this tool**, waiting for that chat's card; memory only. */
    val alwaysAllow = com.nekko.android.chat.AlwaysAllowLink()
    lateinit var connection: ConnectionKeeper
        private set
    lateinit var haptics: AndroidHaptics
        private set
    private lateinit var chatLists: ChatListFiles
    /** What each other computer last listed of its automations, for the Automations map; removed with the computer. */
    lateinit var automationLists: com.nekko.android.data.AutomationListFiles
        private set
    /** Saved chats and chat lists are encoded and written here, not on the main thread (#3413). */
    private val saveQueue = com.nekko.protocol.BackgroundIO("nekko-saved-copies")
    /** The fingerprint or screen lock for Change actions, through whichever activity is on screen. */
    val ownerCheck = ActivityOwnerCheck()

    /** Settings → Connection → Keep the chat list when offline. Off deletes every saved list. */
    /** Settings → Connection → Keep recent chats to read offline. */
    fun setKeepTranscripts(on: Boolean) {
        phonePrefs.set(OfflineFileStore.KEEP_TRANSCRIPTS, on)
        computers.setKeepTranscripts(on)
    }

    fun setKeepChatList(on: Boolean) {
        phonePrefs.set(ChatListFiles.ENABLED, on)
        computers.chatListCache = if (on) chatLists else null
        if (!on) chatLists.removeAll()
    }

    override fun onCreate() {
        super.onCreate()
        com.nekko.android.feedback.CrashReports.install(this)
        phoneChats = com.nekko.android.phone.PhoneChats(AndroidSecureStore(this), com.nekko.android.phone.DirectPhoneHTTP(), CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)) { chat, message ->
            haptics.onPhoneCompletion(chat, message)
        }
        // This phone's own connectors (#2109): tokens sealed here, sent only to their service.
        connectors = com.nekko.android.data.Connectors(AndroidSecureStore(this), com.nekko.android.data.DirectConnectorHTTP())
        pullRequests = com.nekko.android.data.PullRequests(connectors, AndroidSecureStore(this))
        themePrefs = ThemePrefs(this)
        phonePrefs = PhonePrefs(this)
        com.nekko.android.phone.PhoneCloudBeta.atLaunch(phonePrefs, phoneChats)
        // Notify me about: each kind starts as the old single switch was.
        com.nekko.android.connection.Notices.migrate(phonePrefs)
        newChatDefaults = NewChatDefaults(phonePrefs)
        paneLayouts = PaneLayouts(phonePrefs)
        sharedCopies = com.nekko.android.data.SharedCopyStore(this)
        libraryFiles = com.nekko.android.data.LibraryFileStore(this, onForget = sharedCopies::removeOwn)
        cloud = com.nekko.protocol.CloudSync(
            api = com.nekko.android.data.NEKKO_CLOUD_API,
            http = com.nekko.android.data.DirectCloudHTTP(),
            secrets = AndroidSecureStore(this).asCloudSecrets(),
            files = com.nekko.android.data.CloudFileStore(this),
            deviceLabel = deviceName(),
            library = libraryFiles,
            key = com.nekko.android.data.CloudDeviceKey(AndroidSecureStore(this))::get,
        )
        sharedEdits = com.nekko.protocol.SharedEdits(cloud, sharedCopies, cloudScope)
        sharedLinks = com.nekko.android.data.SharedLinkOpener(cloudScope, fetch = { link ->
            cloudReady.first { it }
            cloud.fetchShare(link.id, link.ticket)
        }, keep = { link, revision, file, role ->
            sharedCopies.keep(link, revision, file, role = role).also { sharedEdits.fetched(link.id) }
        }, here = { link ->
            cloudReady.first { it }
            librarySharing.shares.entryOf(link.id) ?: com.nekko.protocol.SharedLinks.entryKey(link.id).takeIf { sharedEdits.isUnsent(link.id) }
        })
        librarySharing = com.nekko.android.ui.library.LibrarySharing(
            cloud, com.nekko.protocol.CloudShares(cloud, sharedEdits) { libraryFiles.fileOrNull(it.key) }, cloudScope, browserSignIn, reopen = sharedLinks::open,
            live = com.nekko.protocol.OkHttpTransport(),
        )
        appScope.launch { runCatching { sharedCopies.load() } }
        // Launch (after unlock), each foreground, and every 3 minutes while open.
        cloudLoop = com.nekko.protocol.AccountSyncLoop(cloudScope, cloud)
        computers = ComputersRepository(
            store = AndroidSecureStore(this),
            remotes = RelayRemoteFactory(),
            scope = appScope,
            deviceName = ::deviceName,
            changeSigner = KeystoreChangeSigner(ownerCheck),
            helloSigner = com.nekko.android.security.KeystoreHelloSigner(),
            routeAllowed = RoutePolicy::allowed,
            offlineFiles = OfflineFileStore(this),
            io = saveQueue,
            // Every paired computer stays connected, as on the iPhone (decision 0047).
            stayConnected = true,
            onForget = { id ->
                newChatDefaults.forget(id)
                paneLayouts.forget(id)
                automationLists.remove(id)
            },
            // The account's computers connect with no pairing (decision 0128).
            accountReach = cloud.view.map { it.reach }.stateIn(appScope, SharingStarted.Eagerly, emptyList()),
            accountIdentity = { withContext(Dispatchers.Main) { cloud.accountIdentity() } },
            refreshAccount = { withContext(Dispatchers.Main) { cloud.syncQuietly() } },
            // A file the computer can't give right now opens from the copy Nekko Cloud synced here.
            syncedFile = { id, name, path ->
                com.nekko.protocol.ChatArtifacts.ownCopy(cloud.view.value.library, path, id, name)?.let { entry ->
                    withContext(Dispatchers.IO) { runCatching { libraryFiles.fileOrNull(entry.key)?.readBytes() }.getOrNull() }
                }
            },
        )
        chatLists = ChatListFiles(this, saveQueue)
        automationLists = com.nekko.android.data.AutomationListFiles(this, saveQueue)
        if (phonePrefs.get(ChatListFiles.ENABLED)) computers.chatListCache = chatLists
        if (phonePrefs.get(OfflineFileStore.KEEP_TRANSCRIPTS)) computers.setKeepTranscripts(true)
        appLock = AppLock(enabled = phonePrefs.get(AppLock.ENABLED), persist = { phonePrefs.set(AppLock.ENABLED, it) })
        connection = ConnectionKeeper(this, computers, phonePrefs, appLock, appScope)
        connection.start()
        // A waiting chat whose settings need the fingerprint asks only while someone is looking, and again once unlocked.
        computers.outbox.canAsk = { !appLock.locked && ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED) }
        appScope.launch {
            appLock.status.collect { if (!it.locked && computers.outbox.state.value.unconfirmed.isNotEmpty()) computers.outbox.flushSoon() }
        }
        // Nothing reaches the computer until the user has unlocked once: no
        // relay connection, no chat list, no approvals behind the lock screen.
        appScope.launch {
            appLock.status.first { !it.locked }
            // The phone's default computer (Settings → New chats), else the one used last.
            phoneChats.load()
            com.nekko.android.phone.PhoneCloudBeta.afterLoad(phonePrefs, phoneChats)
            withContext(Dispatchers.Main) {
                cloud.load()
                cloudLoaded = true
                cloudReady.value = true
                sendShared()
                cloudLoop.start()
            }
            computers.load(preferredId = newChatDefaults.computerId())
        }
        haptics = AndroidHaptics(this, EventHaptics(phonePrefs), computers)
        // Vibrate for the active computer's agent events, per Settings → Vibration.
        appScope.launch { computers.events.collect(haptics::onEvent) }
        // The Home Screen widget: counts only, saved and redrawn when they change.
        val widgetStore = StatusStore(this)
        appScope.launch {
            computers.state.collect { s ->
                // Not before the computers are loaded (after unlock): keep the last real numbers.
                if (!s.ready) return@collect
                val next = StatusSnapshot.of(s, System.currentTimeMillis())
                if (!next.sameAs(widgetStore.load())) {
                    widgetStore.save(next)
                    StatusWidget.refresh(this@NekkoApp)
                    StatusTile.refresh(this@NekkoApp)
                }
            }
        }
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                appLock.onForeground()
                connection.onForeground(true)
                // App came to the foreground: reconnect now rather than after the backoff.
                computers.nudge()
                // Read the account's computers now, then every few minutes while open.
                if (cloudLoaded) {
                    cloudLoop.start()
                    sendShared()
                }
            }

            // Fires ~700 ms after the last activity stops, so rotations do not lock.
            override fun onStop(owner: LifecycleOwner) {
                // What is typed is on disk before Android may end the app.
                computers.drafts.flush()
                // Saved chats and the chat list wait a moment to coalesce; Android may end the app before that.
                computers.flushSaves()
                // An Always allow left untaken never runs later by itself.
                alwaysAllow.clear()
                appLock.onBackground()
                connection.onForeground(false)
                cloudLoop.stop()
            }
        })
    }

    /** Sends edits to shared files that an earlier run could not: made offline, or cut short (#5727). */
    private fun sendShared() = cloudScope.launch { runCatching { sharedEdits.sendUnsent() } }

    /** The name the computer shows for this phone (Settings → Remote access). */
    private fun deviceName(): String {
        val name = runCatching { Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) }.getOrNull()
            ?.trim()?.ifEmpty { null }
            ?: Build.MODEL?.trim()?.ifEmpty { null }
            ?: "Android phone"
        return name.take(60)
    }
}
