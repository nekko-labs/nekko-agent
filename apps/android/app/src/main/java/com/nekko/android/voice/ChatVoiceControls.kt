package com.nekko.android.voice

import android.Manifest
import android.content.pm.PackageManager
import android.os.SystemClock
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.nekko.android.R
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.Remote
import com.nekko.android.lock.LocalAppLock
import com.nekko.android.ui.security.PendingStepUp
import com.nekko.android.ui.security.StepUpSheet
import com.nekko.protocol.*
import androidx.compose.foundation.layout.fillMaxWidth
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import java.util.Locale
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement

/** Real composer integration. Every callback is bound to this computer/chat, including after proof prompts. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ChatVoiceControls(
    vm: ChatViewModel,
    enabled: Boolean,
    focused: Boolean,
    composer: VoiceComposer,
    conversationOpen: Boolean,
    onConversationClosed: () -> Unit,
    onOpenChat: (String, String?) -> Unit,
    onNewChat: (() -> Unit)?,
    onSettings: (() -> Unit)?,
    /** The composer's microphone: its words run through [runner] (typed, or "Nekko, …" commands). */
    dictation: DictationCommands? = null,
) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val view = LocalView.current
    val owner = LocalLifecycleOwner.current
    val appLock = LocalAppLock.current
    val scope = rememberCoroutineScope()
    val computerId = remember(vm) { vm.repo.state.value.activeId }
    val token = remember(vm, owner) { Any() }
    val currentComposer by rememberUpdatedState(composer)
    val currentFocus by rememberUpdatedState(focused)
    val currentEnabled by rememberUpdatedState(enabled)
    val openChat by rememberUpdatedState(onOpenChat)
    val newChat by rememberUpdatedState(onNewChat)
    val settings by rememberUpdatedState(onSettings)
    val closeConversation by rememberUpdatedState(onConversationClosed)
    var present by remember { mutableStateOf(true) }
    var link by remember { mutableStateOf<Remote?>(null) }
    var epoch by remember { mutableLongStateOf(0) }
    var leaseEpoch by remember { mutableLongStateOf(-1) }
    var stepUp by remember { mutableStateOf<PendingStepUp?>(null) }
    var stepResult by remember { mutableStateOf<CompletableDeferred<JsonElement>?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var permissionVersion by remember { mutableIntStateOf(0) }
    /** The composer's mic dictation holds this chat's voice lease (its words go to [runner]). */
    var dictating by remember { mutableStateOf(false) }
    /** The dictated words still being typed or run; done once every earlier one is too. */
    val applying = remember(vm, owner) { arrayOfNulls<kotlinx.coroutines.Job>(1) }
    val hold = remember(vm, owner) { HoldToTalk() }
    val talk = vm.talk
    /** Read at disposal: a hold button that leaves the screen while Talk runs must not end it. */
    val talkFlag = remember { booleanArrayOf(false) }
    fun phoneLanguage(): String = vm.voiceLanguage.take(2).lowercase(Locale.ROOT).takeIf { it in Interpret.LANGUAGES } ?: Locale.getDefault().language.takeIf { it in Interpret.LANGUAGES } ?: "en"
    fun baseAllowed(): Boolean {
        val state = vm.repo.state.value
        val ui = vm.ui.value
        return present && currentEnabled && vm.voiceEnabled && currentFocus &&
            owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
            appLock?.status?.value?.locked != true && appLock?.covered?.value != true &&
            computerId != null && state.activeId == computerId && state.conn == RelayState.ONLINE &&
            ui.ready && ui.savedAt == null && ui.chatType != "image" && vm.repo.overlays.value[vm.sessionId] == null &&
            state.summaries.firstOrNull { it.id == vm.sessionId }?.archivedAt == null && vm.archivedAt.value == null
    }
    fun voiceAllowed(): Boolean = baseAllowed() && VoiceAudioOwner.owns(token) && epoch == leaseEpoch &&
        runCatching { vm.repo.remote() === link }.getOrDefault(false)
    fun requireAllowed(expectedEpoch: Long = leaseEpoch) {
        check(voiceAllowed() && epoch == expectedEpoch) { "Voice stopped. Start again in this chat." }
    }
    fun announce(text: String) { notice = text; Toast.makeText(context, text, Toast.LENGTH_LONG).show() }

    val runner = remember(vm, owner) {
        VoiceRunner(scope, object : VoiceRunner.Host {
            private var destination: String? = null
            override var text: String
                get() = currentComposer.read().text
                set(value) { val old = currentComposer.read().text; currentComposer.replace(old, value) }
            override fun allowed() = voiceAllowed()
            override fun toast(text: String) = announce(text)
            override fun tap() { view.performHapticFeedback(if (android.os.Build.VERSION.SDK_INT >= 30) android.view.HapticFeedbackConstants.CONFIRM else android.view.HapticFeedbackConstants.VIRTUAL_KEY) }
            override fun title() = vm.ui.value.title
            override fun commands() = vm.vocabulary?.lists()?.commands.orEmpty()
            override fun lastWords(): String = currentComposer.read().text.ifBlank { vm.lastSentText().orEmpty() }
            override suspend fun saveCommand(command: VoiceCommand) {
                requireAllowed()
                (vm.vocabulary ?: error("Voice commands need the phone's settings.")).saveCommand(command)
            }
            override fun spokenLanguage() = phoneLanguage()
            override suspend fun translate(pair: Interpret?) { requireAllowed(); vm.setInterpret(pair); requireAllowed() }
            override fun languageName(code: String) = com.nekko.android.voice.languageName(code)
            override fun say(message: VoiceRunner.Say, vararg args: Any): String = resources.getString(message.resource(), *args)
            override fun status(): String = when {
                vm.ui.value.approval != null -> "Waiting for your approval"
                vm.ui.value.question != null -> "Waiting for your answer"
                vm.ui.value.running -> "Working"
                else -> "Ready"
            }
            override suspend fun send(): Boolean {
                val run = leaseEpoch
                requireAllowed(run)
                val draft = currentComposer.read()
                vm.voicePreflight(true, draft, conversation = false)
                check(draft.text.isNotBlank()) { "Nothing to send." }
                vm.sendVoice(draft.text) { voiceAllowed() && epoch == run && currentComposer.read().let { !it.armed && !it.photos && !it.busy } }
                requireAllowed(run)
                // Do not overwrite anything typed during the network wait.
                currentComposer.replace(draft.text, "")
                return true
            }
            override fun chats() = vm.repo.state.value.summaries.map { VoiceRunner.Chat(it.id, it.title, archived = it.archivedAt != null) }
            override fun open(id: String) { requireAllowed(); destination = id; openChat(id, null) }
            override fun park(text: String) {
                val id = destination ?: return
                if (vm.repo.state.value.activeId == computerId && vm.repo.drafts.computerId == computerId) vm.repo.drafts.handBack(id, Draft(text = text))
            }
            override fun newChat() {
                requireAllowed()
                val go = newChat ?: error("New chat is unavailable here.")
                destination = DraftStore.NEW_CHAT; go()
            }
            override fun openSettings() { requireAllowed(); (settings ?: error("Settings is unavailable here."))() }
            override suspend fun archive() { requireAllowed(); vm.archive(); requireAllowed() }
            override suspend fun ship(): VoiceRunner.ShipFacts {
                val run = leaseEpoch
                requireAllowed(run)
                val prs = vm.pullRequests(refresh = true)
                requireAllowed(run)
                return VoiceRunner.ShipFacts(prs.map { VoiceRunner.PullRequest(it.url, "#${it.number}", it.state == PullRequest.State.OPEN, it.isDraft) }, vm.ui.value.running, vm.ui.value.question?.callId)
            }
            override suspend fun answer(questionId: String, text: String) {
                val run = leaseEpoch
                requireAllowed(run)
                vm.answerVoice(questionId, text) { voiceAllowed() && epoch == run }
            }
            override suspend fun merge(pr: VoiceRunner.PullRequest): String? {
                val run = leaseEpoch
                requireAllowed(run)
                val fresh = vm.pullRequests(refresh = true).singleOrNull { it.url == pr.id }
                requireAllowed(run)
                check(fresh != null && fresh.state == PullRequest.State.OPEN && !fresh.isDraft) { "That pull request is no longer open and ready." }
                val request = GitRequest.prAction(fresh.url, PrAction.MERGE)
                suspend fun mutate(proof: StepUpProof? = null): JsonElement = vm.repo.callChange(request.channel, request.args, proof,
                    authorize = { requireAllowed(run) }, retryKeyMissing = false)
                val raw = try { mutate() } catch (e: RelayException) {
                    if (e.refusal?.asksForStepUp != true) throw e
                    requireAllowed(run)
                    val result = CompletableDeferred<JsonElement>()
                    stepResult = result
                    stepUp = PendingStepUp("Merge #${fresh.number}") { proof ->
                        requireAllowed(run)
                        result.complete(mutate(proof))
                    }
                    try { result.await() } finally { stepUp = null; stepResult = null }
                }
                requireAllowed(run)
                val result = GitResult.from(raw)
                return if (result?.ok == true) null else result?.message?.ifBlank { null } ?: "Merge was not confirmed. Check the pull request."
            }
        })
    }
    val listening = remember(vm, owner) { VoiceListening(scope, runner) }
    fun abort() {
        epoch++
        // Lock, cover, leaving, another owner: the mic's dictation stops with everything else.
        if (dictating) { dictating = false; vm.dictation?.cancel() }
        hold.reset(); listening.abort(); talk.stop()
        stepResult?.cancel(); stepResult = null; stepUp = null
        VoiceAudioOwner.release(token)
    }
    val abortNow by rememberUpdatedState({ abort(); closeConversation() })
    val audio = remember(vm, owner) { ConversationAudio(context) { abortNow() } }
    val safety = remember(vm, owner) { VoiceSafety(context, owner) { abortNow() } }
    val listeningState by listening.state.collectAsState()
    val pending by runner.pending.collectAsState()
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permissionVersion++
        notice = resources.getString(if (granted) R.string.voice_permission_granted else R.string.voice_permission_denied)
    }
    DisposableEffect(vm, owner, appLock) {
        present = true
        safety.start()
        // These collectors run even when covered; revocation is not delayed until recomposition.
        val lockJob = scope.launch(start = CoroutineStart.UNDISPATCHED) { appLock?.status?.collect { if (it.locked) abortNow() } }
        val coverJob = scope.launch(start = CoroutineStart.UNDISPATCHED) { appLock?.covered?.collect { if (it) abortNow() } }
        val connectionJob = scope.launch(start = CoroutineStart.UNDISPATCHED) { vm.repo.state.collect {
            if (!baseAllowed() || (link != null && runCatching { vm.repo.remote() !== link }.getOrDefault(true))) abortNow()
        } }
        val settingsJob = scope.launch(start = CoroutineStart.UNDISPATCHED) { vm.voiceEnabledFlow?.collect { if (!it) abortNow() } }
        val overlayJob = scope.launch(start = CoroutineStart.UNDISPATCHED) { vm.repo.overlays.collect { if (it[vm.sessionId] != null) abortNow() } }
        onDispose { present = false; abort(); lockJob.cancel(); coverJob.cancel(); connectionJob.cancel(); settingsJob.cancel(); overlayJob.cancel(); safety.close(); audio.close() }
    }
    LaunchedEffect(enabled, focused) { if (!enabled || !focused) abortNow() }
    LaunchedEffect(listeningState.error) { if (listeningState.error != null) hold.reset() }

    fun begin(held: Boolean = false, preservePending: Boolean = true) {
        check(baseAllowed()) { "Unlock and reconnect before starting voice." }
        check(audio.available()) { resources.getString(R.string.voice_unavailable) }
        // A confirmation offered by the previous held utterance survives into the next hold.
        if (!preservePending || !voiceAllowed() || listening.state.value.active) {
            val pressed = hold.holding
            abort()
            if (held && pressed) hold.press(SystemClock.elapsedRealtime(), HoldToTalk.Permission.GRANTED)
        }
        link = vm.repo.remote(); leaseEpoch = epoch
        dictating = false
        vm.dictation?.cancel()
        VoiceAudioOwner.claim(token) { epoch++; hold.reset(); listening.abort(); talk.stop(); stepResult?.cancel(); stepUp = null }
    }
    fun start(held: Boolean) {
        try {
            begin(held)
            listening.start(VoiceListening.IO(
                capture = { audio.capture(vm.voiceLanguage, onReady = {
                    if (held && hold.didStart(SystemClock.elapsedRealtime()) == HoldToTalk.Action.DISCARD) listening.abort()
                }) },
                finishCapture = audio::finishCapture,
                stopAudio = audio::stop,
                allowed = { voiceAllowed() && safety.foreground },
            ), held)
        } catch (e: Exception) { hold.reset(); abort(); announce(e.message ?: "Voice could not start.") }
    }

    /**
     * The composer's mic starts (the iPhone's tap mode into VoiceRunner): take this chat's voice lease,
     * so each pause's words are typed or run as commands with the same checks as Hold to talk.
     * Null (type plainly) when voice can't run here now.
     */
    fun beginDictation(): ((String) -> Unit)? {
        if (!baseAllowed() || conversationOpen || talk.state.value.active) return null
        if (listening.state.value.active || hold.holding) abort()
        link = runCatching { vm.repo.remote() }.getOrNull() ?: return null
        leaseEpoch = epoch
        val run = leaseEpoch
        dictating = true
        VoiceAudioOwner.claim(token) { epoch++; dictating = false; vm.dictation?.cancel(); hold.reset(); listening.abort(); talk.stop(); stepResult?.cancel(); stepUp = null }
        runner.started()
        return { words ->
            val earlier = applying[0]
            if (voiceAllowed() && epoch == run && dictating) applying[0] = scope.launch {
                // Refused authority ends quietly: the lease's owner already said why.
                try { runner.hear(words) } catch (_: kotlinx.coroutines.CancellationException) { }
                earlier?.join()
            }
        }
    }
    DisposableEffect(dictation) {
        dictation?.claim = ::beginDictation
        dictation?.settle = { applying[0]?.join() }
        onDispose { dictation?.claim = null; dictation?.settle = null }
    }
    // Dictation over (Stop and its last words typed, or cancelled): a confirmation it offered ends, the lease goes.
    val micState = vm.dictation?.state?.collectAsState()?.value
    LaunchedEffect(micState is MicState.Idle) {
        if (micState is MicState.Idle && dictating) {
            dictating = false
            val run = leaseEpoch
            scope.launch { if (epoch == run) runCatching { runner.stopped() } }
            VoiceAudioOwner.release(token)
        }
    }

    // Talk: the message box becomes the bar. Its turn is held by the chat's view model, so it is readable from outside.
    val talkState by talk.state.collectAsState()
    val pair by remember(vm) { vm.ui.map { it.interpret }.distinctUntilChanged() }.collectAsState(vm.interpret)
    var translateOpen by remember { mutableStateOf(false) }
    var speaking by remember { mutableStateOf<String?>(null) }
    var talked by remember { mutableStateOf(false) }
    var lastReply by remember { mutableStateOf<String?>(null) }
    var commandReply by remember { mutableStateOf(false) }
    /** The language of the words last sent. */
    var heardIn by remember { mutableStateOf<String?>(null) }

    /** "Translate Japanese to English" said in Talk turns translation on, once; while it is on every word is for the translation. */
    suspend fun talkCommand(words: String): String? {
        if (vm.interpret != null) return null
        return when (val cmd = VoiceCommands.parse("Nekko, $words")) {
            is VoiceIntent.Translate -> {
                val from = cmd.from ?: phoneLanguage()
                if (from == cmd.to) resources.getString(VoiceRunner.Say.NAME_BOTH.resource())
                else { vm.setInterpret(Interpret(from, cmd.to)); resources.getString(VoiceRunner.Say.TRANSLATING.resource(), interpretLabel(Interpret(from, cmd.to))) }
            }
            else -> null
        }
    }

    fun startTalk() {
        try {
            check(baseAllowed()) { resources.getString(R.string.voice_stopped_start_again) }
            vm.voicePreflight(baseAllowed(), currentComposer.read())
            check(audio.available()) { resources.getString(R.string.voice_unavailable) }
            check(context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) { resources.getString(R.string.voice_permission_denied) }
            begin(preservePending = false)
            lastReply = null
            heardIn = null
            audio.onWord = talk::speaking
            talk.start(VoiceConversation.IO(
                capture = {
                    // The words are read at each listen, so a language added or a name kept applies to the next turn.
                    val words = vm.vocabulary?.snapshot() ?: VoiceVocabulary.Snapshot.EMPTY
                    words.fix(audio.capture(Listening(vm.voiceLanguage, words.hints, vm.interpret), onLevel = talk::level,
                        onPartial = { talk.hearing(words.fix(it)) }, overReplies = true)).also { if (it.isNotBlank()) heardIn = audio.heardLanguage }
                },
                respond = { words ->
                    val run = leaseEpoch
                    requireAllowed(run)
                    commandReply = false
                    talkCommand(words)?.also { commandReply = true } ?: run {
                        vm.voicePreflight(true, currentComposer.read())
                        vm.sendVoice(words) { voiceAllowed() && epoch == run && currentComposer.read().let { it.text.isBlank() && !it.armed && !it.photos && !it.busy } }
                    }
                },
                speak = { reply ->
                    val now = vm.interpret
                    val language = if (now == null || commandReply) vm.voiceLanguage else TalkLanguage.replyLanguage(now, reply, heardIn, lastReply).also { lastReply = it }
                    speaking = language.ifEmpty { null }
                    audio.speak(reply, language)
                },
                stopAudio = { audio.stop() },
                allowed = { voiceAllowed() && safety.foreground && VoiceAudioOwner.owns(token) },
                hush = { audio.hush() },
                overlaps = { audio.overlaps },
            ))
            talked = true
        } catch (e: Exception) {
            VoiceAudioOwner.release(token)
            talked = false
            announce(e.message ?: "Voice could not start.")
            closeConversation()
        }
    }
    LaunchedEffect(conversationOpen) { if (conversationOpen && !talkState.active) startTalk() }
    // Approvals and questions are answered by tap only: Talk waits, hears nothing, and goes on once they are.
    val asking by remember(vm) { vm.ui.map { it.approval != null || it.question != null }.distinctUntilChanged() }.collectAsState(false)
    LaunchedEffect(asking, talkState.active) { if (talkState.active) talk.asking(asking) }
    // The bar goes when Talk ends (End, an error, lock, leaving): its reason, if any, shows where notices do.
    LaunchedEffect(talkState.active) {
        if (talkState.active) notice = null
        if (!talkState.active && talked) {
            talked = false
            talkState.error?.let { notice = it }
            VoiceAudioOwner.release(token)
            closeConversation()
        }
    }
    if (translateOpen) TranslateSheet(
        current = pair, spoken = phoneLanguage(),
        onStart = { next -> translateOpen = false; scope.launch { try { vm.setInterpret(next) } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; announce(e.message ?: "Translation could not start.") } } },
        onStop = { translateOpen = false; scope.launch { try { vm.setInterpret(null) } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; announce(e.message ?: "") } } },
        onDismiss = { translateOpen = false },
    )
    val talking = conversationOpen || talkState.active
    talkFlag[0] = talking
    if (!enabled || !focused) return
    // Idle alternatives must not crowd the transcript off a small phone while typing.
    // Keep this composable (and its safety collectors) alive, and never hide an active
    // capture's Stop/Finish controls, a confirmation, or an error behind the keyboard.
    val showInlineControls = !WindowInsets.isImeVisible || listeningState.active || pending != null ||
        listeningState.error != null || notice != null
    if (talking) TalkBar(talkState, pair, speaking, onTranslate = { translateOpen = true }, onPause = { if (talk.state.value.paused) talk.resume() else talk.pause() }, onEnd = { abort(); closeConversation() })
    if (showInlineControls && !talking) Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (listeningState.active) TextButton(onClick = { abort() }, modifier = Modifier.testTag("voice.stop")) { Text(stringResource(R.string.voice_stop)) }
        run {
            HoldToTalkButton(hold,
                permission = if (permissionVersion.let { context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED }) HoldToTalk.Permission.GRANTED else HoldToTalk.Permission.UNDETERMINED,
                enabled = baseAllowed(),
                onAction = { action -> when (action) {
                    HoldToTalk.Action.ASK_PERMISSION -> permission.launch(Manifest.permission.RECORD_AUDIO)
                    HoldToTalk.Action.START -> start(held = true)
                    HoldToTalk.Action.FINISH -> listening.finish()
                    HoldToTalk.Action.DISCARD -> if (!talkFlag[0]) abort()
                    HoldToTalk.Action.NONE -> Unit
                } }, modifier = Modifier.testTag("voice.hold"), label = stringResource(R.string.voice_hold),
                accessibilityAction = stringResource(R.string.voice_hold_accessibility),
            )
        }
        // "Nekko, …" commands now run from the composer's microphone itself (beginDictation), as on the iPhone.
        (listeningState.error ?: notice)?.let { Text(it, modifier = Modifier.testTag("voice.notice")) }
        if (voiceAllowed()) pending?.let { VoiceCommandPrompt(it, { intent, id -> scope.launch { runner.answer(intent, id) } }, cancelLabel = stringResource(R.string.voice_cancel)) }
    }
    if (baseAllowed()) stepUp?.let { StepUpSheet(vm.repo, it, onDone = { stepUp = null }, onDismiss = { stepResult?.cancel(); stepUp = null }) }
}
