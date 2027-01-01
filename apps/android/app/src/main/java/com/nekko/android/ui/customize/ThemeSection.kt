package com.nekko.android.ui.customize

import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.Settings
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.lock.LocalAppLock
import com.nekko.android.ui.settings.SettingsDeps
import com.nekko.android.ui.settings.SettingsRow
import com.nekko.android.ui.settings.ThemeDialog
import com.nekko.android.ui.settings.ThemeGlyph
import com.nekko.android.ui.settings.themeName
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.ThemeChoice
import com.nekko.android.ui.theme.ThemeIcons
import com.nekko.android.ui.theme.ThemePreset
import com.nekko.android.ui.theme.ThemeResolver
import com.nekko.android.ui.theme.ThemeStrip
import kotlinx.coroutines.launch

/** Customize > Theme: the strip, light or dark for a theme that has both, and the rest a tap away. */
@Composable
internal fun ThemeSection(deps: SettingsDeps) {
    val choice by deps.themePrefs.choice.collectAsStateWithLifecycle()
    val dark = ThemeResolver.resolve(choice, isSystemInDarkTheme()).dark
    val pair = ThemeStrip.pairOf(choice)
    val context = LocalContext.current
    val lock = LocalAppLock.current
    val scope = rememberCoroutineScope()
    var all by remember { mutableStateOf(false) }
    val at = ThemeStrip.tiles.indexOfFirst { choice in it } + 1
    val strip = rememberLazyListState(initialFirstVisibleItemIndex = (at - 1).coerceAtLeast(0))
    // Keeps a tile before the picked one in view, so there is always more to see each way.
    fun pick(index: Int, next: ThemeChoice) {
        deps.themePrefs.set(next)
        scope.launch { strip.animateScrollToItem((index - 1).coerceAtLeast(0)) }
    }

    Section(
        stringResource(R.string.appearance_theme),
        trailing = { if (pair != null) ModeSwitch(dark) { deps.themePrefs.set(ThemeChoice(pair.version(it).id)) } },
    ) {
        LazyRow(
            Modifier.padding(top = 4.dp).selectableGroup().testTag("customize.themes"),
            state = strip, contentPadding = PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            item {
                ThemeTile(stringResource(R.string.chats_this_phone), choice == ThemeChoice.SYSTEM, "customize.theme.system", { pick(0, ThemeChoice.SYSTEM) }) {
                    Icon(Icons.Outlined.PhoneAndroid, contentDescription = null, tint = if (choice == ThemeChoice.SYSTEM) Nekko.palette.accent else Nekko.palette.inkSoft, modifier = Modifier.size(32.dp))
                }
            }
            itemsIndexed(ThemeStrip.tiles, key = { _, t -> t.name }) { i, tile ->
                val preset: ThemePreset = tile.version(dark)
                ThemeTile(tile.name, choice in tile, "customize.theme.${tile.name}", { if (choice !in tile) pick(i + 1, ThemeChoice(preset.id)) }) {
                    ThemeIcons.of(preset)?.let { ThemeGlyph(it, preset, null, 36.dp) }
                }
            }
        }
        Column(Modifier.padding(horizontal = ROW_EDGE)) {
            SettingsRow(stringResource(R.string.customize_all_themes), detail = if (ThemeStrip.isElsewhere(choice)) themeName(choice) else null, onClick = { all = true })
            // The app draws at Android's own text size, so that is where to change it.
            SettingsRow(stringResource(R.string.customize_text_size), onClick = {
                lock?.expectReturn()
                try {
                    context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                } catch (_: ActivityNotFoundException) {
                    context.startActivity(Intent(Settings.ACTION_SETTINGS))
                }
            })
        }
    }
    if (all) ThemeDialog(choice, onDismiss = { all = false }) { deps.themePrefs.set(it); all = false }
}

@Composable
private fun ThemeTile(name: String, on: Boolean, tag: String, onPick: () -> Unit, icon: @Composable () -> Unit) {
    val p = Nekko.palette
    Column(
        Modifier.width(80.dp).clip(RoundedCornerShape(12.dp)).selectable(selected = on, role = Role.RadioButton, onClick = onPick).padding(vertical = 8.dp).testTag(tag),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(Modifier.size(52.dp).background(if (on) p.accentSoft else Color.Transparent, CircleShape), contentAlignment = Alignment.Center) { icon() }
        Text(
            name, color = if (on) p.accent else p.inkSoft, fontSize = 13.sp, lineHeight = 17.sp, textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodySmall, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
        )
    }
}

/** Sun and moon, with a thumb under the one on screen. */
@Composable
private fun ModeSwitch(dark: Boolean, onChange: (Boolean) -> Unit) {
    val p = Nekko.palette
    val label = stringResource(R.string.customize_dark_mode)
    val x by animateDpAsState(if (dark) 46.dp else 4.dp, label = "mode")
    Box(
        Modifier.height(48.dp).clip(CircleShape).toggleable(value = dark, role = Role.Switch, onValueChange = onChange).semantics { contentDescription = label }.testTag("customize.dark"),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(88.dp, 36.dp).background(p.surface2, CircleShape), contentAlignment = Alignment.CenterStart) {
            Box(Modifier.offset(x = x).size(38.dp, 28.dp).background(p.surface, CircleShape))
            Row(Modifier.padding(horizontal = 4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                listOf(R.drawable.theme_sun to !dark, R.drawable.theme_moon to dark).forEach { (icon, on) ->
                    Box(Modifier.size(38.dp, 28.dp), contentAlignment = Alignment.Center) {
                        Icon(painterResource(icon), contentDescription = null, tint = if (on) p.ink else p.inkSoft, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }
}
