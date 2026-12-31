package com.nekko.android.ui.settings

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.components.ComputerIcon
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.RelayRoute

@Composable
internal fun Membership(plan: String, expanded: Boolean = false) {
    val title = when (plan) {
        "pro" -> R.string.account_plan_pro
        "team" -> R.string.account_plan_enterprise
        "trial" -> R.string.account_plan_trial
        else -> R.string.account_plan_free
    }
    val p = Nekko.palette
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp))) {
            Image(ImageBitmap.imageResource(R.drawable.membership_sky), null, Modifier.matchParentSize(),
                contentScale = ContentScale.FillBounds, filterQuality = FilterQuality.None)
            Column(Modifier.fillMaxWidth(.58f).heightIn(min = 110.dp).padding(16.dp), verticalArrangement = Arrangement.Center) {
                Text(stringResource(R.string.cloud_title), color = Color.White, style = MaterialTheme.typography.labelMedium)
                Text(stringResource(title), color = Color.White, style = MaterialTheme.typography.headlineSmall)
            }
        }
        if (expanded) {
            for ((icon, text) in listOf(R.drawable.setting_relay to R.string.membership_relay, R.drawable.setting_sync to R.string.membership_sync)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Icon(painterResource(icon), null, Modifier.size(20.dp), tint = p.accent)
                    Text(stringResource(text), Modifier.weight(1f), color = p.ink, style = MaterialTheme.typography.bodyMedium)
                    if (title == R.string.account_plan_free) Text(stringResource(R.string.account_plan_pro), color = p.accent)
                }
            }
        }
    }
}

@Composable
internal fun HardwareArt(icon: String?, platform: String?, modifier: Modifier = Modifier) {
    val asset = when (icon) {
        "laptop" -> R.drawable.hardware_laptop
        "desktop" -> R.drawable.hardware_desktop
        "tower" -> R.drawable.hardware_tower
        "mini" -> R.drawable.hardware_mini
        "server", "rack" -> R.drawable.hardware_server
        null, "" -> if (platform == "darwin") R.drawable.hardware_laptop else R.drawable.hardware_desktop
        else -> null
    }
    if (asset != null) Image(painterResource(asset), null, modifier)
    else ComputerIcon(icon, size = 32.dp, tint = Nekko.palette.ink)
}

@Composable
internal fun connectionName(address: String): String {
    val host = android.net.Uri.parse(address).host
    return if (host == "nekko-agent-relay.fly.dev" || host == "relay.nekkoagent.com") stringResource(R.string.conn_route_cloud)
    else routeLabel(RelayRoute.of(address))
}
