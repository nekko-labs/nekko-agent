package com.nekko.android.voice

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.chat.liftedChip
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Interpret
import java.util.Locale

/** "Japanese", in the phone's language. */
fun languageName(code: String, locale: Locale = Locale.getDefault()): String =
    Locale.forLanguageTag(code).getDisplayLanguage(locale).replaceFirstChar { it.titlecase(locale) }.ifEmpty { code }

/** "English ⇄ Japanese" */
fun interpretLabel(pair: Interpret, locale: Locale = Locale.getDefault()) = "${languageName(pair.a, locale)} ⇄ ${languageName(pair.b, locale)}"

/**
 * The message box while Talk runs (nekko-designs/voice-conversation-design-v2.html, the voice bar): what it
 * is doing in the person's colour (`accent`) or Nekko's (`info`), one line of words, the Translate chip and
 * a red End. It only draws [state]; the turn itself is held by [VoiceConversation], so anything else can read it.
 */
@Composable
fun TalkBar(
    state: VoiceConversation.State,
    pair: Interpret?,
    /** The language Nekko's reply is being read in, while it speaks a translation. */
    speaking: String?,
    onTranslate: () -> Unit,
    onEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = Nekko.palette
    val nekko = state.phase == VoiceConversation.Phase.WAITING || state.phase == VoiceConversation.Phase.SPEAKING
    val tone = if (nekko) p.info else p.accent
    val status = when (state.phase) {
        VoiceConversation.Phase.WAITING -> stringResource(R.string.voice_waiting)
        VoiceConversation.Phase.SPEAKING -> if (pair != null && speaking != null) stringResource(R.string.voice_talk_speaking_language, languageName(speaking)) else stringResource(R.string.voice_speaking)
        else -> if (pair != null) stringResource(R.string.voice_talk_listening_either) else stringResource(R.string.voice_listening)
    }
    val line = state.line.ifEmpty {
        if (nekko) "" else pair?.let { stringResource(R.string.voice_talk_speak_either, languageName(it.a), languageName(it.b)) } ?: stringResource(R.string.voice_talk_prompt)
    }
    val shape = RoundedCornerShape(26.dp)
    val ring = Modifier.then(if (!nekko) Modifier.shadow(10.dp, shape, ambientColor = tone, spotColor = tone).border(BorderStroke(1.5.dp, tone), shape) else Modifier.border(BorderStroke(1.dp, p.line), shape))
    Column(
        modifier.fillMaxWidth().then(ring).background(p.surface, shape).padding(start = 16.dp, end = 12.dp, top = 14.dp, bottom = 6.dp).testTag("talk.bar"),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TalkWave(state, tone)
            Text(
                status, style = MaterialTheme.typography.titleSmall, color = tone,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("talk.status"),
            )
        }
        Text(
            line, style = MaterialTheme.typography.bodyLarge, color = if (state.line.isEmpty()) p.inkFaint else p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.heightIn(min = 23.dp).testTag("talk.line"),
        )
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TranslateChip(pair, onTranslate)
            Spacer(Modifier.weight(1f))
            Box(
                Modifier.height(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onEnd).padding(vertical = 6.dp).testTag("talk.end"),
                contentAlignment = Alignment.Center,
            ) {
                Box(Modifier.height(36.dp).clip(CircleShape).background(p.danger).padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
                    Text(stringResource(R.string.voice_talk_end), color = androidx.compose.ui.graphics.Color.White, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

/** Nine bars: they follow the person's level while they speak, and breathe while Nekko speaks. Still with animations off. */
@Composable
private fun TalkWave(state: VoiceConversation.State, tone: androidx.compose.ui.graphics.Color) {
    val calm = rememberReduceMotion()
    val shares = remember { listOf(.5f, .8f, .65f, 1f, .75f, .9f, .6f, .85f, .5f) }
    val breath = if (calm || state.phase != VoiceConversation.Phase.SPEAKING) null else rememberInfiniteTransition(label = "talk-wave")
    val swing = breath?.animateFloat(.3f, 1f, infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Reverse), label = "swing")?.value
    val level by animateFloatAsState(
        when (state.phase) {
            VoiceConversation.Phase.LISTENING -> state.level
            VoiceConversation.Phase.SPEAKING -> if (calm) .5f else 0f
            else -> 0f
        },
        tween(if (calm) 0 else 120), label = "level",
    )
    Row(Modifier.height(24.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
        shares.forEachIndexed { i, share ->
            val s = swing?.let { .25f + .75f * share * (if (i % 2 == 0) it else 1.3f - it).coerceIn(0f, 1f) } ?: (.2f + .8f * level * share)
            Box(Modifier.size(width = 3.dp, height = 24.dp).graphicsLayer { scaleY = s.coerceIn(.15f, 1f) }.background(tone, RoundedCornerShape(2.dp)))
        }
    }
}

/** "Translate", or the pair it is set to: tap to change a language or stop. */
@Composable
fun TranslateChip(pair: Interpret?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    val label = pair?.let { interpretLabel(it) } ?: stringResource(R.string.voice_talk_translate)
    Box(
        modifier.liftedChip(open = pair != null).clip(CircleShape).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 14.dp).testTag("talk.translate")
            .semantics { if (pair != null) stateDescription = label },
        contentAlignment = Alignment.Center,
    ) { Text(label, style = Nekko.chip, color = if (pair != null) p.accent else p.ink, maxLines = 1) }
}

/** Over the message box once Talk has ended while the chat still translates: typed messages are translated too. */
@Composable
fun InterpretChip(pair: Interpret, onStop: () -> Unit, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    val label = stringResource(R.string.voice_translate_chip_stop, interpretLabel(pair))
    Box(
        modifier.liftedChip(open = true).clip(CircleShape).clickable(role = Role.Button, onClick = onStop).padding(horizontal = 14.dp).testTag("talk.interpret"),
        contentAlignment = Alignment.Center,
    ) { Text(label, style = Nekko.chip, color = p.accent, maxLines = 1) }
}

/** Picks the two languages, or stops. [spoken] is the one the person speaks (the first row). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TranslateSheet(current: Interpret?, spoken: String, onStart: (Interpret) -> Unit, onStop: () -> Unit, onDismiss: () -> Unit) {
    val p = Nekko.palette
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = p.surface, modifier = Modifier.testTag("translate.sheet")) {
        TranslateContent(current, spoken, onStart, onStop)
    }
}

@Composable
fun TranslateContent(current: Interpret?, spoken: String, onStart: (Interpret) -> Unit, onStop: () -> Unit) {
    val p = Nekko.palette
    val first = current?.a ?: spoken.takeIf { it in Interpret.LANGUAGES } ?: "en"
    var a by remember(current, spoken) { mutableStateOf(first) }
    var b by remember(current, spoken) { mutableStateOf(current?.b ?: if (first == "en") "ja" else "en") }
    Column(Modifier.fillMaxWidth().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.voice_translate_title), style = MaterialTheme.typography.titleLarge, color = p.ink)
        Text(stringResource(R.string.voice_translate_help), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
        LanguageRow(stringResource(R.string.voice_translate_i_speak), a, "translate.a") { a = it; if (b == it) b = Interpret.LANGUAGES.first { l -> l != it } }
        LanguageRow(stringResource(R.string.voice_translate_they_speak), b, "translate.b") { b = it; if (a == it) a = Interpret.LANGUAGES.first { l -> l != it } }
        Box(
            Modifier.padding(top = 8.dp).fillMaxWidth().height(50.dp).clip(CircleShape).background(p.accent).clickable(role = Role.Button) { onStart(Interpret(a, b)) }.testTag("translate.start"),
            contentAlignment = Alignment.Center,
        ) { Text(stringResource(if (current == null) R.string.voice_translate_start else R.string.voice_translate_change), color = p.accentInk, fontWeight = FontWeight.SemiBold) }
        if (current != null) Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onStop).testTag("translate.stop"), contentAlignment = Alignment.Center) {
            Text(stringResource(R.string.voice_translate_stop), color = p.danger)
        }
    }
}

@Composable
private fun LanguageRow(label: String, code: String, tag: String, onPick: (String) -> Unit) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 52.dp).clip(RoundedCornerShape(12.dp)).background(p.surface2).clickable(role = Role.Button) { open = true }.padding(horizontal = 14.dp).testTag(tag),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(label, color = p.inkSoft, modifier = Modifier.weight(1f))
            Text(languageName(code), color = p.ink, fontWeight = FontWeight.Medium)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.surface, modifier = Modifier.heightIn(max = 360.dp)) {
            Interpret.LANGUAGES.forEach { l ->
                DropdownMenuItem(text = { Text(languageName(l), color = if (l == code) p.accent else p.ink) }, onClick = { open = false; onPick(l) }, modifier = Modifier.testTag("$tag.$l"))
            }
        }
    }
}
