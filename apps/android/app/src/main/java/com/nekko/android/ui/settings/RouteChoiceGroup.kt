package com.nekko.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.nekko.android.R
import com.nekko.android.ui.components.NCard
import com.nekko.android.ui.components.SectionHeader
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.RouteChoice
import com.nekko.protocol.RelayRoute

/**
 * "Connect through" (#3346): which kinds of route this phone dials to reach one computer, Tailscale
 * and/or Nekko Cloud Relay (both on is `auto`). The last one on can't be turned off, and a kind the
 * neither the pairing nor the account supplies is off, with one quiet line on how to add it.
 */
@Composable
fun RouteChoiceGroup(
    computerName: String,
    /** Every known address, including account routes, before the choice filters them. */
    routes: List<String>,
    choice: RouteChoice,
    liveRoute: String? = null,
    onChoice: (RouteChoice) -> Unit,
) {
    val p = Nekko.palette
    val hasTailscale = RouteChoice.carriesTailscale(routes)
    val hasCloud = RouteChoice.carriesCloud(routes)
    val selected = choice.filter(routes)
    val tailscaleOn = RouteChoice.carriesTailscale(selected)
    val cloudOn = RouteChoice.carriesCloud(selected)
    val hosted = hasCloud && routes.filter { RelayRoute.of(it) == RelayRoute.INTERNET }.all(RelayRoute::isNekkoRelay)
    val directTitle = when {
        !hasTailscale || routes.any { RelayRoute.of(it) == RelayRoute.TAILSCALE } -> R.string.conn_route_tailscale
        else -> R.string.settings_route_lan
    }
    SectionHeader(stringResource(R.string.conn_route_title))
    NCard(Modifier.padding(horizontal = 16.dp)) {
        liveRoute?.let {
            Text(stringResource(R.string.membership_now, connectionName(it)), color = p.inkSoft, style = MaterialTheme.typography.bodySmall)
        }
        RouteRow(stringResource(if (hasCloud && !hosted) R.string.settings_route_internet else R.string.conn_route_cloud), cloudOn, recommended = hosted, available = hasCloud, canToggle = hasCloud && (!cloudOn || tailscaleOn), tag = "computer.route.cloud") {
            onChoice(RouteChoice.of(tailscaleOn, it))
        }
        HorizontalDivider(color = p.line)
        RouteRow(stringResource(directTitle), tailscaleOn, available = hasTailscale, canToggle = hasTailscale && (!tailscaleOn || cloudOn), tag = "computer.route.tailscale") {
            onChoice(RouteChoice.of(it, cloudOn))
        }
    }
    Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (hasCloud && hasTailscale) Text(stringResource(R.string.membership_auto), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
        if (!hasCloud) Text(stringResource(R.string.conn_route_add_cloud, computerName), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.testTag("computer.route.add-cloud"))
        if (!hasTailscale) Text(stringResource(R.string.conn_route_add_tailscale, computerName), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.testTag("computer.route.add-tailscale"))
    }
}

@Composable
private fun RouteRow(label: String, on: Boolean, available: Boolean, canToggle: Boolean, tag: String, recommended: Boolean = false, onToggle: (Boolean) -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth()
            .toggleable(value = on, enabled = canToggle, role = Role.Checkbox, onValueChange = onToggle)
            .heightIn(min = 56.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val gold = if (p.paper.luminance() < .35f) Color(0xFFFFD278) else Color(0xFF805000)
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyMedium, color = when {
                recommended -> gold
                available -> p.ink
                else -> p.inkFaint
            })
            if (recommended) Text(stringResource(R.string.membership_recommended), style = MaterialTheme.typography.labelMedium, color = gold)
        }
        // The row is the control; the last one on keeps its normal look and simply stays on.
        Checkbox(checked = on, onCheckedChange = null, enabled = available)
    }
}
