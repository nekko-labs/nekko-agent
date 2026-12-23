package com.nekko.android.ui.chat

import android.content.Context
import android.os.SystemClock
import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.core.content.edit
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import kotlinx.coroutines.delay

/** What the composer's one round button is right now (iPhone's `sendButton`, design v3). */
internal enum class RoundKind { MIC, SEND, STOP, DICTATING, BUSY }

internal fun roundKind(dictating: Boolean, transcribing: Boolean, stop: Boolean, hasContent: Boolean, mic: Boolean): RoundKind = when {
    dictating -> RoundKind.DICTATING
    transcribing -> RoundKind.BUSY
    stop -> RoundKind.STOP
    !hasContent && mic -> RoundKind.MIC
    else -> RoundKind.SEND
}

/** A second tap this soon after the first is a double tap: Talk instead of dictation. */
internal const val DOUBLE_TAP_MS = 300L

/** The voice tip shows after each single tap until the first double tap on this phone. */
internal object TalkLearned {
    private const val FILE = "nekko.composer"
    private const val KEY = "talkLearned"
    fun get(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getBoolean(KEY, false)
    fun set(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit { putBoolean(KEY, true) }
}

/**
 * The composer's one round button, as the iPhone has it: the mic while the box is empty, Send (or Queue)
 * once there is something to send, Stop while the agent works with nothing to queue, Stop while dictating.
 * The mic: one tap dictates at once; a second tap within [DOUBLE_TAP_MS] drops that dictation and opens
 * [onTalk]. Every state shares one click target so the second tap lands whatever the first one turned it into.
 */
@Composable
internal fun RoundButton(
    kind: RoundKind,
    sendEnabled: Boolean,
    sendLabel: String,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onDictate: () -> Unit,
    onStopDictating: () -> Unit,
    onCancelDictating: () -> Unit,
    onTalk: (() -> Unit)?,
) {
    val p = Nekko.palette
    val context = LocalContext.current
    var lastMicTap by remember { mutableLongStateOf(0L) }
    var tip by remember { mutableStateOf(false) }
    val touchExploring = remember(context) {
        (context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager)?.isTouchExplorationEnabled == true
    }
    val talk = onTalk?.let { go ->
        {
            tip = false
            lastMicTap = 0L
            TalkLearned.set(context)
            go()
        }
    }
    val enabled = when (kind) {
        RoundKind.SEND -> sendEnabled
        RoundKind.BUSY -> false
        else -> true
    }
    val label = when (kind) {
        RoundKind.MIC -> stringResource(R.string.chat_dictate)
        RoundKind.SEND -> sendLabel
        RoundKind.STOP -> stringResource(R.string.chat_stop)
        RoundKind.DICTATING -> stringResource(R.string.chat_stop_dictating)
        RoundKind.BUSY -> stringResource(R.string.chat_transcribing)
    }
    val talkLabel = stringResource(R.string.chat_talk)
    val press = remember { MutableInteractionSource() }
    val pressed by press.collectIsPressedAsState()
    val scale by animateFloatAsState(if (pressed) .9f else 1f, tween(120), label = "roundPress")
    Box {
        Box(
            Modifier
                .size(48.dp)
                .clip(CircleShape)
                .clickable(press, indication = null, enabled = enabled, role = Role.Button) {
                    val now = SystemClock.uptimeMillis()
                    val second = now - lastMicTap < DOUBLE_TAP_MS
                    when {
                        // The first tap may not have started dictating yet (the first-use sheet or the permission is pending): still a double tap.
                        talk != null && second && (kind == RoundKind.DICTATING || kind == RoundKind.MIC) -> { onCancelDictating(); talk() }
                        kind == RoundKind.MIC -> {
                            lastMicTap = now
                            onDictate()
                            if (talk != null && !touchExploring && !TalkLearned.get(context)) tip = true
                        }
                        kind == RoundKind.DICTATING -> { tip = false; onStopDictating() }
                        kind == RoundKind.STOP -> onStop()
                        kind == RoundKind.SEND -> onSend()
                        else -> Unit
                    }
                }
                .semantics {
                    contentDescription = label
                    // A screen reader's double tap is one activation: Talk is its own named action.
                    if (kind == RoundKind.MIC && talk != null) {
                        customActions = listOf(CustomAccessibilityAction(talkLabel) { talk(); true })
                    }
                }
                .testTag(
                    when (kind) {
                        RoundKind.MIC -> "composer.mic"
                        RoundKind.DICTATING -> "composer.stopDictation"
                        RoundKind.STOP -> "composer.stop"
                        RoundKind.BUSY -> "composer.transcribing"
                        RoundKind.SEND -> "composer.send"
                    },
                )
                .graphicsLayer { scaleX = scale; scaleY = scale },
            contentAlignment = Alignment.Center,
        ) {
            // The fill fades and the old glyph shrinks to .6 as the new one grows in (design v3, box motion).
            AnimatedContent(
                targetState = kind,
                transitionSpec = {
                    (fadeIn(tween(200)) + scaleIn(tween(200), initialScale = .6f)) togetherWith
                        (fadeOut(tween(160)) + scaleOut(tween(160), targetScale = .6f))
                },
                label = "roundKind",
            ) { k ->
                when (k) {
                    RoundKind.MIC -> Icon(painterResource(R.drawable.composer_voice_mic), contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
                    RoundKind.BUSY -> CircularProgressIndicator(strokeWidth = 2.dp, color = p.accent, modifier = Modifier.size(20.dp))
                    else -> Box(
                        Modifier.size(36.dp).background(
                            when {
                                k == RoundKind.STOP || k == RoundKind.DICTATING -> p.danger
                                sendEnabled -> p.accent
                                else -> p.surface2
                            },
                            CircleShape,
                        ),
                        contentAlignment = Alignment.Center,
                    ) {
                        val tint = if (k != RoundKind.SEND || sendEnabled) p.accentInk else p.inkFaint
                        Icon(if (k == RoundKind.SEND) Icons.Filled.ArrowUpward else Icons.Filled.Stop, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
                    }
                }
            }
        }
        if (tip) VoiceTip(onGone = { tip = false })
    }
}

/** "Dictating. Double-tap the mic to talk instead.": in over 200 ms, gone at once on any tap, faded after 4 s. */
@Composable
private fun VoiceTip(onGone: () -> Unit) {
    val p = Nekko.palette
    val alpha = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        alpha.animateTo(1f, tween(200))
        delay(4_000)
        alpha.animateTo(0f, tween(200))
        onGone()
    }
    Popup(
        alignment = Alignment.TopEnd,
        offset = IntOffset(0, with(androidx.compose.ui.platform.LocalDensity.current) { -52.dp.roundToPx() }),
        onDismissRequest = onGone,
        // Not focusable: the tap that dismisses it still reaches what it lands on.
        properties = PopupProperties(focusable = false, dismissOnClickOutside = true),
    ) {
        Text(
            stringResource(R.string.chat_voice_tip),
            style = MaterialTheme.typography.bodySmall,
            color = p.ink,
            modifier = Modifier
                .graphicsLayer { this.alpha = alpha.value }
                .widthIn(max = 240.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(p.surface2)
                .clickable(onClick = onGone)
                .padding(horizontal = 12.dp, vertical = 8.dp)
                .testTag("composer.voiceTip"),
        )
    }
}
