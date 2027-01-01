package com.nekko.android.ui.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.foundation.clickable
import com.nekko.android.R
import com.nekko.android.ui.Routes
import com.nekko.android.ui.components.ProfileMark
import com.nekko.android.ui.components.SectionHeader

/** Settings → Nekko Cloud, the first group (#2835): who is signed in, or the way to sign in. */
@Composable
fun CloudSection(deps: SettingsDeps) {
    val cloud = deps.cloud ?: return
    val v by cloud.view.collectAsStateWithLifecycle()

    Column(Modifier.padding(horizontal = 16.dp)) {
        QuietLinkRow(
            v.look?.name?.takeIf { it.isNotBlank() } ?: stringResource(R.string.cloud_title), Icons.Outlined.Cloud,
            v.account?.email?.takeIf { v.signedIn } ?: stringResource(R.string.cloud_settings_signed_out),
            Modifier.testTag("settings.cloud"),
            mark = v.look?.let { look -> { ProfileMark(look) } },
        ) { deps.open(Routes.CLOUD) }
        v.account?.takeIf { v.signedIn }?.let { account ->
            androidx.compose.foundation.layout.Box(Modifier.clickable { deps.open(Routes.ACCOUNT) }) {
                Membership(account.plan)
            }
        }
    }
}
