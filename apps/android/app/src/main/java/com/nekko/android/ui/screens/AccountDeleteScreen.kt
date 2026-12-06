package com.nekko.android.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.CloudSync
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Delete account immediately via DELETE /v1/account (#4284).
 * The user must type their email address to confirm: a guard against taps. The existing
 * DELETE /v1/account endpoint (from the original account.ts, before task C) is used.
 *
 * Also satisfies the Google Play account deletion policy (5.1.1(v)).
 * Note in PR: Play Console Data safety form should link to nekkoagent.com/account as the
 * web deletion location (task G builds that page).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountDeleteScreen(
    cloud: CloudSync,
    accountEmail: String,
    onBack: () -> Unit,
    onDeleted: () -> Unit,
) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    var confirmation by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    val confirmed = confirmation.trim().equals(accountEmail, ignoreCase = true)

    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.account_delete_title)) },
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
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Spacer(Modifier.height(8.dp))

            Text(
                stringResource(R.string.account_delete_body),
                style = MaterialTheme.typography.bodyMedium,
                color = p.inkSoft,
            )

            OutlinedTextField(
                value = confirmation,
                onValueChange = { confirmation = it },
                label = { Text(stringResource(R.string.account_delete_confirm_label)) },
                placeholder = { Text(accountEmail) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
                modifier = Modifier.fillMaxWidth().testTag("account.deleteConfirmEmail"),
            )

            Button(
                onClick = {
                    scope.launch {
                        busy = true
                        error = null
                        try {
                            cloud.deleteAccount()
                            onDeleted()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = e.message ?: context.getString(R.string.cloud_failed)
                        } finally {
                            busy = false
                        }
                    }
                },
                enabled = !busy && confirmed,
                colors = ButtonDefaults.buttonColors(containerColor = p.danger),
                modifier = Modifier.fillMaxWidth().testTag("account.deleteConfirm"),
            ) {
                Text(if (busy) stringResource(R.string.account_delete_working) else stringResource(R.string.account_delete_confirm_btn))
            }

            error?.let { msg ->
                Text(msg, color = p.danger, style = MaterialTheme.typography.bodySmall)
            }

            Spacer(Modifier.height(24.dp))
        }
    }
}
