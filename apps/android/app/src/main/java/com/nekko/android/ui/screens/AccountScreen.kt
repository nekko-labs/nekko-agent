package com.nekko.android.ui.screens

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.ExitToApp
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.DevicesOther
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Email
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.NekkoApp
import com.nekko.android.R
import com.nekko.android.ui.components.NCard
import com.nekko.android.ui.components.Notice
import com.nekko.android.ui.components.ProfileMark
import com.nekko.android.ui.components.RowDivider
import com.nekko.android.ui.components.SectionHeader
import com.nekko.android.ui.components.Tone
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.CloudSync
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/**
 * Account management screen (#4284, the iPhone's counterpart). Shows:
 * - Profile: email (read-only), display name
 * - Plan: read-only label plus a "Manage billing" row that opens nekkoagent.com/account
 * - Email preferences: marketing and product-updates consent toggles (from /v1/account/profile)
 * - Signed-in devices row (opens AccountSessionsScreen)
 * - Data: Download my data, Close account (14-day grace), Delete account (immediate)
 * - Sign out
 *
 * Google Play policy note: the in-app delete satisfies Play's account deletion requirement
 * (policy 5.1.1(v), introduced 2022). The "Manage billing" row opens nekkoagent.com/account;
 * this is management of an existing subscription, not a new purchase of a digital good
 * available in-app, which is permitted under Play's external payments policy. Wording is
 * neutral ("Manage your account at nekkoagent.com") and does not direct users to avoid
 * Play Billing to circumvent the fee.
 *
 * Reopen flow: if /v1/auth/me returns `closing: { deleteAt }` (#4282), the account's
 * closing field is non-null and a warning banner with a Reopen button appears here.
 * When #4282 is not yet live, closing is always null and the banner is hidden.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountScreen(
    app: NekkoApp,
    onBack: () -> Unit,
    onSessions: () -> Unit,
    onClose: () -> Unit,
    onDelete: () -> Unit,
    onSignedOut: () -> Unit,
) {
    val p = Nekko.palette
    val cloud = app.cloud
    val v by cloud.view.collectAsStateWithLifecycle()
    val account = v.account ?: run { onBack(); return }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    // Capture strings for use inside coroutines (stringResource() is composable-only).
    val errFallback = stringResource(R.string.cloud_failed)
    val downloadChooserTitle = stringResource(R.string.account_download_data)
    val planLabel = when (account.plan) {
        "pro" -> stringResource(R.string.account_plan_pro)
        "team" -> stringResource(R.string.account_plan_enterprise)
        "trial" -> stringResource(R.string.account_plan_trial)
        else -> stringResource(R.string.account_plan_free)
    }

    // Profile state: loaded once on entry.
    var marketing by remember { mutableStateOf(false) }
    var productUpdates by remember { mutableStateOf(false) }
    var profileLoaded by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        try {
            val profile = cloud.accountProfile()
            marketing = profile.marketing
            productUpdates = profile.productUpdates
            profileLoaded = true
        } catch (_: CancellationException) {
            throw CancellationException()
        } catch (e: Exception) {
            error = e.message ?: errFallback
        }
    }

    // Export: separate busy flag so the main spinner stays independent.
    var downloading by remember { mutableStateOf(false) }

    // 14-day grace period: account.closing is non-null once #4282 ships.
    val closing = account.closing

    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.account_title)) },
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
            Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()),
        ) {
            // Reopen banner: shown when the account is in its 14-day grace period.
            if (closing != null) {
                val deleteDate = runCatching {
                    DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)
                        .withZone(ZoneId.systemDefault())
                        .format(Instant.parse(closing))
                }.getOrElse { closing }
                Notice(
                    text = stringResource(R.string.account_reopen_body, deleteDate),
                    tone = Tone.WARNING,
                    modifier = Modifier.padding(horizontal = 16.dp).padding(top = 12.dp),
                )
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                    TextButton(onClick = {
                        scope.launch {
                            busy = true
                            error = null
                            try {
                                cloud.cancelClosure()
                            } catch (e: Exception) {
                                if (e is CancellationException) throw e
                                error = e.message ?: errFallback
                            } finally {
                                busy = false
                            }
                        }
                    }) {
                        Text(stringResource(R.string.account_reopen_btn), color = p.accent)
                    }
                }
            }

            // Profile: email and display name.
            SectionHeader(stringResource(R.string.cloud_account_header))
            v.look?.let { look ->
                Box(Modifier.fillMaxWidth().padding(bottom = 12.dp), contentAlignment = Alignment.Center) { ProfileMark(look, size = 72.dp) }
            }
            NCard(modifier = Modifier.padding(horizontal = 16.dp)) {
                AccountInfoRow("Email", account.email)
                account.displayName?.takeIf { it.isNotBlank() }?.let { name ->
                    RowDivider()
                    AccountInfoRow("Name", name)
                }
            }

            // Sign-in: the passkeys (#4649). The email code always works.
            PasskeySection(cloud)

            // Plan: read-only name plus Manage billing link.
            SectionHeader(stringResource(R.string.account_section_plan))
            NCard(modifier = Modifier.padding(horizontal = 16.dp)) {
                Text(
                    planLabel,
                    style = MaterialTheme.typography.bodyLarge,
                    color = p.ink,
                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 8.dp),
                )
                RowDivider()
                AccountRow(
                    title = stringResource(R.string.account_manage_billing),
                    sub = stringResource(R.string.account_manage_billing_sub),
                    icon = Icons.Outlined.OpenInBrowser,
                    modifier = Modifier.testTag("account.manageBilling"),
                ) {
                    try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://nekkoagent.com/account")))
                    } catch (_: ActivityNotFoundException) { /* no browser */ }
                }
            }

            // Email preferences.
            if (profileLoaded) {
                SectionHeader(stringResource(R.string.account_section_email_prefs))
                NCard(modifier = Modifier.padding(horizontal = 16.dp)) {
                    ConsentRow(
                        label = stringResource(R.string.account_pref_marketing),
                        checked = marketing,
                        modifier = Modifier.testTag("account.pref.marketing"),
                    ) { v ->
                        marketing = v
                        scope.launch { runCatching { cloud.updateProfile(marketing = v) } }
                    }
                    RowDivider()
                    ConsentRow(
                        label = stringResource(R.string.account_pref_product_updates),
                        checked = productUpdates,
                        modifier = Modifier.testTag("account.pref.productUpdates"),
                    ) { v ->
                        productUpdates = v
                        scope.launch { runCatching { cloud.updateProfile(productUpdates = v) } }
                    }
                }
            }

            // Signed-in devices.
            SectionHeader(stringResource(R.string.account_section_devices))
            NCard(modifier = Modifier.padding(horizontal = 16.dp)) {
                AccountRow(
                    title = stringResource(R.string.account_sessions_title),
                    icon = Icons.Outlined.DevicesOther,
                    modifier = Modifier.testTag("account.sessions"),
                    onClick = onSessions,
                )
            }

            // Data management.
            SectionHeader(stringResource(R.string.account_section_data))
            NCard(modifier = Modifier.padding(horizontal = 16.dp)) {
                AccountRow(
                    title = if (downloading) stringResource(R.string.account_downloading) else stringResource(R.string.account_download_data),
                    sub = if (!downloading) stringResource(R.string.account_download_data_sub) else null,
                    icon = Icons.Outlined.Download,
                    modifier = Modifier.testTag("account.downloadData"),
                ) {
                    if (downloading) return@AccountRow
                    scope.launch {
                        downloading = true
                        error = null
                        try {
                            val bytes = cloud.exportDataBytes()
                            val dir = File(context.cacheDir, "data-export").apply { mkdirs() }
                            // Replace any previous export file.
                            val file = File(dir, "nekko-account-export.json")
                            file.writeBytes(bytes)
                            // Use the dedicated export FileProvider authority (account_export_paths.xml).
                            val uri = FileProvider.getUriForFile(context, "${context.packageName}.exports", file)
                            val send = Intent(Intent.ACTION_SEND).apply {
                                type = "application/json"
                                putExtra(Intent.EXTRA_STREAM, uri)
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }
                            context.startActivity(Intent.createChooser(send, downloadChooserTitle))
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = e.message ?: errFallback
                        } finally {
                            downloading = false
                        }
                    }
                }
                RowDivider()
                AccountRow(
                    title = stringResource(R.string.account_close_account),
                    sub = stringResource(R.string.account_close_account_sub),
                    icon = Icons.AutoMirrored.Outlined.ExitToApp,
                    titleColor = p.danger,
                    modifier = Modifier.testTag("account.closeAccount"),
                    onClick = onClose,
                )
                RowDivider()
                AccountRow(
                    title = stringResource(R.string.account_delete_account),
                    sub = stringResource(R.string.account_delete_account_sub),
                    icon = Icons.Outlined.Delete,
                    titleColor = p.danger,
                    modifier = Modifier.testTag("account.deleteAccount"),
                    onClick = onDelete,
                )
            }

            // Sign out.
            Spacer(Modifier.height(16.dp))
            NCard(modifier = Modifier.padding(horizontal = 16.dp)) {
                AccountRow(
                    title = stringResource(R.string.cloud_sign_out),
                    icon = Icons.AutoMirrored.Outlined.ExitToApp,
                    titleColor = p.danger,
                    hasChevron = false,
                    modifier = Modifier.testTag("account.signOut"),
                ) {
                    scope.launch {
                        busy = true
                        error = null
                        try {
                            cloud.signOut()
                            onSignedOut()
                        } catch (e: Exception) {
                            if (e is CancellationException) throw e
                            error = e.message ?: errFallback
                        } finally {
                            busy = false
                        }
                    }
                }
            }
            Text(
                stringResource(R.string.cloud_account_footer),
                style = MaterialTheme.typography.bodySmall,
                color = p.inkFaint,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
            )

            error?.let { msg ->
                Text(msg, color = p.danger, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            }

            Spacer(Modifier.height(24.dp))
        }
    }
}

/** A label + value info row for read-only profile data. */
@Composable
private fun AccountInfoRow(label: String, value: String) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 8.dp).heightIn(min = 40.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.padding(end = 4.dp))
        Text(value, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
    }
}

/** A material-style list row with a title, optional sub-line, icon and optional chevron. */
@Composable
internal fun AccountRow(
    title: String,
    sub: String? = null,
    icon: ImageVector? = null,
    titleColor: Color = Nekko.palette.ink,
    hasChevron: Boolean = true,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val p = Nekko.palette
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = titleColor)
            if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        }
        if (hasChevron) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(20.dp))
        }
    }
}

/** A toggle row for email consent preferences. */
@Composable
private fun ConsentRow(label: String, checked: Boolean, modifier: Modifier = Modifier, onToggle: (Boolean) -> Unit) {
    val p = Nekko.palette
    Row(
        modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(Icons.Outlined.Email, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
        Text(label, style = MaterialTheme.typography.bodyLarge, color = p.ink, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = onToggle)
    }
}
