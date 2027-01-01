package com.nekko.android.ui.screens

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.NekkoApp
import com.nekko.android.R
import com.nekko.android.passkeys.PasskeySupport
import com.nekko.android.ui.components.NCard
import com.nekko.android.ui.components.ProfileMark
import com.nekko.android.ui.components.SectionHeader
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.util.localAgo
import com.nekko.protocol.CloudError
import com.nekko.protocol.CloudSync
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/**
 * Settings → Nekko Cloud (#2835, the iPhone's CloudView): sign in, join the account's end-to-end encrypted
 * sync, approve a new computer, and read synced chats with no computer online. Once this phone is joined, the
 * account's computers show up with no pairing (decision 0128).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CloudScreen(app: NekkoApp, onBack: () -> Unit, onAccount: () -> Unit = {}) {
    val p = Nekko.palette
    val cloud = app.cloud
    val v by cloud.view.collectAsStateWithLifecycle()
    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.cloud_title)) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.chats_back)) } },
            )
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding).testTag("cloud.view")) {
            if (v.phase == CloudSync.Phase.SIGNED_OUT) {
                CloudSignIn(app)
            } else {
                // Right after sign-in, once: the server says whether this account has never been offered a passkey.
                val supported = PasskeySupport.available(LocalContext.current)
                var offer by remember { mutableStateOf(false) }
                LaunchedEffect(v.account?.id) { if (supported) offer = runCatching { cloud.passkeyState().offer }.getOrDefault(false) }
                if (offer) PasskeyOffer(cloud) { offer = false } else CloudSignedIn(cloud, v, onAccount)
            }
        }
    }
}

/** Runs one Nekko Cloud call at a time, keeping the busy flag and the error in our own words. */
internal class CloudRunner(private val generic: String) {
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    /** The raw API error code from the last failed call; null when the last call succeeded. */
    var errorCode by mutableStateOf<String?>(null)

    suspend fun run(work: suspend () -> Unit): Boolean {
        if (busy) return false
        busy = true
        return try {
            work()
            error = null
            errorCode = null
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val ce = e as? CloudError
            errorCode = ce?.code?.takeIf { it.isNotEmpty() }
            // Suppress the error message for account-not-available: the caller shows a different UI.
            error = if (errorCode == "account-not-available") null else (ce?.message ?: generic)
            false
        } finally {
            busy = false
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CloudSignedIn(cloud: CloudSync, v: CloudSync.View, onAccount: () -> Unit = {}) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val generic = stringResource(R.string.cloud_failed)
    val runner = remember { CloudRunner(generic) }
    LaunchedEffect(Unit) { runner.run { cloud.sync() } }
    var recovery by rememberSaveable { mutableStateOf("") }
    var approving by remember { mutableStateOf<CloudSync.Device?>(null) }
    var reading by remember { mutableStateOf<CloudSync.Chat?>(null) }
    fun launch(work: suspend () -> Unit) = scope.launch { runner.run(work) }

    PullToRefreshBox(isRefreshing = v.syncing, onRefresh = { launch { cloud.sync() } }) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
            NCard {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.testTag("cloud.status")) {
                    Column(Modifier.weight(1f)) {
                        Text(headline(v.phase), style = MaterialTheme.typography.titleMedium, color = p.ink)
                        subline(v)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft) }
                    }
                    if (runner.busy || v.syncing) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = p.accent)
                }
            }
            when (v.phase) {
                CloudSync.Phase.NEEDS_JOIN -> {
                    Group(stringResource(R.string.cloud_recovery_header), stringResource(R.string.cloud_recovery_footer)) {
                        OutlinedTextField(
                            value = recovery, onValueChange = { recovery = it },
                            label = { Text(stringResource(R.string.cloud_recovery_label)) },
                            textStyle = MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace),
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false),
                            minLines = 2, modifier = Modifier.fillMaxWidth().testTag("cloud.recoveryKey"),
                        )
                        Button(
                            onClick = { val key = recovery; launch { cloud.restore(key); recovery = "" } },
                            enabled = !runner.busy && recovery.count { it.isLetterOrDigit() } >= 55,
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text(stringResource(R.string.cloud_recovery_unlock)) }
                    }
                    Group(stringResource(R.string.cloud_join_header), stringResource(R.string.cloud_join_footer)) {
                        OutlinedButton(onClick = { launch { cloud.requestJoin() } }, enabled = !runner.busy, modifier = Modifier.fillMaxWidth().testTag("cloud.requestJoin")) {
                            Text(stringResource(R.string.cloud_join_ask))
                        }
                    }
                }
                CloudSync.Phase.AWAITING_APPROVAL -> Group(stringResource(R.string.cloud_code_header), stringResource(R.string.cloud_code_footer)) {
                    Text(
                        v.joinCode.orEmpty(), style = MaterialTheme.typography.headlineSmall, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold,
                        color = p.ink, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("cloud.joinCode"),
                    )
                    OutlinedButton(onClick = { launch { cloud.sync() } }, enabled = !runner.busy, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.cloud_check_now)) }
                }
                CloudSync.Phase.IDLE, CloudSync.Phase.SYNCING, CloudSync.Phase.ERROR -> {
                    Group(stringResource(R.string.cloud_chats_header), stringResource(R.string.cloud_chats_footer)) {
                        if (v.chats.isEmpty()) Text(stringResource(R.string.cloud_chats_empty), color = p.inkSoft)
                        v.chats.forEach { c ->
                            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable { reading = c }.heightIn(min = 48.dp).padding(vertical = 6.dp)) {
                                Text(c.title, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                v.groupName(c)?.let { name ->
                                    Text(name, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                Text(localAgo(c.updatedAt.toLong()), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
                            }
                        }
                    }
                    Group(stringResource(R.string.cloud_devices_header), stringResource(R.string.cloud_devices_footer)) {
                        v.devices.filter { !it.revoked }.forEach { d ->
                            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(if (d.thisDevice) stringResource(R.string.cloud_this_phone, d.label) else d.label, color = p.ink)
                                    Text(d.fingerprint, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = p.inkFaint)
                                }
                                if (!d.trusted && !d.thisDevice && d.askedToJoin) {
                                    Button(onClick = { approving = d }, modifier = Modifier.testTag("cloud.approve")) { Text(stringResource(R.string.cloud_approve)) }
                                }
                            }
                        }
                    }
                }
                else -> Unit
            }
            runner.error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 12.dp)) }
            Group(stringResource(R.string.cloud_account_header), stringResource(R.string.cloud_account_footer)) {
                v.account?.let { a ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        v.look?.let { ProfileMark(it) }
                        Text(a.email, color = p.ink, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(when (a.plan) { "team" -> "Enterprise"; "pro" -> "Pro"; else -> stringResource(R.string.cloud_plan_free) }, color = p.inkSoft)
                    }
                }
                TextButton(onClick = onAccount, modifier = Modifier.testTag("cloud.manageAccount")) {
                    Text(stringResource(R.string.cloud_account_manage), color = p.accent)
                }
                TextButton(onClick = { launch { cloud.signOut() } }, modifier = Modifier.testTag("cloud.signOut")) { Text(stringResource(R.string.cloud_sign_out), color = p.danger) }
            }
            Spacer(Modifier.height(24.dp))
        }
    }

    // Approving types the join code the computer shows: it checks the computer's key here, and this phone there.
    approving?.let { d ->
        var code by remember(d.id) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { approving = null },
            title = { Text(stringResource(R.string.cloud_approve_title, d.label)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(stringResource(R.string.cloud_approve_text, d.label))
                    OutlinedTextField(
                        value = code, onValueChange = { code = it }, placeholder = { Text("XXXX-XXXX-XXXX-XXXX") }, singleLine = true,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace),
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false),
                        modifier = Modifier.testTag("cloud.approveCode"),
                    )
                }
            },
            confirmButton = { TextButton(onClick = { approving = null; launch { cloud.approve(d.id, code) } }, enabled = code.isNotBlank()) { Text(stringResource(R.string.cloud_approve)) } },
            dismissButton = { TextButton(onClick = { approving = null }) { Text(stringResource(R.string.chats_cancel)) } },
        )
    }
    reading?.let { c ->
        AlertDialog(
            onDismissRequest = { reading = null },
            title = { Text(c.title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(stringResource(R.string.cloud_chat_read_only), style = MaterialTheme.typography.labelSmall, color = p.inkFaint)
                    c.messages.forEach { m ->
                        if (m.role == "user") {
                            Text(m.text, color = p.userInk, modifier = Modifier.fillMaxWidth().background(p.accentSoft, RoundedCornerShape(12.dp)).padding(10.dp))
                        } else {
                            Text(m.text, color = p.ink)
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { reading = null }) { Text(stringResource(R.string.cloud_close)) } },
        )
    }
}

@Composable
private fun headline(phase: CloudSync.Phase): String = stringResource(
    when (phase) {
        CloudSync.Phase.SIGNED_OUT -> R.string.cloud_sign_in_title
        CloudSync.Phase.NEEDS_PLAN -> R.string.cloud_phase_needs_plan
        CloudSync.Phase.NOT_SET_UP -> R.string.cloud_phase_not_set_up
        CloudSync.Phase.NEEDS_JOIN -> R.string.cloud_phase_needs_join
        CloudSync.Phase.AWAITING_APPROVAL -> R.string.cloud_phase_awaiting
        CloudSync.Phase.SYNCING -> R.string.cloud_phase_syncing
        CloudSync.Phase.IDLE -> R.string.cloud_phase_idle
        CloudSync.Phase.ERROR -> R.string.cloud_phase_error
    },
)

@Composable
private fun subline(v: CloudSync.View): String? = when (v.phase) {
    CloudSync.Phase.NEEDS_PLAN -> stringResource(R.string.cloud_sub_needs_plan)
    CloudSync.Phase.NOT_SET_UP -> stringResource(R.string.cloud_sub_not_set_up)
    CloudSync.Phase.NEEDS_JOIN -> stringResource(R.string.cloud_sub_needs_join)
    CloudSync.Phase.AWAITING_APPROVAL -> stringResource(R.string.cloud_sub_awaiting)
    CloudSync.Phase.IDLE, CloudSync.Phase.SYNCING, CloudSync.Phase.ERROR -> {
        val n = v.chats.size
        val chats = stringResource(if (n == 1) R.string.cloud_sub_chats_one else R.string.cloud_sub_chats_other, n)
        v.lastSyncAt?.let { "$chats · ${stringResource(R.string.cloud_synced_ago, localAgo(it))}" } ?: chats
    }
    CloudSync.Phase.SIGNED_OUT -> null
}

/** A heading, a card, and a quiet line under it. */
@Composable
private fun Group(title: String, footer: String?, content: @Composable () -> Unit) {
    Spacer(Modifier.height(16.dp))
    SectionHeader(title)
    NCard { content() }
    footer?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkSoft, modifier = Modifier.padding(top = 6.dp, start = 4.dp, end = 4.dp)) }
}

/** Sign in to Nekko Cloud: Apple, GitHub or Google in the browser, or an emailed code.
 *  When the API returns account-not-available (waitlist mode), shows the Coming soon screen. */
@Composable
internal fun CloudSignIn(app: NekkoApp) {
    val p = Nekko.palette
    val state = rememberCloudSignIn(app.cloud, app.browserSignIn)
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // The mark stands on the screen alone: no plate behind an icon (design system).
        Icon(painterResource(R.drawable.splash_mark), contentDescription = null, tint = p.accent, modifier = Modifier.size(72.dp))
        // Coming soon, when waitlist mode blocked the sign-in, has a title of its own.
        if (state.comingSoon) return@Column CloudSignInFields(state)
        val sent = state.sent
        Text(stringResource(if (sent) R.string.cloud_check_email else R.string.cloud_sign_in_title), style = MaterialTheme.typography.headlineSmall, color = p.ink, textAlign = TextAlign.Center)
        Text(
            if (sent) stringResource(R.string.cloud_code_sent, state.email.trim()) else stringResource(R.string.cloud_sign_in_body),
            style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, textAlign = TextAlign.Center,
        )
        CloudSignInFields(state)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 6.dp)) {
            Icon(Icons.Outlined.Lock, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(16.dp))
            Text(stringResource(R.string.cloud_privacy), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        }
    }
}

/** The browser sign-in on its way out and back ([NekkoApp.finishCloudSignIn]): what it started with, and what went wrong. */
class BrowserSignIn(
    val error: MutableStateFlow<String?> = MutableStateFlow(null),
    val starting: (CloudSync.OAuthStart?) -> Unit = {},
)

/** A sign-in being filled in, on the Nekko Cloud page or in Library's Share sheet (#5711). */
internal class CloudSignInState(val cloud: CloudSync, val browser: BrowserSignIn, generic: String, email: MutableState<String>, code: MutableState<String>, sent: MutableState<Boolean>) {
    var email by email
    var code by code
    /** The code's field is showing. */
    var sent by sent
    val runner = CloudRunner(generic)
    val comingSoon get() = runner.errorCode == "account-not-available"
}

@Composable
internal fun rememberCloudSignIn(cloud: CloudSync, browser: BrowserSignIn): CloudSignInState {
    val generic = stringResource(R.string.cloud_failed)
    val email = rememberSaveable { mutableStateOf("") }
    val code = rememberSaveable { mutableStateOf("") }
    val sent = rememberSaveable { mutableStateOf(false) }
    return remember(cloud) { CloudSignInState(cloud, browser, generic, email, code, sent) }
}

/** Every way to sign in, then the code's field once it is sent. */
@Composable
internal fun ColumnScope.CloudSignInFields(state: CloudSignInState) {
    val p = Nekko.palette
    val cloud = state.cloud
    val runner = state.runner
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val noBrowser = stringResource(R.string.cloud_no_browser)
    val browserError by state.browser.error.collectAsStateWithLifecycle()
    if (state.comingSoon) return CloudComingSoon(context)

    fun verify() = scope.launch { if (!runner.run { cloud.verifyCode(state.email.trim(), state.code) }) state.code = "" }
    fun oauth(provider: String) = scope.launch {
        state.browser.error.value = null
        runner.run {
            val start = cloud.oauthStart(provider)
            state.browser.starting(start)
            try {
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(start.url)))
            } catch (_: ActivityNotFoundException) {
                state.browser.starting(null)
                throw CloudError(noBrowser)
            }
        }
    }

    if (state.sent) {
        OutlinedTextField(
            value = state.code,
            onValueChange = { new ->
                state.code = new.filter(Char::isDigit).take(6)
                if (state.code.length == 6) verify()
            },
            label = { Text(stringResource(R.string.cloud_code_label)) }, singleLine = true,
            textStyle = MaterialTheme.typography.headlineSmall.copy(fontFamily = FontFamily.Monospace, textAlign = TextAlign.Center),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
            modifier = Modifier.fillMaxWidth().testTag("cloud.code"),
        )
        Button(onClick = { verify() }, enabled = !runner.busy && state.code.length == 6, modifier = Modifier.fillMaxWidth().height(48.dp)) {
            Text(stringResource(if (runner.busy) R.string.cloud_signing_in else R.string.cloud_sign_in))
        }
        TextButton(onClick = { state.sent = false; state.code = "" }) { Text(stringResource(R.string.cloud_different_email), color = p.inkSoft) }
    } else {
        PasskeySignInButton(cloud, enabled = !runner.busy, onBusy = { runner.busy = it }, onFailure = { runner.error = it })
        ProviderButton(stringResource(R.string.cloud_continue_apple), null, !runner.busy) { oauth("apple") }
        ProviderButton(stringResource(R.string.cloud_continue_github), R.drawable.connector_github, !runner.busy) { oauth("github") }
        ProviderButton(stringResource(R.string.cloud_continue_google), R.drawable.provider_google, !runner.busy) { oauth("google") }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            HorizontalDivider(Modifier.weight(1f), color = p.line)
            Text(stringResource(R.string.cloud_or), style = MaterialTheme.typography.labelSmall, color = p.inkFaint)
            HorizontalDivider(Modifier.weight(1f), color = p.line)
        }
        OutlinedTextField(
            value = state.email, onValueChange = { state.email = it }, label = { Text(stringResource(R.string.cloud_email)) }, singleLine = true,
            placeholder = { Text("you@example.com") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, autoCorrectEnabled = false),
            modifier = Modifier.fillMaxWidth().testTag("cloud.email"),
        )
        Button(
            onClick = { scope.launch { if (runner.run { cloud.sendCode(state.email.trim()) }) state.sent = true } },
            enabled = !runner.busy && state.email.contains('@'),
            modifier = Modifier.fillMaxWidth().height(48.dp).testTag("cloud.sendCode"),
        ) { Text(stringResource(if (runner.busy) R.string.cloud_sending else R.string.cloud_send_code)) }
    }
    (runner.error ?: browserError)?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center) }
}

/** Coming soon, shown shown when the cloud API returns account-not-available (Floop #4628).
 *  "Join the waitlist" opens the beta page in the browser. */
@Composable
private fun ColumnScope.CloudComingSoon(context: android.content.Context) {
    val p = Nekko.palette
    Text(stringResource(R.string.cloud_coming_soon_title), style = MaterialTheme.typography.headlineSmall, color = p.ink, textAlign = TextAlign.Center)
    Text(stringResource(R.string.cloud_coming_soon_body), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, textAlign = TextAlign.Center)
    Button(
        onClick = {
            try {
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://nekkoagent.com/beta?source=android")))
            } catch (_: ActivityNotFoundException) {}
        },
        modifier = Modifier.fillMaxWidth().height(48.dp).testTag("cloud.joinWaitlist"),
    ) {
        Text(stringResource(R.string.cloud_join_waitlist))
    }
}

@Composable
private fun ProviderButton(title: String, mark: Int?, enabled: Boolean, onClick: () -> Unit) {
    OutlinedButton(onClick = onClick, enabled = enabled, modifier = Modifier.fillMaxWidth().height(48.dp)) {
        if (mark != null) {
            Icon(painterResource(mark), contentDescription = null, modifier = Modifier.size(20.dp))
            Spacer(Modifier.size(8.dp))
        }
        Text(title, fontWeight = FontWeight.Medium)
    }
}
