package com.nekko.android.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.components.NCard
import com.nekko.android.ui.components.SectionHeader
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.CloudSync
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Close account: starts the 14-day grace period via POST /v1/account/closure (#4284).
 * Shows what gets deleted and what is kept for legal reasons (invoices, 7 years), then a
 * confirmation button. After closing, the server signs out all devices; we navigate to
 * the Cloud sign-in screen.
 *
 * Also satisfies the Google Play account deletion policy (5.1.1(v)): a deletion path
 * reachable from Settings in the app without needing to visit a website.
 * The companion web deletion page at nekkoagent.com/account is also noted in the PR
 * description for the Play Console Data safety form.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountCloseScreen(cloud: CloudSync, onBack: () -> Unit, onClosed: () -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.account_close_title)) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.chats_back))
                    }
                },
                actions = {
                    if (busy) CircularProgressIndicator(Modifier.size(20.dp).padding(end = 16.dp), strokeWidth = 2.dp, color = p.accent)
                },
            )
        },
    ) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).padding(horizontal = 16.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(0.dp),
        ) {
            Spacer(Modifier.height(8.dp))

            SectionHeader(stringResource(R.string.account_close_section_deleted))
            NCard {
                CloseItem(stringResource(R.string.account_close_item_account))
                CloseItem(stringResource(R.string.account_close_item_chats))
                CloseItem(stringResource(R.string.account_close_item_subscription))
            }

            SectionHeader(stringResource(R.string.account_close_section_kept))
            NCard {
                CloseItem(stringResource(R.string.account_close_item_invoices))
            }

            Spacer(Modifier.height(16.dp))
            Text(
                stringResource(R.string.account_close_grace),
                style = MaterialTheme.typography.bodyMedium,
                color = p.inkSoft,
            )
            Spacer(Modifier.height(24.dp))

            Button(
                onClick = {
                    scope.launch {
                        busy = true
                        error = null
                        try {
                            cloud.closeAccount()
                            onClosed()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = e.message ?: context.getString(R.string.cloud_failed)
                        } finally {
                            busy = false
                        }
                    }
                },
                enabled = !busy,
                colors = ButtonDefaults.buttonColors(containerColor = p.danger),
                modifier = Modifier.fillMaxWidth().testTag("account.closeConfirm"),
            ) {
                Text(if (busy) stringResource(R.string.account_close_working) else stringResource(R.string.account_close_confirm_btn))
            }

            error?.let { msg ->
                Spacer(Modifier.height(8.dp))
                Text(msg, color = p.danger, style = MaterialTheme.typography.bodySmall)
            }

            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun CloseItem(text: String) {
    val p = Nekko.palette
    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 8.dp)) {
        Text("•", color = p.inkSoft, modifier = Modifier.padding(end = 8.dp))
        Text(text, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
    }
}
