package com.nekko.android.ui.customize

import androidx.annotation.StringRes
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PageSize
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.phone.PhoneChats
import com.nekko.android.ui.components.Notice
import com.nekko.android.ui.components.Tone
import com.nekko.android.ui.settings.SettingsDeps
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.PcSettings
import com.nekko.protocol.PhoneTone
import com.nekko.protocol.RelayState
import com.nekko.protocol.ToneScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val PAGE = 220.dp

private class ToneWords(@param:StringRes val name: Int, @param:StringRes val reply: Int)

private val WORDS = mapOf(
    PhoneTone.STANDARD to ToneWords(R.string.tone_default, R.string.tone_reply_default),
    PhoneTone.FRIENDLY to ToneWords(R.string.tone_friendly, R.string.tone_reply_friendly),
    PhoneTone.PROFESSIONAL to ToneWords(R.string.tone_professional, R.string.tone_reply_professional),
    PhoneTone.CONCISE to ToneWords(R.string.tone_concise, R.string.tone_reply_concise),
    PhoneTone.EXPLANATORY to ToneWords(R.string.tone_explanatory, R.string.tone_reply_explanatory),
)

/**
 * Customize > Tone: Nekko in each tone, one to a page, and a reply that changes with it. A tone is
 * saved when the page settles, on the connected computer and for the chats that run on this phone
 * ([ToneScope]); the computer's is the one shown while it can be read.
 */
@Composable
internal fun ToneSection(deps: SettingsDeps, phone: PhoneChats?) {
    val p = Nekko.palette
    val c by deps.repo.state.collectAsStateWithLifecycle()
    val own = phone?.state?.collectAsStateWithLifecycle()?.value
    val name = c.active?.name ?: stringResource(R.string.chats_your_computer)
    val reach = ToneScope.of(computer = c.active != null, online = c.conn == RelayState.ONLINE, settings = c.pcSettings, phoneChats = own?.available == true)
    val saved = (if (reach.computer) c.pcSettings.agentTone else own?.tone) ?: PhoneTone.STANDARD
    val pager = rememberPagerState(initialPage = saved.ordinal) { PhoneTone.entries.size }
    val scope = rememberCoroutineScope()
    var failed by remember { mutableStateOf<String?>(null) }
    // What this page last sent, so its own save coming back never moves a page the person has left.
    var sent by remember { mutableStateOf<PhoneTone?>(null) }
    val reachNow by rememberUpdatedState(reach)
    val savedNow by rememberUpdatedState(saved)

    // A tone picked elsewhere, or read for the first time.
    LaunchedEffect(saved) {
        if (saved == sent) return@LaunchedEffect
        sent = null
        if (pager.currentPage != saved.ordinal) pager.animateScrollToPage(saved.ordinal)
    }
    LaunchedEffect(pager) {
        snapshotFlow { pager.settledPage }.drop(1).conflate().collect { page ->
            val tone = PhoneTone.entries[page]
            if (tone == savedNow) return@collect
            val before = savedNow
            val to = reachNow
            failed = null
            sent = tone
            val error = withContext(NonCancellable) {
                runCatching {
                    if (to.computer) deps.repo.updatePcSettings(PcSettings.patch(tone = tone))
                    if (to.phone) phone?.setTone(tone)
                }.exceptionOrNull()
            }
            if (error != null || !to.canPick) {
                sent = null
                if (to.canPick) failed = error?.message.orEmpty()
                if (pager.settledPage == page && !pager.isScrollInProgress) pager.animateScrollToPage(before.ordinal)
            }
        }
    }

    Section(stringResource(R.string.customize_tone), stringResource(R.string.customize_tone_help)) {
        val label = stringResource(R.string.customize_agent_tone)
        BoxWithConstraints(Modifier.fillMaxWidth().padding(top = 4.dp)) {
            HorizontalPager(
                pager,
                Modifier.fillMaxWidth().selectableGroup().semantics { contentDescription = label }.testTag("customize.tones"),
                contentPadding = PaddingValues(horizontal = ((maxWidth - PAGE) / 2).coerceAtLeast(0.dp)),
                pageSize = PageSize.Fixed(PAGE),
                beyondViewportPageCount = 1,
                userScrollEnabled = reach.canPick,
            ) { page ->
                val tone = PhoneTone.entries[page]
                TonePage(tone, on = pager.currentPage == page, enabled = reach.canPick) { scope.launch { pager.animateScrollToPage(page) } }
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
            repeat(PhoneTone.entries.size) { i ->
                val dot by animateColorAsState(if (i == pager.currentPage) p.accent else p.inkFaint.copy(alpha = 0.4f), label = "dot")
                Box(Modifier.size(6.dp).background(dot, CircleShape))
            }
        }
        // Under the drawing that just slid back, not below the reply where it can be off screen.
        failed?.let { Notice(stringResource(R.string.tone_failed, name, it).trim(), Tone.DANGER, Modifier.padding(start = EDGE, end = EDGE, bottom = 16.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("customize.tone.failed")) }
        Column(Modifier.padding(horizontal = EDGE)) {
            Ask(stringResource(R.string.tone_question), MaterialTheme.typography.bodyLarge)
            // All five share one place, so the page keeps its height as they change.
            Box(Modifier.padding(top = 12.dp)) {
                PhoneTone.entries.forEachIndexed { i, tone ->
                    val on = i == pager.currentPage
                    val alpha by animateFloatAsState(if (on) 1f else 0f, tween(150, delayMillis = if (on) 100 else 0), label = "reply")
                    Text(
                        stringResource(WORDS.getValue(tone).reply), style = MaterialTheme.typography.bodyLarge, color = p.ink,
                        modifier = Modifier.graphicsLayer { this.alpha = alpha; translationY = (1 - alpha) * 4.dp.toPx() }
                            .then(if (on) Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("customize.tone.reply") else Modifier.clearAndSetSemantics {}),
                    )
                }
            }
            Quiet(scopeLine(reach, name), Modifier.padding(top = 12.dp).testTag("customize.tone.scope"))
        }
    }
}

@Composable
private fun TonePage(tone: PhoneTone, on: Boolean, enabled: Boolean, onPick: () -> Unit) {
    val p = Nekko.palette
    val front by animateFloatAsState(if (on) 1f else 0f, tween(260), label = "front")
    val color by animateColorAsState(if (on) p.accent else p.inkFaint, label = "name")
    Column(
        Modifier.size(width = PAGE, height = 176.dp)
            .selectable(selected = on, enabled = enabled, interactionSource = null, indication = null, role = Role.RadioButton) { if (!on) onPick() }
            .padding(start = 14.dp, end = 14.dp, top = 12.dp).testTag("customize.tone.${tone.wire}"),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        ToneArt(tone, on, Modifier.fillMaxWidth().graphicsLayer { alpha = 0.4f + 0.6f * front; val s = 0.8f + 0.2f * front; scaleX = s; scaleY = s })
        Text(stringResource(WORDS.getValue(tone).name), style = MaterialTheme.typography.titleMedium, color = color, textAlign = TextAlign.Center, maxLines = 1)
    }
}

@Composable
private fun scopeLine(scope: ToneScope, computer: String): String = when (scope) {
    ToneScope.COMPUTER_AND_PHONE -> stringResource(R.string.tone_scope_both, computer)
    ToneScope.COMPUTER -> stringResource(R.string.tone_scope_computer, computer)
    ToneScope.OLD_COMPUTER_PHONE -> stringResource(R.string.tone_scope_old_phone, computer)
    ToneScope.OLD_COMPUTER -> stringResource(R.string.tone_scope_old, computer)
    ToneScope.AWAY_PHONE -> stringResource(R.string.tone_scope_away_phone, computer)
    ToneScope.AWAY -> stringResource(R.string.tone_scope_away, computer)
    ToneScope.PHONE -> stringResource(R.string.tone_scope_phone)
    ToneScope.NONE -> stringResource(R.string.tone_scope_none)
}
