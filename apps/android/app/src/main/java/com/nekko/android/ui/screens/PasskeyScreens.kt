package com.nekko.android.ui.screens

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.passkeys.CredentialManagerPasskeys
import com.nekko.android.passkeys.PasskeyAccount
import com.nekko.android.passkeys.PasskeyResult
import com.nekko.android.passkeys.PasskeySupport
import com.nekko.android.ui.components.SectionHeader
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.CloudSync
import com.nekko.protocol.Passkey
import com.nekko.protocol.PasskeyState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/*
 * Account passkeys on the phone (#4649, decision 0176), from nekko-designs/web-sign-in-design-v3.html: the one-time
 * offer, the sign-in button, the reminder, and the list with a confirmed Remove. Icons stand on the screen alone
 * (no circle or plate): inkSoft at rest, the success colour for the saved check. The server decides when to offer
 * and when to remind; this file only draws it.
 */

/** Words for a ceremony that failed, never the platform's own text. */
@Composable
internal fun passkeyFailure(f: PasskeyResult.Failed): String = f.message ?: stringResource(
    when (f.why) {
        PasskeyResult.Why.NO_PASSKEY -> R.string.passkey_err_none
        PasskeyResult.Why.UNSUPPORTED -> R.string.passkey_err_unsupported
        PasskeyResult.Why.NOT_ASSOCIATED -> R.string.passkey_err_not_associated
        PasskeyResult.Why.UNREADABLE -> R.string.passkey_err_unreadable
        PasskeyResult.Why.CLOUD, PasskeyResult.Why.OTHER -> R.string.passkey_err_other
    },
)

/** The one-time offer after sign-in: Create a passkey is the primary, Not now moves on. Resolves through [onDone]. */
@Composable
fun PasskeyOffer(cloud: CloudSync, onDone: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val account = remember(context) { PasskeyAccount(cloud, CredentialManagerPasskeys(context)) }
    val name = stringResource(R.string.passkey_default_name)
    val cancelledText = stringResource(R.string.passkey_cancelled)
    var working by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf(false) }
    var neutral by remember { mutableStateOf<String?>(null) }
    var failure by remember { mutableStateOf<PasskeyResult.Failed?>(null) }

    // Shown means offered: leaving the step does not bring it back.
    LaunchedEffect(Unit) { runCatching { cloud.passkeyPrompt("offered") } }
    LaunchedEffect(saved) { if (saved) { delay(HOLD_MS); onDone() } }

    PasskeyOfferView(
        saved = saved, working = working, neutral = neutral, failure = failure?.let { passkeyFailure(it) },
        onCreate = {
            working = true; neutral = null; failure = null
            scope.launch {
                when (val r = account.add(name)) {
                    is PasskeyResult.Ok -> saved = true
                    is PasskeyResult.Cancelled -> neutral = cancelledText
                    is PasskeyResult.Failed -> failure = r
                }
                working = false
            }
        },
        onNotNow = onDone,
    )
}

/** The offer's screen, stateless (the evidence test draws every state of it). */
@Composable
internal fun PasskeyOfferView(saved: Boolean, working: Boolean, neutral: String?, failure: String?, onCreate: () -> Unit, onNotNow: () -> Unit) {
    val p = Nekko.palette
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp).testTag("passkey.offer"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
    ) {
        Icon(if (saved) Icons.Outlined.Check else Icons.Outlined.Key, contentDescription = null, tint = if (saved) p.success else p.inkSoft, modifier = Modifier.size(48.dp))
        Text(stringResource(if (saved) R.string.passkey_saved_title else R.string.passkey_offer_title), style = MaterialTheme.typography.headlineSmall, color = p.ink, textAlign = TextAlign.Center)
        Text(
            stringResource(if (saved) R.string.passkey_saved_body else R.string.passkey_offer_body),
            style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, textAlign = TextAlign.Center,
        )
        if (!saved) {
            Button(
                onClick = onCreate,
                enabled = !working,
                modifier = Modifier.fillMaxWidth().height(48.dp).testTag("passkey.create"),
            ) {
                if (working) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = p.accentInk)
                else Icon(Icons.Outlined.Key, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.size(8.dp))
                Text(stringResource(if (working) R.string.passkey_waiting else if (neutral != null || failure != null) R.string.passkey_try_again else R.string.passkey_create))
            }
            TextButton(onClick = onNotNow, enabled = !working, modifier = Modifier.testTag("passkey.notNow")) { Text(stringResource(R.string.passkey_not_now), color = p.inkSoft) }
            neutral?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, textAlign = TextAlign.Center) }
            failure?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, textAlign = TextAlign.Center) }
        }
    }
}

private const val HOLD_MS = 1300L

/** "Sign in with a passkey", wherever this phone supports passkeys. [onDone] runs after a successful sign-in; failures go to [onFailure]. */
@Composable
fun PasskeySignInButton(cloud: CloudSync, enabled: Boolean, onBusy: (Boolean) -> Unit, onFailure: (String?) -> Unit) {
    val p = Nekko.palette
    val context = LocalContext.current
    if (!PasskeySupport.available(context)) return
    val scope = rememberCoroutineScope()
    val account = remember(context) { PasskeyAccount(cloud, CredentialManagerPasskeys(context)) }
    val quiet = stringResource(R.string.passkey_sign_in_cancelled)
    var working by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<PasskeyResult.Failed?>(null) }
    OutlinedButton(
        onClick = {
            working = true; onBusy(true); onFailure(null)
            scope.launch {
                try {
                    when (val r = account.signIn()) {
                        // Signed in: the screen swaps itself, as after an email code.
                        is PasskeyResult.Ok -> Unit
                        // A closed sheet is not an error: the email field is right there.
                        is PasskeyResult.Cancelled -> onFailure(quiet)
                        is PasskeyResult.Failed -> failure = r
                    }
                } catch (e: CancellationException) {
                    throw e
                } finally {
                    working = false; onBusy(false)
                }
            }
        },
        enabled = enabled && !working,
        modifier = Modifier.fillMaxWidth().height(48.dp).testTag("passkey.signIn"),
    ) {
        Icon(Icons.Outlined.Key, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
        Spacer(Modifier.size(8.dp))
        Text(stringResource(if (working) R.string.passkey_waiting else R.string.passkey_sign_in), fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
    }
    failure?.let { Text(passkeyFailure(it), style = MaterialTheme.typography.bodySmall, color = p.danger, textAlign = TextAlign.Center) }
}

private val shortDate: DateTimeFormatter = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withZone(ZoneId.systemDefault())
private fun when_(iso: String?): String = iso?.let { runCatching { shortDate.format(Instant.parse(it)) }.getOrNull() }.orEmpty()

/**
 * Account > Sign-in: the reminder (when the server says so), the passkeys with Add, and Remove behind a confirmation
 * that says the email code still works. No card, no Undo toast.
 */
@Composable
fun PasskeySection(cloud: CloudSync) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val account = remember(context) { PasskeyAccount(cloud, CredentialManagerPasskeys(context)) }
    val supported = remember { PasskeySupport.available(context) }
    // Strings through the configuration-aware resources (lint: LocalContextGetResourceValueCall).
    val resources = LocalResources.current
    val name = stringResource(R.string.passkey_default_name)
    val cancelledText = stringResource(R.string.passkey_cancelled)
    var state by remember { mutableStateOf<PasskeyState?>(null) }
    var unavailable by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    var neutral by remember { mutableStateOf<String?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    var removing by remember { mutableStateOf<String?>(null) }
    var reminderGone by remember { mutableStateOf(false) }
    val generic = stringResource(R.string.cloud_failed)

    suspend fun load() {
        try { state = cloud.passkeyState(); unavailable = false }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { if (state == null) unavailable = true }
    }
    LaunchedEffect(Unit) { load() }

    fun add() {
        if (adding) return
        adding = true; neutral = null; failure = null
        scope.launch {
            try {
                when (val r = account.add(name)) {
                    is PasskeyResult.Ok -> { reminderGone = true; load() }
                    is PasskeyResult.Cancelled -> neutral = cancelledText
                    is PasskeyResult.Failed -> failure = r.message ?: resources.getString(failureRes(r))
                }
            } finally { adding = false }
        }
    }

    PasskeyListView(
        state = state, unavailable = unavailable, supported = supported, adding = adding, neutral = neutral, failure = failure,
        removing = removing, reminderVisible = !reminderGone,
        onAdd = { add() },
        onLater = {
            reminderGone = true
            scope.launch { runCatching { cloud.passkeyPrompt("later") } }
        },
        onAskRemove = { removing = it },
        onCancelRemove = { removing = null },
        onRemove = { k ->
            scope.launch {
                try { cloud.removePasskey(k.id); removing = null; load() }
                catch (e: CancellationException) { throw e }
                catch (e: Exception) { failure = e.message ?: generic }
            }
        },
    )
}

/** Account > Sign-in, stateless (the evidence test draws every state of it). */
@Composable
internal fun PasskeyListView(
    state: PasskeyState?, unavailable: Boolean, supported: Boolean, adding: Boolean, neutral: String?, failure: String?,
    removing: String?, reminderVisible: Boolean,
    onAdd: () -> Unit, onLater: () -> Unit, onAskRemove: (String) -> Unit, onCancelRemove: () -> Unit, onRemove: (Passkey) -> Unit,
) {
    val p = Nekko.palette
    Spacer(Modifier.height(20.dp))
    SectionHeader(stringResource(R.string.passkey_section))
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).animateContentSize().testTag("passkey.section")) {
        val s = state
        if (s == null) {
            Text(stringResource(if (unavailable) R.string.passkey_unavailable else R.string.passkey_loading), style = MaterialTheme.typography.bodyMedium, color = p.inkFaint, modifier = Modifier.padding(vertical = 8.dp))
            return@Column
        }
        if (s.reminder && reminderVisible && supported) {
            Column(Modifier.padding(vertical = 8.dp).testTag("passkey.reminder"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.passkey_offer_body), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = onAdd, enabled = !adding) { Text(stringResource(R.string.passkey_add)) }
                    TextButton(onClick = onLater, modifier = Modifier.testTag("passkey.later")) { Text(stringResource(R.string.passkey_later), color = p.inkSoft) }
                }
            }
        }
        if (s.passkeys.isEmpty()) {
            Text(stringResource(R.string.passkey_list_empty), style = MaterialTheme.typography.bodyMedium, color = p.inkFaint, modifier = Modifier.padding(vertical = 8.dp))
        }
        s.passkeys.forEach { k ->
            PasskeyRow(k, confirming = removing == k.id, onAskRemove = { onAskRemove(k.id) }, onCancel = onCancelRemove, onRemove = { onRemove(k) })
        }
        if (supported && s.passkeys.size < s.max) {
            val addButtonModifier = Modifier.padding(top = 8.dp).testTag("passkey.add")
            if (s.passkeys.isEmpty()) Button(onClick = onAdd, enabled = !adding, modifier = addButtonModifier) { AddLabel(adding) }
            else OutlinedButton(onClick = onAdd, enabled = !adding, modifier = addButtonModifier) { AddLabel(adding) }
        }
        neutral?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(top = 8.dp)) }
        failure?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(top = 8.dp)) }
        Text(stringResource(R.string.passkey_footer), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.padding(top = 8.dp))
    }
}

private fun failureRes(f: PasskeyResult.Failed): Int = when (f.why) {
    PasskeyResult.Why.NO_PASSKEY -> R.string.passkey_err_none
    PasskeyResult.Why.UNSUPPORTED -> R.string.passkey_err_unsupported
    PasskeyResult.Why.NOT_ASSOCIATED -> R.string.passkey_err_not_associated
    PasskeyResult.Why.UNREADABLE -> R.string.passkey_err_unreadable
    PasskeyResult.Why.CLOUD, PasskeyResult.Why.OTHER -> R.string.passkey_err_other
}

@Composable
private fun AddLabel(adding: Boolean) {
    Icon(Icons.Outlined.Key, contentDescription = null, modifier = Modifier.size(18.dp))
    Spacer(Modifier.size(8.dp))
    Text(stringResource(if (adding) R.string.passkey_waiting else R.string.passkey_add))
}

/** One passkey. Remove opens in place to "Remove (name)?" with Remove and Cancel. */
@Composable
private fun PasskeyRow(k: Passkey, confirming: Boolean, onAskRemove: () -> Unit, onCancel: () -> Unit, onRemove: () -> Unit) {
    val p = Nekko.palette
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).animateContentSize().testTag("passkey.row"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        if (!confirming) Icon(Icons.Outlined.Key, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f)) {
            if (confirming) {
                Text(stringResource(R.string.passkey_remove_title, k.name), color = p.ink)
                Text(stringResource(R.string.passkey_remove_body), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
            } else {
                Text(k.name, color = p.ink, maxLines = 1)
                val detail = buildString {
                    append(stringResource(R.string.passkey_added_on, when_(k.createdAt)))
                    if (k.lastUsedAt != null) append(" · ").append(stringResource(R.string.passkey_used_on, when_(k.lastUsedAt)))
                    if (k.synced) append(" · ").append(stringResource(R.string.passkey_synced))
                }
                Text(detail, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
            }
        }
        if (confirming) {
            TextButton(onClick = onRemove, modifier = Modifier.testTag("passkey.remove.confirm")) { Text(stringResource(R.string.passkey_remove), color = p.danger) }
            TextButton(onClick = onCancel) { Text(stringResource(R.string.chats_cancel), color = p.inkSoft) }
        } else {
            TextButton(onClick = onAskRemove, modifier = Modifier.testTag("passkey.remove")) { Text(stringResource(R.string.passkey_remove), color = p.danger) }
        }
    }
}
