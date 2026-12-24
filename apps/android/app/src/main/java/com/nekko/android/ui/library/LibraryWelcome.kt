package com.nekko.android.ui.library

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.tween
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.LibraryEntry

/** The first visit, full screen over Library: the welcome, then the tour. [onClose] says whether it was skipped. */
@Composable
internal fun LibraryFirstVisit(entries: List<LibraryEntry>, picture: suspend (LibraryEntry) -> ByteArray?, still: Boolean, writingTogether: Boolean, onClose: (skipped: Boolean) -> Unit) {
    var touring by rememberSaveable { mutableStateOf(false) }
    // A tap in the gaps must not reach the list underneath.
    Box(Modifier.fillMaxSize().background(Nekko.palette.paper).pointerInput(Unit) {}) {
        AnimatedContent(touring, transitionSpec = { fadeIn(tween(if (still) 0 else 400)) togetherWith fadeOut(tween(if (still) 0 else 400)) }, label = "first-visit") { on ->
            if (on) LibraryTourPage(entries, picture, still, writingTogether, onClose)
            else LibraryWelcome(still, onStart = { touring = true }, onSkip = { onClose(true) })
        }
    }
}

/** Nekko and Kitt, "Welcome to your Library", Show me around and Skip. */
@Composable
private fun LibraryWelcome(still: Boolean, onStart: () -> Unit, onSkip: () -> Unit) {
    val p = Nekko.palette
    val title = stringResource(R.string.library_welcome_title)
    BackHandler(onBack = onSkip)
    Column(
        Modifier.fillMaxSize().background(p.paper).systemBarsPadding().padding(horizontal = 24.dp).semantics { paneTitle = title }.testTag("library.welcome"),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            WelcomePicture(still, Modifier.widthIn(max = 390.dp).aspectRatio(WelcomeArt.WIDTH / WelcomeArt.HEIGHT))
        }
        // Large text takes its room from the picture.
        Column(Modifier.widthIn(max = 480.dp).padding(bottom = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(title, style = MaterialTheme.typography.headlineMedium, color = p.ink, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
            Text(stringResource(R.string.library_welcome_body), style = MaterialTheme.typography.bodyLarge, color = p.inkSoft, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 8.dp))
        }
        Button(
            onClick = onStart, colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
            modifier = Modifier.widthIn(max = 480.dp).fillMaxWidth().heightIn(min = 52.dp).testTag("library.welcome.start"),
        ) { Text(stringResource(R.string.library_welcome_start), style = MaterialTheme.typography.titleMedium) }
        TextButton(onClick = onSkip, modifier = Modifier.padding(top = 4.dp, bottom = 16.dp).widthIn(max = 480.dp).fillMaxWidth().heightIn(min = 48.dp).testTag("library.welcome.skip")) {
            Text(stringResource(R.string.library_tour_skip), style = MaterialTheme.typography.bodyLarge, color = p.accent)
        }
    }
}

/** Plays the welcome once, then rests on its last frame. Reduced motion starts it finished. */
@Composable
private fun WelcomePicture(still: Boolean, modifier: Modifier) {
    val p = Nekko.palette
    val art = remember(p) { WelcomeArt(WelcomeColors(p, dark = p.paper.luminance() < 0.5f)) }
    val text = rememberTextMeasurer()
    // Kept across a rotation: it plays once.
    var played by rememberSaveable { mutableStateOf(false) }
    var t by remember { mutableFloatStateOf(if (still || played) WelcomeArt.TOTAL else 0f) }
    LaunchedEffect(Unit) {
        if (t >= WelcomeArt.TOTAL) return@LaunchedEffect
        val began = withFrameMillis { it }
        while (t < WelcomeArt.TOTAL) t = withFrameMillis { (it - began).toFloat().coerceAtMost(WelcomeArt.TOTAL) }
        played = true
    }
    Canvas(modifier) { art.draw(this, text, t) }
}
