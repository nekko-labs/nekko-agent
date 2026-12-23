package com.nekko.android.voice

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.withInfiniteAnimationFrameNanos
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.MutableFloatState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.chat.NekkoHead
import com.nekko.android.ui.chat.liftedChip
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Interpret
import java.util.Locale
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/** "Japanese", in the phone's language. */
fun languageName(code: String, locale: Locale = Locale.getDefault()): String =
    Locale.forLanguageTag(code).getDisplayLanguage(locale).replaceFirstChar { it.titlecase(locale) }.ifEmpty { code }

/** "English ⇄ Japanese" */
fun interpretLabel(pair: Interpret, locale: Locale = Locale.getDefault()) = "${languageName(pair.a, locale)} ⇄ ${languageName(pair.b, locale)}"

/**
 * The message box while Talk runs (nekko-designs/voice-conversation-design-v3.html): Nekko's face, whose turn it is in
 * the person's colour (`accent`) or Nekko's (`info`), a wave that moves with the voice, translation, Pause and End.
 * It glows in the tone of the turn while the microphone is on; what is being said shows above it as the next message.
 * It only draws [state]; the turn itself is held by [VoiceConversation], so anything else can read it.
 */
@Composable
fun TalkBar(
    state: VoiceConversation.State,
    pair: Interpret?,
    /** The language Nekko's reply is being read in, while it speaks a translation. */
    speaking: String?,
    onTranslate: () -> Unit,
    onPause: () -> Unit,
    onEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = Nekko.palette
    val phase = state.phase
    val reads = phase == VoiceConversation.Phase.SPEAKING && !state.paused
    val tone by animateColorAsState(when { state.paused || state.asking -> p.ink; state.nekko -> p.info; else -> p.accent }, tween(if (rememberReduceMotion()) 0 else 300), label = "tone")
    val status = when {
        state.paused -> stringResource(R.string.voice_talk_paused)
        state.asking -> stringResource(R.string.voice_talk_waiting_for_you)
        phase == VoiceConversation.Phase.WAITING -> stringResource(R.string.voice_talk_thinking)
        phase == VoiceConversation.Phase.SPEAKING -> if (pair != null && speaking != null) stringResource(R.string.voice_talk_speaking_language, languageName(speaking)) else stringResource(R.string.voice_talk_speaking)
        else -> stringResource(R.string.voice_talk_your_turn)
    }
    val line = when {
        state.paused -> stringResource(R.string.voice_talk_mic_off)
        state.asking -> stringResource(R.string.voice_talk_tap_answer)
        phase == VoiceConversation.Phase.WAITING -> stringResource(R.string.voice_talk_add)
        pair != null -> stringResource(R.string.voice_talk_speak_either, languageName(pair.a), languageName(pair.b))
        else -> stringResource(R.string.voice_talk_just_talk)
    }
    val shape = RoundedCornerShape(26.dp)
    Column(modifier.fillMaxWidth().testTag("talk.bar"), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (state.next.isNotEmpty() && !state.paused) {
            val saying = stringResource(R.string.voice_talk_saying, state.next)
            Text(
                state.next, style = MaterialTheme.typography.bodyLarge, color = p.ink, maxLines = 6, overflow = TextOverflow.StartEllipsis,
                modifier = Modifier.padding(start = 48.dp).clip(RoundedCornerShape(18.dp)).background(p.paper).background(p.accent.copy(alpha = .14f))
                    .padding(horizontal = 14.dp, vertical = 9.dp).semantics { contentDescription = saying }.testTag("talk.live"),
            )
        }
        Column(
            Modifier.fillMaxWidth().then(if (state.hearing) Modifier.halo(tone).border(BorderStroke(3.dp, tone), shape) else Modifier.border(BorderStroke(1.dp, p.line), shape))
                .background(p.surface, shape).padding(start = 16.dp, end = 12.dp, top = 14.dp, bottom = 6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TalkFace(state)
                Column(Modifier.weight(1f)) {
                    Text(
                        status, style = MaterialTheme.typography.titleMedium, color = tone,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("talk.status"),
                    )
                    // The microphone is still on in Nekko's turn: say so, and what it is for.
                    if (state.nekko && state.hearing) Text(
                        stringResource(if (reads) R.string.voice_talk_interrupt else R.string.voice_talk_mic_on),
                        style = MaterialTheme.typography.labelMedium, color = p.inkSoft, modifier = Modifier.testTag("talk.hint"),
                    )
                }
            }
            if (reads) {
                val (said, next) = SpokenCaption.at(state.said, state.reply)
                Text(
                    buildAnnotatedString { withStyle(SpanStyle(p.ink)) { append(said) }; withStyle(SpanStyle(p.inkFaint)) { append(next) } },
                    style = MaterialTheme.typography.bodyLarge, minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = state.reply }.testTag("talk.line"),
                )
            } else Text(line, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, maxLines = 2, modifier = Modifier.testTag("talk.line"))
            TalkWave(state, if (state.hearing || reads) tone else p.inkFaint)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TranslateChip(pair, onTranslate)
                Spacer(Modifier.weight(1f))
                if (state.paused) Pill(stringResource(R.string.voice_talk_keep_talking), p.accent, p.accentInk, "talk.pause", onPause)
                else {
                    val label = stringResource(R.string.voice_talk_pause)
                    Row(
                        Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onPause).semantics { contentDescription = label }.testTag("talk.pause"),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
                    ) { repeat(2) { Box(Modifier.size(width = 3.dp, height = 15.dp).background(p.inkSoft, RoundedCornerShape(1.dp))) } }
                }
                Pill(stringResource(R.string.voice_talk_end), p.danger, androidx.compose.ui.graphics.Color.White, "talk.end", onEnd)
            }
        }
    }
}

@Composable
private fun Pill(label: String, fill: androidx.compose.ui.graphics.Color, ink: androidx.compose.ui.graphics.Color, tag: String, onClick: () -> Unit) = Box(
    Modifier.height(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick).padding(vertical = 6.dp).testTag(tag),
    contentAlignment = Alignment.Center,
) {
    Box(Modifier.height(36.dp).clip(CircleShape).background(fill).padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
        Text(label, color = ink, fontWeight = FontWeight.SemiBold)
    }
}

/** Light around the box: wider and fainter strokes, without a blur. The box covers their inner half. */
private fun Modifier.halo(tone: androidx.compose.ui.graphics.Color) = drawBehind {
    for (width in listOf(6f, 12f, 20f)) drawRoundRect(tone.copy(alpha = .1f), cornerRadius = CornerRadius(26.dp.toPx()), style = Stroke(width.dp.toPx()))
}

/** Seconds since the motion began, a frame at a time while it [runs]. */
@Composable
private fun rememberSeconds(runs: Boolean): MutableFloatState {
    val seconds = remember { mutableFloatStateOf(0f) }
    LaunchedEffect(runs) {
        if (!runs) return@LaunchedEffect
        val from = withInfiniteAnimationFrameNanos { it }
        while (true) withInfiniteAnimationFrameNanos { seconds.floatValue = (it - from) / 1e9f }
    }
    return seconds
}

/** Nekko, following along: looking at you, looking about while it thinks, its mouth moving as it speaks, asleep when paused. */
@Composable
private fun TalkFace(state: VoiceConversation.State) {
    val calm = rememberReduceMotion()
    val thinks = state.phase == VoiceConversation.Phase.WAITING && !state.paused && !state.asking
    val speaks = state.phase == VoiceConversation.Phase.SPEAKING && !state.paused
    val seconds = rememberSeconds(!calm && (thinks || speaks))
    val beat by remember { derivedStateOf { (seconds.floatValue / .18f).toInt() } }
    NekkoHead(
        if (!thinks) 0f else if (calm) 1f else if (beat % 14 < 7) -1.5f else 1.5f,
        Modifier.size(width = 40.dp, height = 34.dp), asleep = state.paused, speaking = speaks && (calm || beat % 2 == 0),
    )
}

/** The voice across the bar: it follows the person's level, and sways while Nekko speaks. Dots when nobody does. Still with animations off. */
@Composable
private fun TalkWave(state: VoiceConversation.State, tone: androidx.compose.ui.graphics.Color) {
    val calm = rememberReduceMotion()
    val speaks = state.phase == VoiceConversation.Phase.SPEAKING && !state.paused
    val level by animateFloatAsState(
        when { speaks -> .7f; state.phase == VoiceConversation.Phase.LISTENING && state.hearing -> state.level; else -> 0f },
        tween(if (calm) 0 else 120), label = "level",
    )
    val clock = rememberSeconds(!calm && (speaks || (state.phase == VoiceConversation.Phase.LISTENING && state.hearing)))
    Canvas(Modifier.fillMaxWidth().height(30.dp)) {
        val seconds = clock.floatValue
        val bar = 4.dp.toPx()
        val count = (size.width / 9.dp.toPx()).toInt().coerceAtLeast(1)
        val step = size.width / count
        for (i in 0 until count) {
            val arch = sin(Math.PI.toFloat() * (i + .5f) / count)
            val sway = if (calm) .7f else .35f + .65f * abs(sin(i * 1.7f + seconds * 5) * cos(i * .6f - seconds * 3))
            val h = bar + (size.height - bar) * arch * sway * level
            drawRoundRect(tone, Offset((i + .5f) * step - bar / 2, (size.height - h) / 2), Size(bar, h), CornerRadius(bar / 2))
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
