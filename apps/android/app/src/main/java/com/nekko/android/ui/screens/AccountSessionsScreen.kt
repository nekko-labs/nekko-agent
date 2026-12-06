package com.nekko.android.ui.screens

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
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.components.NCard
import com.nekko.android.ui.components.RowDivider
import com.nekko.android.ui.components.SectionHeader
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.CloudSession
import com.nekko.protocol.CloudSync
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Signed-in devices: lists active /v1/account/sessions with sign-out per device (#4284).
 * "Sign out all other devices" calls POST /v1/account/sessions/revoke-others.
 * The current session is labelled "this device" and cannot be signed out here
 * (use sign out on the Account screen).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountSessionsScreen(cloud: CloudSync, onBack: () -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val generic = context.getString(R.string.cloud_failed)

    var sessions by remember { mutableStateOf<List<CloudSession>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var revoking by remember { mutableStateOf<CloudSession?>(null) }
    var revokingOthers by remember { mutableStateOf(false) }
    var toast by remember { mutableStateOf<String?>(null) }

    suspend fun load() {
        loading = true
        error = null
        try {
            sessions = cloud.accountSessions()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.message ?: generic
        } finally {
            loading = false
        }
    }

    LaunchedEffect(Unit) { load() }

    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.account_sessions_title)) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.chats_back))
                    }
                },
                actions = {
                    if (loading) CircularProgressIndicator(Modifier.size(20.dp).padding(end = 16.dp), strokeWidth = 2.dp, color = p.accent)
                },
            )
        },
    ) { padding ->
        PullToRefreshBox(isRefreshing = loading, onRefresh = { scope.launch { load() } }) {
            Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState())) {
                val others = sessions.filter { !it.isCurrent }
                val current = sessions.firstOrNull { it.isCurrent }

                // Current device.
                current?.let { s ->
                    SectionHeader(stringResource(R.string.account_sessions_title))
                    NCard(modifier = Modifier.padding(horizontal = 16.dp)) {
                        SessionRow(s, canRevoke = false, onRevoke = {})
                    }
                }

                // Other devices.
                if (others.isNotEmpty()) {
                    SectionHeader("Other devices")
                    NCard(modifier = Modifier.padding(horizontal = 16.dp)) {
                        others.forEachIndexed { i, s ->
                            if (i > 0) RowDivider()
                            SessionRow(
                                s,
                                canRevoke = true,
                                modifier = Modifier.testTag("session.${s.id}"),
                                onRevoke = { revoking = s },
                            )
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    NCard(modifier = Modifier.padding(horizontal = 16.dp)) {
                        AccountRow(
                            title = stringResource(R.string.account_devices_sign_out_others),
                            titleColor = p.danger,
                            hasChevron = false,
                            modifier = Modifier.testTag("session.revokeOthers"),
                        ) { revokingOthers = true }
                    }
                } else if (!loading) {
                    Text(
                        stringResource(R.string.account_sessions_empty),
                        style = MaterialTheme.typography.bodyMedium,
                        color = p.inkSoft,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
                    )
                }

                toast?.let { msg ->
                    Text(msg, color = p.success, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                }
                error?.let { msg ->
                    Text(msg, color = p.danger, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                }

                Spacer(Modifier.height(24.dp))
            }
        }
    }

    // Revoke one session.
    revoking?.let { s ->
        val label = s.label ?: "this device"
        AlertDialog(
            onDismissRequest = { revoking = null },
            title = { Text(stringResource(R.string.account_sessions_revoke_title, label)) },
            text = { Text(stringResource(R.string.account_sessions_revoke_msg)) },
            confirmButton = {
                TextButton(onClick = {
                    val id = s.id
                    revoking = null
                    scope.launch {
                        try {
                            cloud.revokeSession(id)
                            sessions = sessions.filter { it.id != id }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = e.message ?: generic
                        }
                    }
                }, modifier = Modifier.testTag("session.revokeConfirm")) {
                    Text(stringResource(R.string.account_sessions_revoke_btn), color = p.danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { revoking = null }) { Text(stringResource(R.string.chats_cancel)) }
            },
        )
    }

    // Revoke all others.
    if (revokingOthers) {
        val count = sessions.count { !it.isCurrent }
        AlertDialog(
            onDismissRequest = { revokingOthers = false },
            title = { Text(stringResource(R.string.account_devices_sign_out_others_confirm, count)) },
            text = { Text(stringResource(R.string.account_devices_sign_out_others_confirm_msg)) },
            confirmButton = {
                TextButton(onClick = {
                    revokingOthers = false
                    scope.launch {
                        try {
                            val n = cloud.revokeOtherSessions()
                            sessions = sessions.filter { it.isCurrent }
                            toast = context.getString(R.string.account_devices_revoked_count, n)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = e.message ?: generic
                        }
                    }
                }, modifier = Modifier.testTag("session.revokeOthersConfirm")) {
                    Text(stringResource(R.string.account_sessions_revoke_btn), color = p.danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { revokingOthers = false }) { Text(stringResource(R.string.chats_cancel)) }
            },
        )
    }
}

@Composable
private fun SessionRow(
    session: CloudSession,
    canRevoke: Boolean,
    modifier: Modifier = Modifier,
    onRevoke: () -> Unit,
) {
    val p = Nekko.palette
    Row(
        modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f)) {
            val nameLabel = buildString {
                append(session.label ?: "Unknown device")
                if (session.isCurrent) append(" · ${stringResource(R.string.account_devices_current)}")
            }
            Text(nameLabel, style = MaterialTheme.typography.bodyLarge, color = p.ink)
            val sub = buildString {
                session.purpose?.let { append(it); append(" · ") }
                val lastUsed = session.lastUsedAt
                if (lastUsed != null) {
                    append(stringResource(R.string.account_sessions_last_used, com.nekko.android.util.localAgo(parseIso(lastUsed))))
                } else {
                    append(stringResource(R.string.account_sessions_never_used))
                }
                if (session.hasSyncDevice) append(" · ${stringResource(R.string.account_sessions_has_sync)}")
            }
            Text(sub, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        }
        if (canRevoke) {
            TextButton(onClick = onRevoke) {
                Text(stringResource(R.string.account_devices_sign_out), color = p.danger)
            }
        }
    }
}

/** Parse an ISO-8601 string to epoch millis for [com.nekko.android.util.localAgo]. */
private fun parseIso(iso: String): Long = runCatching { java.time.Instant.parse(iso).toEpochMilli() }.getOrDefault(0L)
