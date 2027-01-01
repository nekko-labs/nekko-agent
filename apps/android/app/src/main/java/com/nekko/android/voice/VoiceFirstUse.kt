package com.nekko.android.voice

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nekko.android.R
import com.nekko.android.data.PhonePrefs
import com.nekko.android.ui.chat.NekkoHead
import com.nekko.android.ui.theme.Nekko
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.abs
import kotlin.math.sin

/**
 * Runs what starts the microphone (dictating, Talk) through the first-use sheet and the microphone
 * permission. The first time the sheet explains voice and asks for nothing; **Start talking** picks the
 * engine, fetches a missing on-device language, asks for the microphone and then runs [start], all in one
 * step. After that [start] runs at once, and only the permission can still be asked.
 */
class VoiceGate internal constructor(private val flow: IntroFlow) {
    /** A tap: dictate. On first use it waits out a double tap before the sheet opens, so the sheet is for Talk when it was one. */
    fun start(action: () -> Unit) = flow.tap(action)

    /** A double tap: Talk. On first use the sheet opens now, and Start talking runs [action]. */
    fun talk(action: () -> Unit) = flow.talk(action)
}

/**
 * What the mic does before the sheet has been seen. A tap waits [GRACE_MS] for a second tap, which would make
 * it Talk; either way the one pending action is what **Start talking** then runs, so a double tap on first use
 * ends in Talk, not dictation. [run] checks the microphone permission and runs the action.
 */
class IntroFlow(
    private val seen: () -> Boolean,
    private val schedule: (Boolean) -> Unit,
    private val show: () -> Unit,
    private val run: (() -> Unit) -> Unit,
) {
    var pending: (() -> Unit)? = null
        private set
    private var waiting = false

    fun tap(action: () -> Unit) {
        if (seen()) run(action) else { pending = action; waiting = true; schedule(true) }
    }

    fun talk(action: () -> Unit) {
        if (seen()) run(action) else { pending = action; waiting = false; schedule(false); show() }
    }

    /** The wait for a second tap ran out: the tap was a dictation, so the sheet opens for it. */
    fun waited() { if (waiting && pending != null && !seen()) { waiting = false; show() } }

    /** Start talking: run what was asked for. */
    fun started() { val go = pending; pending = null; if (go != null) run(go) }

    fun dismissed() { pending = null; waiting = false; schedule(false) }

    companion object { const val GRACE_MS = 350L }
}

@Composable
fun rememberVoiceGate(
    prefs: PhonePrefs?,
    computerName: String,
    computerReady: suspend () -> Boolean,
    /** Read live when a permission or download finishes: lock, leaving the screen or another chat cancels what was asked. */
    allowed: () -> Boolean,
    onDenied: () -> Unit,
): VoiceGate {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val stillAllowed by rememberUpdatedState(allowed)
    val denied by rememberUpdatedState(onDenied)
    val ready by rememberUpdatedState(computerReady)
    var permissionPending by remember { mutableStateOf<(() -> Unit)?>(null) }
    var showSheet by remember { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val go = permissionPending
        permissionPending = null
        // A grant has authority only now, after this check: lock or leaving the chat meanwhile cancels it.
        if (!granted) denied() else if (go != null && stillAllowed()) go()
    }
    fun hasMicrophone() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    fun proceed(action: () -> Unit) {
        if (hasMicrophone()) { if (stillAllowed()) action() } else { permissionPending = action; permission.launch(Manifest.permission.RECORD_AUDIO) }
    }
    var wait by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    val flow = remember(prefs) {
        lateinit var f: IntroFlow
        f = IntroFlow(
            seen = { prefs == null || prefs.get(Dictation.INTRO_SEEN) },
            schedule = { on ->
                wait?.cancel()
                wait = if (on) scope.launch { kotlinx.coroutines.delay(IntroFlow.GRACE_MS); f.waited() } else null
            },
            show = { showSheet = true },
            run = { proceed(it) },
        )
        f
    }
    val gate = remember(flow) { VoiceGate(flow) }
    if (showSheet && prefs != null) {
        val language = FirstUse.language(prefs.get(Dictation.LANGUAGE))
        val model = remember { PhoneSpeechModel(context) }
        var phone by remember { mutableStateOf<PhoneSpeech?>(null) }
        var computer by remember { mutableStateOf<Boolean?>(null) }
        var selected by remember { mutableStateOf<Engine?>(null) }
        var progress by remember { mutableStateOf<Int?>(null) }
        var failure by remember { mutableStateOf<String?>(null) }
        LaunchedEffect(Unit) {
            phone = model.state(language)
            computer = runCatching { ready() }.getOrDefault(false)
            selected = FirstUse.defaultEngine(phone!!, computer == true)
        }
        fun close() { prefs.set(Dictation.INTRO_SEEN, true); showSheet = false }
        VoiceFirstUseSheet(
            computerName = computerName, computerReady = computer == true, phone = phone, language = language,
            selected = selected, onSelect = { if (progress == null) selected = it }, progress = progress, error = failure,
            onStart = {
                val engine = selected ?: return@VoiceFirstUseSheet
                failure = null
                scope.launch {
                    try {
                        if (FirstUse.needsDownload(engine, phone ?: PhoneSpeech.READY)) {
                            progress = 0
                            model.download(language) { progress = it }
                        }
                        prefs.set(Dictation.ENGINE, FirstUse.choice(engine))
                        progress = null
                        close()
                        flow.started()
                    } catch (e: CancellationException) { throw e } catch (e: Exception) {
                        progress = null
                        failure = e.message
                    }
                }
            },
            onNotNow = { flow.dismissed(); close() },
        )
    }
    return gate
}

/**
 * The first-use bottom sheet (nekko-designs/voice-first-use-words-translate-design.html): an illustration,
 * what listens, and one button. [phone] and [selected] are null until the phone has been asked.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VoiceFirstUseSheet(
    computerName: String,
    computerReady: Boolean,
    phone: PhoneSpeech?,
    language: String,
    selected: Engine?,
    onSelect: (Engine) -> Unit,
    progress: Int?,
    error: String?,
    onStart: () -> Unit,
    onNotNow: () -> Unit,
) {
    val p = Nekko.palette
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onNotNow, sheetState = sheet, containerColor = p.surface, dragHandle = null, modifier = Modifier.testTag("voice.intro")) {
        VoiceFirstUseContent(computerName, computerReady, phone, language, selected, onSelect, progress, error, onStart, onNotNow)
    }
}

@Composable
fun VoiceFirstUseContent(
    computerName: String,
    computerReady: Boolean,
    phone: PhoneSpeech?,
    language: String,
    selected: Engine?,
    onSelect: (Engine) -> Unit,
    progress: Int?,
    error: String?,
    onStart: () -> Unit,
    onNotNow: () -> Unit,
) {
    val p = Nekko.palette
    val languageName = remember(language) { Locale.forLanguageTag(language.replace('_', '-')).getDisplayLanguage(Locale.getDefault()).ifEmpty { language } }
    Column(Modifier.navigationBarsPadding()) {
        Box {
            VoiceIntroArt()
            Box(Modifier.align(Alignment.TopCenter).padding(top = 8.dp).size(width = 36.dp, height = 5.dp).background(p.inkFaint.copy(alpha = .5f), CircleShape))
        }
        Column(Modifier.padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = 8.dp)) {
            Text(stringResource(R.string.voice_intro_title), style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold), color = p.ink, modifier = Modifier.semantics { heading() })
            Text(stringResource(R.string.voice_intro_body), style = MaterialTheme.typography.bodyLarge, color = p.inkSoft, modifier = Modifier.padding(top = 6.dp))
            Column(Modifier.padding(top = 12.dp).selectableGroup()) {
                val phoneDetail = when {
                    progress != null -> stringResource(R.string.voice_intro_downloading_language, languageName)
                    phone == PhoneSpeech.DOWNLOAD -> stringResource(R.string.voice_intro_download_first, languageName)
                    phone == PhoneSpeech.NONE -> stringResource(R.string.voice_intro_phone_none)
                    else -> stringResource(R.string.voice_intro_phone_built_in)
                }
                EngineOption(Icons.Outlined.PhoneAndroid, stringResource(R.string.voice_intro_phone), phoneDetail, selected == Engine.PHONE, phone != PhoneSpeech.NONE && phone != null, "voice.intro.phone") { onSelect(Engine.PHONE) }
                if (computerReady) EngineOption(Icons.Outlined.Computer, computerName, stringResource(R.string.voice_intro_computer_ready), selected == Engine.COMPUTER, true, "voice.intro.computer") { onSelect(Engine.COMPUTER) }
                if (progress != null) LinearProgressIndicator(progress = { progress / 100f }, color = p.accent, trackColor = p.surface2, modifier = Modifier.fillMaxWidth().padding(start = 36.dp, top = 2.dp).height(4.dp).clip(CircleShape))
            }
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(top = 8.dp).testTag("voice.intro.error")) }
            val enabled = selected != null && progress == null
            Box(
                Modifier.padding(top = 16.dp).fillMaxWidth().height(50.dp).clip(CircleShape).background(p.accent.copy(alpha = if (enabled) 1f else .4f))
                    .then(if (enabled) Modifier.clickable(role = Role.Button, onClick = onStart) else Modifier).testTag("voice.intro.start"),
                contentAlignment = Alignment.Center,
            ) { Text(stringResource(if (progress != null) R.string.voice_intro_downloading else R.string.voice_intro_start), color = p.accentInk, fontWeight = FontWeight.SemiBold, fontSize = 17.sp) }
            Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onNotNow).testTag("voice.intro.later"), contentAlignment = Alignment.Center) {
                Text(stringResource(R.string.voice_intro_not_now), color = p.accent, fontSize = 17.sp)
            }
        }
    }
}

@Composable
private fun EngineOption(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, detail: String, on: Boolean, enabled: Boolean, tag: String, onClick: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).selectable(selected = on, enabled = enabled, role = Role.RadioButton, onClick = onClick).testTag(tag),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(icon, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(24.dp))
        Column(Modifier.weight(1f)) {
            Text(title, color = if (on) p.accent else if (enabled) p.ink else p.inkFaint, fontWeight = FontWeight.Medium, fontSize = 17.sp)
            Text(detail, color = p.inkFaint, fontSize = 13.sp, lineHeight = 18.sp)
        }
        if (on) Icon(Icons.Outlined.Check, contentDescription = stringResource(R.string.settings_selected), tint = p.accent, modifier = Modifier.size(22.dp))
    }
}

/** A voice comes in from the left, Nekko hears it, and words come out on the right. */
@Composable
private fun VoiceIntroArt() {
    val p = Nekko.palette
    val label = stringResource(R.string.voice_intro_art)
    val sky = p.accent.copy(alpha = .10f).compositeOver(p.paper)
    val sky2 = p.accent.copy(alpha = .30f).compositeOver(p.paper)
    val hill = p.accent.copy(alpha = .18f).compositeOver(p.paper)
    val hillPath = remember { PathParser().parsePathString("M0 196C70 168 130 186 196 180S330 160 390 184V236H0Z").toPath() }
    BoxWithConstraints(Modifier.fillMaxWidth().aspectRatio(390f / 236f).semantics { contentDescription = label }) {
        val k = maxWidth.value / 390f
        Canvas(Modifier.matchParentSize()) {
            val s = size.width / 390f
            drawRect(Brush.verticalGradient(listOf(sky, sky2)))
            withTransform({ scale(s, s, Offset.Zero) }) {
                drawPath(hillPath, hill)
                for ((r, a) in listOf(70f to .35f, 92f to .2f, 116f to .1f)) drawCircle(p.accent.copy(alpha = a), r, Offset(197f, 118f), style = Stroke(1.5f))
                for (i in 0 until 19) {
                    val h = 10f + abs(sin(i * .75f)) * 56f * (1f - i / 30f)
                    drawRoundRect(p.accent.copy(alpha = .35f + i / 30f), Offset(18f + i * 7f, 118f - h / 2), Size(3.5f, h), CornerRadius(1.75f))
                }
                // Headphones: the band and two cups, and the cable.
                val band = PathParser().parsePathString("M160 94A40 40 0 0 1 234 94").toPath()
                drawPath(band, p.accent, style = Stroke(6f, cap = StrokeCap.Round))
                drawRoundRect(p.accent, Offset(151f, 92f), Size(14f, 30f), CornerRadius(7f))
                drawRoundRect(p.accent, Offset(229f, 92f), Size(14f, 30f), CornerRadius(7f))
            }
        }
        Box(Modifier.offset((149 * k).dp, (62 * k).dp)) { NekkoHead(0f, Modifier.size((96 * k).dp, (81 * k).dp)) }
        for ((text, x, y, w, accent) in listOf(
            Chip("trailmix", 262, 58, 96, false), Chip("send it", 278, 102, 92, true), Chip("A ⇄ あ", 260, 146, 84, false),
        )) {
            Box(
                Modifier.offset((x * k).dp, (y * k).dp).size((w * k).dp, (32 * k).dp).clip(CircleShape).background(if (accent) p.accent else p.surface),
                contentAlignment = Alignment.Center,
            ) { Text(text, color = if (accent) p.accentInk else p.ink, fontWeight = FontWeight.SemiBold, fontSize = (14 * k).sp, maxLines = 1) }
        }
    }
}

private data class Chip(val text: String, val x: Int, val y: Int, val w: Int, val accent: Boolean)
