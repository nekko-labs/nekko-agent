package com.nekko.android.ui.chat

import androidx.compose.ui.platform.LocalResources
import com.nekko.android.R
import androidx.compose.ui.res.stringResource
import com.nekko.protocol.Draft

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.semantics.selected
import androidx.compose.material.icons.filled.TextFormat
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.ui.theme.Nekko
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.material.icons.filled.Check
import androidx.compose.ui.platform.LocalDensity
import com.nekko.protocol.NewChatKind
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.ui.platform.LocalConfiguration
import android.content.res.Configuration
import androidx.compose.foundation.layout.height
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import com.nekko.android.voice.Dictation
import com.nekko.android.voice.Engine
import com.nekko.android.voice.MicState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Extension
import androidx.compose.material3.IconButton
import androidx.compose.ui.text.font.FontWeight
import com.nekko.android.chat.SkillMenu
import com.nekko.protocol.SkillSummary
import androidx.compose.ui.platform.testTag
import androidx.compose.material3.TextButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.ButtonDefaults
import androidx.compose.foundation.BorderStroke
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.AlertDialog
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import com.nekko.protocol.QueuedPrompt
import com.nekko.protocol.Session
import com.nekko.protocol.SavedPrompt
import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material.icons.filled.AddComment
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.foundation.layout.RowScope
import androidx.compose.ui.res.painterResource
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.RecordVoiceOver
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import com.nekko.android.chat.PhotoTray
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import com.nekko.protocol.PrivacyMark
import com.nekko.protocol.PrivacyPreview
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.animation.togetherWith
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import com.nekko.android.ui.simple.rememberReduceMotion
import androidx.compose.ui.graphics.graphicsLayer

/**
 * Prompt box: the text across the full width, and inside the box below it **+**
 * on the left (a new agent, a terminal, dictation, an image from files, a photo
 * from the camera) and Send on the right. While a run is going, sending
 * queues the prompt on the computer and an empty box turns Send into Stop.
 * Typing `/` offers the computer's skills; a picked skill shows as a chip and
 * the box becomes its input. Photos show as thumbnails above the box.
 * Nothing goes below the box: a [footer] row is its last row, inside it. Only the
 * formatting toolbar does, while the box is in use: it rides on the keyboard (#2450).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Composer(
    running: Boolean,
    blocked: String?,
    queued: List<String>,
    onSend: suspend (String, SkillSummary?, List<String>) -> Unit,
    onStop: () -> Unit,
    modifier: Modifier = Modifier,
    /** A Voice chat that already holds a file to work on (attached earlier): Send needs no words or new attachment. */
    sendsWithoutWords: Boolean = false,
    /** Pre-filled once (text shared from another app); the user still presses Send. */
    initialText: String? = null,
    /** The microphone, when dictation is on (Settings → Dictation); null hides it. */
    mic: MicUi? = null,
    /** The computer's runnable skills for the `/` menu; empty hides it. */
    skills: List<SkillSummary> = emptyList(),
    /** Text to add after what's typed ("Ask about this" in Changes); [onInserted] once it's in. */
    insert: String? = null,
    onInserted: () -> Unit = {},
    /** Photos from files or the camera (the **+** menu); null leaves them out. */
    attach: AttachUi? = null,
    /** The computer's saved prompts, offered by `/` beside its skills (AN-29). */
    prompts: List<SavedPrompt> = emptyList(),
    /** The queue as the computer holds it, for Edit and Remove; same order as [queued]. */
    queuedPrompts: List<QueuedPrompt> = emptyList(),
    /** Change ([text]) or remove (null) the queued prompt at an index, checked against what was shown. */
    onEditQueued: (suspend (index: Int, expect: String, text: String?) -> Unit)? = null,
    /** Stop the reply and start a queued prompt. */
    onInterrupt: (suspend (index: Int) -> Unit)? = null,
    /** **+** begins with the desktop's create rows (Agent, Photo, Video, Terminal); null leaves them out. */
    create: CreateRows? = null,
    /** The computer's suggested next message: the empty box's placeholder, under a Suggested line whose Use fills the box with it (#4027, #5241). */
    suggestion: String? = null,
    /** The empty box's own placeholder (a video chat's story prompt); null picks the usual one. */
    placeholder: String? = null,
    /** A clean start (New chat): the panel is translucent with an accent glow ([composerPanel]). */
    clean: Boolean = false,
    entryFocus: FocusRequester? = null,
    /** Add a repository to this chat’s environment (#2415). */
    onAddRepository: (() -> Unit)? = null,
    /** The host-scoped skill in the saved draft; removable even before the catalog arrives. */
    initialSkill: SkillSummary? = null,
    draftKey: String? = null,
    onDraftChange: ((String, SkillSummary?) -> Unit)? = null,
    /** Catalog actions must still belong to the route that rendered them. */
    reusableAvailable: () -> Boolean = { true },
    onSkillPicked: () -> Unit = {},
    /** A prompt back from the outbox (Edit or refused), already merged with what was typed: replaces the box once. */
    restore: Draft? = null,
    onRestored: () -> Unit = {},
    /** The computer is out of reach: what is sent waits on the phone (offline mode); said under the box. */
    sendsLater: String? = null,
    /**
     * After **+** in the action row, as on the desktop (#2448): the chat's folder, then Simple's asks-first
     * icon. It gets `compact` when the row is narrow (a 360 dp phone, a large font): the mode drops to its icon.
     */
    leading: (@Composable RowScope.(compact: Boolean) -> Unit)? = null,
    /** The details row under the actions (effort and model, the context ring at the right), inside the box. */
    footer: (@Composable () -> Unit)? = null,
    onVoiceConversation: (() -> Unit)? = null,
    /** Talk is running: the box gives way to the Talk bar that [voiceControls] draws. */
    talkActive: Boolean = false,
    /** Over the box: the chip that says the chat translates, once Talk has ended. */
    aboveBox: (@Composable () -> Unit)? = null,
    voiceControls: (@Composable (com.nekko.android.voice.VoiceComposer) -> Unit)? = null,
    /** The line over the box that sets it apart from a transcript; New chat has none (#2459). */
    topLine: Boolean = true,
    /** Privacy Shield's marks (decision 0141): each value tinted where it stands, and listed under the text with its placeholder. */
    privacyMarks: List<PrivacyMark> = emptyList(),
    /** The text stopped changing for a moment: the chat asks the computer for [privacyMarks]. */
    onDraftPause: (suspend (String) -> Unit)? = null,
    /** The phone's New chat over Agents: the panel is the slim bar at 0 and the open composer at 1 (null: always open). */
    morph: ComposerMorph? = null,
    /** The greeting beside Nekko behind the panel's edge (only with [morph]). */
    perch: (@Composable () -> Unit)? = null,
) = androidx.compose.runtime.key(draftKey) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var text by rememberSaveable { mutableStateOf(initialText.orEmpty()) }
    var sending by remember { mutableStateOf(false) }
    var error by rememberSaveable { mutableStateOf<String?>(null) }
    var skill by rememberSaveable(stateSaver = ComposerSkillSaver) { mutableStateOf(initialSkill) }
    val menu = SkillMenu.query(text)?.let { SkillMenu.match(skills, it) }.orEmpty()
    val promptMenu = SkillMenu.query(text)?.let { SkillMenu.matchPrompts(prompts, it) }.orEmpty()
    val photos = attach?.state?.photos.orEmpty()
    val clips = attach?.clips?.clips.orEmpty()
    // Send waits for photos still being read and videos still going, so none are left behind.
    val addingPhotos = attach?.state?.busy == true || attach?.clips?.sending == true
    val hasContent = text.isNotBlank() || skill != null || photos.isNotEmpty() || clips.any { it.status == com.nekko.android.chat.ClipTray.Status.ARRIVED } || sendsWithoutWords
    val canSend = hasContent && blocked == null && !sending && !addingPhotos
    val showStop = running && !hasContent && !addingPhotos
    var plusOpen by remember { mutableStateOf(false) }
    // A chat's box is the iPhone's one row (+ · message · round button); New chat keeps its own panel.
    val oneRow = morph == null && !clean
    var stacked by remember { mutableStateOf(false) }
    LaunchedEffect(text.isEmpty()) { if (text.isEmpty()) stacked = false }
    val density = LocalDensity.current
    // The Markdown editing (MD-6): the selection the toolbar acts on, and the formatting toolbar's switch (*Aa*).
    val context = LocalContext.current
    val resources = LocalResources.current
    val hapticView = androidx.compose.ui.platform.LocalView.current
    val draft = remember { MarkdownDraft() }
    val setText: (String) -> Unit = {
        text = it
        error = null
    }
    var focused by remember { mutableStateOf(false) }
    // The message field, focused by a tap on the Suggested line too (#5241).
    val fieldFocus = entryFocus ?: remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val reduceMotion = rememberReduceMotion()
    // Use was tapped: the Suggested line fades out; typing removes it without motion.
    var accepting by remember { mutableStateOf(false) }
    var toolbarOn by remember { mutableStateOf(ToolbarPref.get(context)) }
    // With a hardware keyboard (no IME) the keys stay while the box is focused.
    val config = LocalConfiguration.current
    val hardwareKeyboard = config.keyboard != Configuration.KEYBOARD_NOKEYS && config.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO
    val keysUp = focused && toolbarOn && (WindowInsets.isImeVisible || hardwareKeyboard)
    LaunchedEffect(restore) {
        if (restore != null) {
            text = restore.text
            skill = restore.skill
            error = null
            onRestored()
        }
    }
    LaunchedEffect(text, skill) { onDraftChange?.invoke(text, skill) }
    LaunchedEffect(insert) {
        if (insert != null) {
            text += (if (text.isEmpty() || text.endsWith("\n")) "" else "\n\n") + insert
            onInserted()
        }
    }
    // Dictated text goes after what is typed, never replacing it, and is never sent by itself.
    val dictated: (String) -> Unit = { spoken ->
        text = Dictation.insert(text, text.length, spoken).first
        error = null
    }

    fun pickSkill(picked: SkillSummary, slash: Boolean) {
        if (sending || !reusableAvailable() || picked !in skills || (slash && SkillMenu.trigger(text) == null)) return
        onSkillPicked()
        skill = picked
        if (slash) text = SkillMenu.afterPick(text)
        error = null
    }

    fun pickPrompt(picked: SavedPrompt, slash: Boolean) {
        if (sending || !reusableAvailable() || picked !in prompts || (slash && SkillMenu.trigger(text) == null)) return
        skill = null
        text = SkillMenu.insertPrompt(picked, text, replacingSlash = slash)
        error = null
    }

    fun send(wrap: (String) -> String = { it }) {
        if (canSend && !sending) {
            // `/name rest` typed out in full runs that skill too, as on the desktop.
            val liveCatalog = reusableAvailable()
            val (armed, value) = skill?.let { it to text.trim() }
                ?: (if (liveCatalog) SkillMenu.typed(text, skills) else null)
                ?: (null to ((if (liveCatalog) SkillMenu.typedPrompt(text, prompts) else null) ?: text.trim()))
            // Leave the draft on disk until the send is accepted. A route change can cancel
            // New Chat while its first session is still being created on the original host.
            val sentPhotos = photos
            sending = true
            error = null
            scope.launch {
                try {
                    onSend(wrap(value), armed, sentPhotos.map { it.dataUrl })
                    hapticView.performHapticFeedback(android.view.HapticFeedbackConstants.KEYBOARD_TAP)
                    text = ""
                    skill = null
                    sentPhotos.forEach { attach?.onRemove?.invoke(it.id) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e.message ?: resources.getString(R.string.chat_send_failed)
                } finally {
                    sending = false
                }
            }
        }
    }

    // A clean start's panel sits 16 dp in from the edges, as on the iPhone; a chat's, 12.
    // A chat's box floats on the chat's glow, as on the iPhone: no ground of its own and no line over it.
    Column(modifier.fillMaxWidth().then(if (morph == null && !oneRow) Modifier.background(p.paper) else Modifier)) {
        if (topLine && !oneRow) HorizontalDivider(color = p.line)
        Column(if (clean) Modifier else Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (queued.isNotEmpty()) {
                QueueList(queued, queuedPrompts, onEditQueued, if (running) onInterrupt else null) { error = it }
            }
            mic?.let { m ->
                when (val st = m.state) {
                    is MicState.Recording -> RecordingBar(st)
                    is MicState.Transcribing -> Text(
                        if (st.engine == Engine.COMPUTER) stringResource(R.string.chat_transcribing_on, m.computerName) else stringResource(R.string.chat_transcribing),
                        style = MaterialTheme.typography.bodySmall,
                        color = p.inkSoft,
                        modifier = Modifier.padding(horizontal = 4.dp),
                    )
                    MicState.Idle -> Unit
                }
            }
            if (menu.isNotEmpty() || promptMenu.isNotEmpty()) {
                SkillList(menu, promptMenu, onPickPrompt = { pickPrompt(it, slash = true) }) { pickSkill(it, slash = true) }
            }
            skill?.let { SkillChip("/${it.name}", Icons.Filled.Extension, stringResource(R.string.chat_remove_skill, it.name)) { if (!sending) skill = null } }
            val note = blocked ?: error ?: mic?.error ?: attach?.state?.error ?: attach?.clips?.error
            if (note != null) {
                Text(
                    note,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (blocked != null) p.warning else p.danger,
                    modifier = Modifier.padding(horizontal = 4.dp),
                )
            } else if (sendsLater != null) {
                Text(sendsLater, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 4.dp).testTag("composer.sendsLater"))
            }
            // The slots of the panel: the + and what leads the action row, the message with its photos, and what trails it.
            val plusSlot: @Composable () -> Unit = {
                    Box {
                        PlusButton(open = plusOpen) { if (!sending) plusOpen = true }
                        PlusMenu(
                            open = plusOpen,
                            onDismiss = { plusOpen = false },
                            create = create?.closing { plusOpen = false },
                            onAddRepository = onAddRepository?.let { go -> { plusOpen = false; go() } },
                            attach = attach,
                            photosFirst = clean,
                            onPicked = { plusOpen = false; attach?.clearError?.invoke() },
                            formatting = toolbarOn,
                            onFormatting = {
                                plusOpen = false
                                toolbarOn = !toolbarOn
                                ToolbarPref.set(context, toolbarOn)
                            },
                            prompts = prompts,
                            skills = skills,
                            onPrompt = { plusOpen = false; pickPrompt(it, slash = false) },
                            onSkill = { plusOpen = false; pickSkill(it, slash = false) },
                        )
                    }
            }
            val leadingSlot: @Composable RowScope.() -> Unit = {
                // Shorten the model label before shrinking the mic or Send target.
                run {
                    val narrow = 200.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)
                    BoxWithConstraints(Modifier.weight(1f)) {
                        val compact = maxWidth < narrow
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                            leading?.invoke(this, compact)
                        }
                    }
                }
            }
            // One round button, as on the iPhone: the mic while the box is empty (tap dictates, double tap talks),
            // Send or Queue once there is something to send, Stop while the agent works with nothing to queue.
            val roundSlot: @Composable () -> Unit = {
                RoundButton(
                    kind = roundKind(
                        dictating = mic?.state is MicState.Recording,
                        transcribing = mic?.state is MicState.Transcribing,
                        stop = showStop,
                        hasContent = hasContent || addingPhotos,
                        mic = mic != null,
                    ),
                    sendEnabled = canSend,
                    sendLabel = when {
                        sendsLater != null -> stringResource(R.string.chat_send_when_online)
                        running -> stringResource(R.string.chat_queue)
                        else -> stringResource(R.string.chat_send)
                    },
                    onSend = { send() },
                    onStop = onStop,
                    onDictate = { mic?.onTap?.invoke(dictated) },
                    onStopDictating = { mic?.onTap?.invoke(dictated) },
                    onCancelDictating = { mic?.onCancel?.invoke() },
                    onTalk = onVoiceConversation,
                )
            }
            val trailingSlot: @Composable RowScope.() -> Unit = { roundSlot() }
            val promptSlot: @Composable ColumnScope.() -> Unit = {
            // Photos going with the message sit in the box with its text, as on the iPhone (#2043).
            if (attach != null && (photos.isNotEmpty() || attach.state.busy)) {
                Box(Modifier.padding(start = 4.dp, end = 4.dp, top = 4.dp)) { PhotoStrip(photos, attach.state.adding, attach.onRemove) }
            }
            if (attach != null && clips.isNotEmpty()) {
                Box(Modifier.padding(start = 4.dp, end = 4.dp, top = 4.dp)) { ClipStrip(clips, attach.onRemoveClip) }
            }
            PastedChip(draft, text, setText)
            val fieldValue = draft.valueFor(text)
            val messageLabel = stringResource(R.string.chat_message)
            // The computer's suggested next message, while the box is empty (#4027, the desktop's ghost text).
            val ghost = suggestion?.takeIf { text.isEmpty() && skill == null }
            val suggestedState = ghost?.let { stringResource(R.string.chat_suggested_state, it) }
            LaunchedEffect(ghost != null) { if (ghost != null) accepting = false }
            val input: @Composable RowScope.() -> Unit = {
                BasicTextField(
                    value = fieldValue,
                    readOnly = sending,
                    // Against the current value, not this composition's: a paste or a toolbar edit may have just replaced it.
                    onValueChange = { draft.changed(draft.valueFor(text), it, setText) },
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = p.ink),
                    cursorBrush = SolidColor(p.accent),
                    maxLines = if (clean) 3 else 6,
                    // Past one line the message takes the panel's full width until it is cleared (the iPhone's `stacked`).
                    onTextLayout = { if (oneRow && text.isNotEmpty() && it.lineCount > 1) stacked = true },
                    // The source with light styling; what is sent is exactly what was typed.
                    visualTransformation = remember(p, privacyMarks) { MarkdownStyling(p.inkFaint, p.accent, p.code, privacyMarks, p.infoSoft) },
                    modifier = Modifier
                        .weight(1f)
                        // As on the iPhone: one line is 24 tall, with 8 above it and 4 before the action row (the morph's layout gives the 8).
                        .heightIn(min = 24.dp)
                        .padding(
                            start = if (oneRow && !stacked) 4.dp else 8.dp, end = 8.dp,
                            top = when { morph != null || ghost != null -> 0.dp; oneRow && !stacked -> 12.dp; else -> 8.dp },
                            bottom = when { morph != null -> 0.dp; oneRow && !stacked -> 12.dp; else -> 4.dp },
                        )
                        .focusRequester(fieldFocus)
                        .onFocusChanged { focused = it.hasFocus }
                        .markdownKeys(draft, { text }, setText)
                        .markdownPaste(context, draft, { text }, setText, attach?.onPasteImages)
                        // Tests and TalkBack find the box as "Message"; the suggestion is its state.
                        .semantics {
                            contentDescription = messageLabel
                            if (suggestedState != null) stateDescription = suggestedState
                        },
                    decorationBox = { inner ->
                        if (text.isEmpty()) {
                            val armed = skill
                            Text(
                                ghost ?: when {
                                    armed != null -> stringResource(R.string.chat_add_details_for, armed.name)
                                    running -> stringResource(R.string.chat_queue_follow_up)
                                    placeholder != null -> placeholder
                                    skills.isNotEmpty() -> stringResource(R.string.chat_message_slash_skills)
                                    else -> stringResource(R.string.chat_message_your_computer)
                                },
                                style = MaterialTheme.typography.bodyLarge,
                                color = if (ghost != null) p.inkSoft else p.inkFaint,
                                // One line, so the empty box is as tall as one with a line typed.
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                // The box's state says the suggestion; read once.
                                modifier = if (ghost != null) Modifier.clearAndSetSemantics {} else Modifier,
                            )
                        }
                        inner()
                    },
                )
            }
            // Over the suggestion (#5241, phone-composer-suggestion-design.html option B): a faint line that says
            // what the grey text is, and Use, which types it in without sending. It starts where the message does.
            AnimatedVisibility(
                visible = ghost != null,
                modifier = Modifier.zIndex(1f),
                enter = fadeIn(tween(200)),
                exit = when {
                    !accepting -> ExitTransition.None
                    reduceMotion -> fadeOut(tween(160))
                    else -> fadeOut(tween(160)) + shrinkVertically(tween(160))
                },
            ) {
                val shown = ghost ?: suggestion.orEmpty()
                val useLabel = stringResource(R.string.chat_use_suggestion)
                Row(
                    Modifier
                        .fillMaxWidth()
                        // 7 above: with the panel's 3, room for Use's target to reach 10 above the line, inside the panel's clip.
                        .padding(start = if (oneRow && !stacked) 52.dp else 8.dp, top = 7.dp)
                        .height(28.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        stringResource(R.string.chat_suggested),
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                        color = p.inkFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("composer.suggested")
                            // Hidden from TalkBack, its tap too: the box itself says it is a suggestion.
                            .clearAndSetSemantics {}
                            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {
                                fieldFocus.requestFocus()
                                keyboard?.show()
                            },
                    )
                    // A 48 dp target that reaches past the 28 dp line, over the round button's top edge.
                    Box(
                        Modifier
                            .wrapContentHeight(unbounded = true)
                            // The clickable is the 48 dp target itself (as the mode line's pieces are), so it
                            // and its bounds reach past the 28 dp line.
                            .heightIn(min = 48.dp)
                            .clip(RoundedCornerShape(24.dp))
                            .clickable(role = Role.Button, onClickLabel = useLabel) {
                                accepting = true
                                setText(shown)
                            }
                            .semantics { contentDescription = useLabel }
                            .testTag("composer.useSuggestion")
                            .padding(horizontal = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            stringResource(R.string.chat_use), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.accent, maxLines = 1,
                            // Read as "Use suggestion", the button's label.
                            modifier = Modifier.clearAndSetSemantics {},
                        )
                    }
                }
            }
            // The field keeps one place in the tree either way, so it keeps the keyboard; only + and the round button move.
            Row(Modifier.fillMaxWidth(), verticalAlignment = if (oneRow) Alignment.Bottom else Alignment.CenterVertically) {
                if (oneRow && !stacked) plusSlot()
                input()
                if (oneRow && !stacked) roundSlot()
            }
            if (oneRow && stacked) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    plusSlot()
                    Spacer(Modifier.weight(1f))
                    roundSlot()
                }
            }
            if (onDraftPause != null) {
                // Privacy Shield's marks, asked of the computer once typing pauses (decision 0141).
                LaunchedEffect(text) {
                    delay(500)
                    onDraftPause(text)
            }
            }
            val shownMarks = remember(text, privacyMarks) { PrivacyPreview.ranges(text, privacyMarks).map { it.mark }.distinct() }
            if (shownMarks.isNotEmpty()) PrivacyMarksLine(shownMarks, Modifier.padding(horizontal = 8.dp))
            }
            val detailsSlot: @Composable ColumnScope.() -> Unit = {
            voiceControls?.invoke(com.nekko.android.voice.VoiceComposer(
                read = { com.nekko.android.voice.VoiceTurn.Draft(text, skill != null, photos.isNotEmpty(), sending || addingPhotos) },
                replace = { expected, replacement ->
                    if (text != expected || sending) false else { setText(replacement); true }
                },
            ))
            if (talkActive) Unit
            else if (!oneRow) footer?.invoke()
            else {
                // Only images have a leading control in a chat (their settings): it leads the mode line's row.
                leading?.let { lead -> Row(verticalAlignment = Alignment.CenterVertically) { lead(this, true) } }
                // While typing the formatting keys take the mode line's place in the panel, as on the iPhone:
                // the line slides 8 dp left and fades (150 ms), the keys come in from the right (200 ms, 60 ms later).
                androidx.compose.animation.AnimatedContent(
                    targetState = keysUp,
                    transitionSpec = {
                        val px = with(density) { 8.dp.roundToPx() }
                        (androidx.compose.animation.fadeIn(androidx.compose.animation.core.tween(200, delayMillis = 60)) +
                            androidx.compose.animation.slideInHorizontally(androidx.compose.animation.core.tween(200, delayMillis = 60)) { if (targetState) px else -px }) togetherWith
                            (androidx.compose.animation.fadeOut(androidx.compose.animation.core.tween(150)) +
                                androidx.compose.animation.slideOutHorizontally(androidx.compose.animation.core.tween(150)) { if (targetState) -px else px })
                    },
                    label = "modeLineKeys",
                ) { up ->
                    if (up) {
                        Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("composer.keyboardBar").padding(horizontal = 2.dp), contentAlignment = Alignment.CenterStart) {
                            MarkdownToolbar(draft, text, setText)
                        }
                    } else {
                        Column { footer?.invoke() }
                    }
                }
            }
            }
            aboveBox?.let { chip -> Box(Modifier.padding(horizontal = 4.dp)) { chip() } }
            if (morph == null && oneRow) {
                // The iPhone's box (phone-unified-chat-design-v3.html): + · the message · one round button, then the mode line.
                // While Talk runs the box is the Talk bar instead: the same composition, so voice controls keep their state.
                Column(
                    Modifier
                        .fillMaxWidth()
                        .then(if (talkActive) Modifier else Modifier.composerPanel(clean).padding(horizontal = 3.dp, vertical = 3.dp))
                        .testTag("composer.card"),
                ) {
                    if (!talkActive) promptSlot()
                    Column(Modifier.padding(horizontal = 3.dp)) { detailsSlot() }
                }
            } else if (morph == null) {
                // The desktop composer's panel (#4025): photos at its top, the message, one action row, one details row.
                Column(
                    Modifier
                        .fillMaxWidth()
                        .then(if (talkActive) Modifier else Modifier.composerPanel(clean).padding(horizontal = 6.dp, vertical = 4.dp))
                        .testTag("composer.card"),
                ) {
                    // While Talk runs the box is the Talk bar: the same composition below, so voice controls keep their state.
                    if (!talkActive) promptSlot()
                    // Message actions stay above the workspace controls.
                    if (!talkActive) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                        plusSlot()
                        leadingSlot()
                        trailingSlot()
                    }
                    detailsSlot()
                }
            } else {
                // The phone's one panel (ComposerMorph): the slim bar grows into it as p runs 0 to 1.
                MorphPanel(morph, Modifier.testTag("composer.card"), clean,
                    eyeShift = if (text.isEmpty()) 0f else minOf(2f, -1f + text.length * .12f),
                    greeting = { perch?.invoke() },
                    plus = { plusSlot() },
                    prompt = { Column { promptSlot() } },
                    row2 = { Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) { leadingSlot(); trailingSlot() } },
                    row3 = { Column { detailsSlot() } },
                )
            }
        }
        // New chat's keys ride on the keyboard (#2450): the composer's last row, so the IME padding puts it on the
        // keyboard's top edge. A chat's are in its panel, in the mode line's place.
        if (!oneRow && keysUp) {
            HorizontalDivider(color = p.line)
            Box(Modifier.fillMaxWidth().testTag("composer.keyboardBar").background(p.surface).padding(horizontal = 8.dp, vertical = 4.dp)) {
                MarkdownToolbar(draft, text, setText)
            }
        }
    }
}

private val ComposerSkillSaver = androidx.compose.runtime.saveable.listSaver<SkillSummary?, String>(
    save = { skill -> skill?.let { listOf(it.name, it.description, it.category, it.source) }.orEmpty() },
    restore = { if (it.size == 4) SkillSummary(it[0], it[1], it[2], it[3]) else null },
)

/** The `/` menu: the computer's reusable items matching what's typed after the slash. */
@Composable
private fun SkillList(skills: List<SkillSummary>, prompts: List<SavedPrompt>, onPickPrompt: (SavedPrompt) -> Unit, onPick: (SkillSummary) -> Unit) {
    val p = Nekko.palette
    val menuLabel = stringResource(R.string.chat_saved_prompts_and_skills)
    Column(
        Modifier
            .fillMaxWidth()
            .heightIn(max = 260.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(p.surface)
            .border(1.dp, p.line, RoundedCornerShape(12.dp))
            .verticalScroll(rememberScrollState())
            .semantics { contentDescription = menuLabel },
    ) {
        prompts.forEach { pr ->
            Column(Modifier.fillMaxWidth().clickable { onPickPrompt(pr) }.padding(horizontal = 12.dp, vertical = 8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("/${pr.name}", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = p.ink)
                    Text(stringResource(R.string.chat_saved_prompt), style = MaterialTheme.typography.labelSmall, color = p.inkFaint)
                }
                if (pr.body.isNotBlank()) {
                    Text(pr.body, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        skills.forEach { s ->
            Column(
                Modifier
                    .fillMaxWidth()
                    .clickable { onPick(s) }
                    .padding(horizontal = 12.dp, vertical = 8.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("/${s.name}", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = p.ink)
                    SkillMenu.sourceLabel(s.source).takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = p.inkFaint) }
                }
                if (s.description.isNotBlank()) {
                    Text(s.description, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

/** The armed skill, above the message box; ✕ disarms it. */
@Composable
internal fun SkillChip(label: String, icon: androidx.compose.ui.graphics.vector.ImageVector, clearLabel: String, onClear: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(p.accentSoft)
            .padding(start = 10.dp, end = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(icon, contentDescription = null, tint = p.accent, modifier = Modifier.size(16.dp))
        Text(label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = p.ink)
        IconButton(onClick = onClear, modifier = Modifier.size(36.dp)) {
            Icon(Icons.Filled.Close, contentDescription = clearLabel, tint = p.inkSoft, modifier = Modifier.size(16.dp))
        }
    }
}

/**
 * The prompts waiting for this run, oldest first (AN-29, the iPhone's
 * IO-22): **Edit** changes one before it runs (not a skill's, whose text is
 * its instructions), ✕ removes it. The computer refuses an edit once that
 * prompt started or the queue moved, and the queue is read again.
 */
@Composable
private fun QueueList(
    queued: List<String>,
    prompts: List<QueuedPrompt>,
    onEdit: (suspend (Int, String, String?) -> Unit)?,
    onInterrupt: (suspend (Int) -> Unit)?,
    onError: (String?) -> Unit,
) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var editing by remember { mutableStateOf<Int?>(null) }
    var draft by remember { mutableStateOf("") }
    fun run(work: suspend () -> Unit) {
        scope.launch {
            try {
                work()
                onError(null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e.message ?: resources.getString(R.string.chat_queue_change_failed))
            }
        }
    }
    fun act(index: Int, text: String?) {
        val q = prompts.getOrNull(index) ?: return
        val edit = onEdit ?: return
        run { edit(index, q.text, text) }
    }
    Text(
        if (queued.size == 1) stringResource(R.string.chat_queued_one) else stringResource(R.string.chat_queued_other, queued.size),
        style = MaterialTheme.typography.bodySmall,
        color = p.inkFaint,
    )
    queued.forEachIndexed { i, q ->
        val editable = prompts.getOrNull(i)?.editable == true && onEdit != null
        Row(Modifier.testTag("queue.row.$i"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(Icons.Filled.Schedule, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(14.dp))
            Text(q, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (editable) {
                TextButton(onClick = { draft = prompts[i].text; editing = i }, modifier = Modifier.heightIn(min = 36.dp)) { Text(stringResource(R.string.chat_edit)) }
            }
            if (onEdit != null && prompts.getOrNull(i) != null) {
                IconButton(onClick = { act(i, null) }, modifier = Modifier.size(36.dp)) {
                    Icon(Icons.Filled.Close, contentDescription = stringResource(R.string.chat_remove_queued), tint = p.inkSoft, modifier = Modifier.size(16.dp))
                }
            }
        }
        if (onInterrupt != null && prompts.getOrNull(i) != null) {
            TextButton(onClick = { run { onInterrupt(i) } }, modifier = Modifier.padding(start = 20.dp).heightIn(min = 36.dp).testTag("queue.interrupt.$i")) { Text(stringResource(R.string.chat_interrupt_send_now)) }
        }
    }
    editing?.let { i ->
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text(stringResource(R.string.chat_edit_queued)) },
            text = { OutlinedTextField(draft, { draft = it }, minLines = 2, maxLines = 8, modifier = Modifier.fillMaxWidth().testTag("queue.edit")) },
            confirmButton = {
                TextButton(onClick = { editing = null; act(i, draft) }, enabled = draft.isNotBlank()) { Text(stringResource(R.string.chat_save)) }
            },
            dismissButton = { TextButton(onClick = { editing = null }) { Text(stringResource(R.string.chat_cancel)) } },
        )
    }
}

/** Photos from the phone as the composer sees them; the chat screen builds it from the chat's [PhotoTray]. */
class AttachUi(
    val state: PhotoTray.State<ImageBitmap>,
    /** Opens the system photo picker (files and gallery; no storage permission). */
    val onPickFiles: () -> Unit,
    /** Opens the camera app for one shot; null when the phone has no camera app. */
    val onTakePhoto: (() -> Unit)?,
    val onRemove: (Long) -> Unit,
    val take: () -> List<PhotoTray.Photo<ImageBitmap>>,
    val restore: (List<PhotoTray.Photo<ImageBitmap>>) -> Unit,
    val clearError: () -> Unit,
    /** Videos going to the computer before the message (#2777). */
    val clips: com.nekko.android.chat.ClipTray.State = com.nekko.android.chat.ClipTray.State(),
    val onRemoveClip: (String) -> Unit = {},
    /** Pictures pasted from the clipboard (the long-press menu's Paste on a copied image): added like picked photos. */
    val onPasteImages: ((List<android.net.Uri>) -> Unit)? = null,
    /** A Voice chat: + attaches a recording or video (it goes to the computer like a clip), not photos. */
    val recordings: Boolean = false,
)

/**
 * The + menu's create rows, as on the desktop (CreateMenu.tsx): Agent, Photo, Video and Terminal. A row
 * whose callback is null is left out; [selected] marks the kind New chat is set to. The tags are the
 * rows' test tags, which differ between a chat and New chat.
 */
class CreateRows(
    val selected: NewChatKind? = null,
    val onAgent: (() -> Unit)? = null,
    val onPhoto: (() -> Unit)? = null,
    val onVideo: (() -> Unit)? = null,
    val onVoice: (() -> Unit)? = null,
    val onTerminal: (() -> Unit)? = null,
    val agentTag: String = "composer.newAgent",
    val photoTag: String = "composer.newPhoto",
    val videoTag: String = "composer.newVideo",
    val voiceTag: String = "composer.newVoice",
    val terminalTag: String = "composer.terminal",
) {
    val any: Boolean get() = onAgent != null || onPhoto != null || onVideo != null || onVoice != null || onTerminal != null

    /** The same rows, each one first running [close] (the menu goes away). */
    fun closing(close: () -> Unit): CreateRows = CreateRows(
        selected,
        onAgent?.let { go -> { close(); go() } },
        onPhoto?.let { go -> { close(); go() } },
        onVideo?.let { go -> { close(); go() } },
        onVoice?.let { go -> { close(); go() } },
        onTerminal?.let { go -> { close(); go() } },
        agentTag, photoTag, videoTag, voiceTag, terminalTag,
    )
}

/** The + in every composer, and in Agents' slim bar. */
internal val PLUS_SIZE = 28.dp

@Composable
private fun PlusButton(open: Boolean, onClick: () -> Unit) {
    val p = Nekko.palette
    // Larger than its neighbours and in the accent, on both phones (the iPhone's ComposerGlyph.plus).
    // It turns 45 degrees to an x while its menu is open: 200 ms out, 150 back (design v3, box motion).
    val turn by androidx.compose.animation.core.animateFloatAsState(if (open) 45f else 0f, androidx.compose.animation.core.tween(if (open) 200 else 150), label = "plusTurn")
    IconButton(onClick = onClick, modifier = Modifier.size(48.dp)) {
        Icon(painterResource(R.drawable.composer_plus), contentDescription = stringResource(R.string.chat_add), tint = p.accent, modifier = Modifier.size(PLUS_SIZE).graphicsLayer { rotationZ = turn })
    }
}

/** The + with only the create rows, for New chat's picture mode where there is no message box (#4030). */
@Composable
fun CreatePlus(create: CreateRows, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        PlusButton(open) { open = true }
        PlusMenu(open = open, onDismiss = { open = false }, create = create.closing { open = false }, onAddRepository = null, attach = null, onPicked = {})
    }
}

private enum class ReusableCategory(val label: Int) {
    PROMPTS(R.string.chat_saved_prompts_menu), SKILLS(R.string.chat_skills_menu),
}

/** The **+** menu: the create rows (Agent, Photo, Video, Terminal), then an image from the phone's files, a photo from the camera, formatting and the saved prompts. */
@Composable
private fun PlusMenu(
    open: Boolean,
    onDismiss: () -> Unit,
    create: CreateRows?,
    onAddRepository: (() -> Unit)?,
    attach: AttachUi?,
    onPicked: () -> Unit,
    photosFirst: Boolean = false,
    formatting: Boolean? = null,
    onFormatting: () -> Unit = {},
    prompts: List<SavedPrompt> = emptyList(),
    skills: List<SkillSummary> = emptyList(),
    onPrompt: (SavedPrompt) -> Unit = {},
    onSkill: (SkillSummary) -> Unit = {},
) {
    val p = Nekko.palette
    val full = attach != null && attach.state.room == 0
    var category by remember(open) { mutableStateOf<ReusableCategory?>(null) }
    val showing = category?.takeIf { if (it == ReusableCategory.SKILLS) skills.isNotEmpty() else prompts.isNotEmpty() }
    DropdownMenu(
        expanded = open,
        onDismissRequest = onDismiss,
        containerColor = p.surface,
        shape = RoundedCornerShape(14.dp),
    ) {
        if (showing != null) {
            val label = stringResource(showing.label)
            DropdownMenuItem(
                text = { Text(label, color = p.ink) },
                leadingIcon = { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null, tint = p.inkSoft) },
                onClick = { category = null },
                modifier = Modifier.testTag("composer.reusableBack"),
            )
            when (showing) {
                ReusableCategory.PROMPTS -> prompts.forEach { prompt ->
                    DropdownMenuItem(text = { Text("/${prompt.name}", color = p.ink) }, onClick = { onPrompt(prompt) })
                }
                ReusableCategory.SKILLS -> skills.forEach { skill ->
                    DropdownMenuItem(text = { Text("/${skill.name}", color = p.ink) }, onClick = { onSkill(skill) })
                }
            }
            return@DropdownMenu
        }
        @Composable
        fun row(label: String, icon: androidx.compose.ui.graphics.vector.ImageVector, kind: NewChatKind?, tag: String, go: (() -> Unit)?) {
            if (go == null) return
            val on = kind != null && create?.selected == kind
            DropdownMenuItem(
                text = { Text(label, color = if (on) p.accent else p.ink) },
                leadingIcon = { Icon(icon, contentDescription = null, tint = if (on) p.accent else p.inkSoft) },
                trailingIcon = if (on) ({ Icon(Icons.Filled.Check, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp)) }) else null,
                onClick = go,
                modifier = Modifier.semantics { selected = on }.testTag(tag),
            )
        }
        @Composable
        fun pickPhotos(photos: AttachUi) {
            val capped = full && !photos.recordings
            val hint: @Composable (() -> Unit)? = if (capped) {
                { Text(stringResource(R.string.chat_photos_max, PhotoTray.MAX_PHOTOS), style = MaterialTheme.typography.labelSmall, color = p.inkFaint) }
            } else null
            DropdownMenuItem(
                text = { Text(stringResource(if (photos.recordings) R.string.voicechat_attach else R.string.chat_image_from_files), color = if (capped) p.inkFaint else p.ink) },
                leadingIcon = { Icon(Icons.Filled.AttachFile, contentDescription = null, tint = if (capped) p.inkFaint else p.inkSoft) },
                trailingIcon = hint,
                modifier = Modifier.testTag("composer.pickPhotos"),
                enabled = !capped,
                onClick = { onPicked(); photos.onPickFiles() },
            )
        }
        // Start with the draft attachment, not the separate Photo chat, in the short IME popup.
        if (photosFirst && attach != null) {
            pickPhotos(attach)
            if (create?.any == true) HorizontalDivider(color = p.line)
        }
        if (create != null) {
            row(stringResource(R.string.chat_kind_agent), Icons.Filled.AddComment, NewChatKind.AGENT, create.agentTag, create.onAgent)
            row(stringResource(R.string.chat_kind_photo), Icons.Filled.PhotoCamera, NewChatKind.PHOTO, create.photoTag, create.onPhoto)
            row(stringResource(R.string.chat_kind_video), Icons.Filled.Videocam, NewChatKind.VIDEO, create.videoTag, create.onVideo)
            row(stringResource(R.string.voicechat_kind), Icons.Filled.RecordVoiceOver, NewChatKind.VOICE, create.voiceTag, create.onVoice)
            row(stringResource(R.string.chat_terminal), Icons.Filled.Terminal, null, create.terminalTag, create.onTerminal)
        }
        if (onAddRepository != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.repos_add), color = p.ink) },
                leadingIcon = { Icon(Icons.Outlined.AccountTree, contentDescription = null, tint = p.inkSoft) },
                onClick = onAddRepository,
                modifier = Modifier.testTag("composer.addRepository"),
            )
        }
        val created = create?.any == true || onAddRepository != null
        if (created && (attach != null || formatting != null)) HorizontalDivider(color = p.line)
        if (attach != null) {
            if (!photosFirst) pickPhotos(attach)
            attach.onTakePhoto?.let { take ->
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.chat_take_photo), color = if (full) p.inkFaint else p.ink) },
                    leadingIcon = { Icon(Icons.Filled.PhotoCamera, contentDescription = null, tint = if (full) p.inkFaint else p.inkSoft) },
                    enabled = !full,
                    onClick = { onPicked(); take() },
                )
            }
        }
        // *Aa*: show or hide the formatting toolbar, remembered (it was a button of its own in the action row).
        if (formatting != null) {
            DropdownMenuItem(
                text = { Text(stringResource(if (formatting) R.string.chat_hide_formatting else R.string.chat_show_formatting), color = if (formatting) p.accent else p.ink) },
                leadingIcon = { Icon(Icons.Filled.TextFormat, contentDescription = null, tint = if (formatting) p.accent else p.inkSoft) },
                onClick = onFormatting,
                modifier = Modifier.semantics { selected = formatting }.testTag("composer.formatting"),
            )
        }
        if (prompts.isNotEmpty() || skills.isNotEmpty()) {
            if (created || attach != null || formatting != null) HorizontalDivider(color = p.line)
            if (prompts.isNotEmpty()) row(stringResource(ReusableCategory.PROMPTS.label), Icons.Filled.Bookmark, null, "composer.savedPrompts") { category = ReusableCategory.PROMPTS }
            if (skills.isNotEmpty()) row(stringResource(ReusableCategory.SKILLS.label), Icons.Filled.Extension, null, "composer.skills") { category = ReusableCategory.SKILLS }
        }
    }
}

/** Thumbnails of the photos going with the next message; ✕ takes one out. */
@Composable
internal fun PhotoStrip(photos: List<PhotoTray.Photo<ImageBitmap>>, adding: Int, onRemove: (Long) -> Unit) {
    val p = Nekko.palette
    // A tap opens the photo full screen before it is sent (the iPhone's #1879): it is all on the phone already.
    var opened by remember { mutableStateOf<Int?>(null) }
    opened?.let { start ->
        val label = stringResource(R.string.chat_photo_n)
        PhotoViewer(photos.map { ViewerPhoto(it.dataUrl) }, start, label = { i -> label.format(i + 1) }, onDismiss = { opened = null })
    }
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        photos.forEachIndexed { i, photo ->
            val removeLabel = stringResource(R.string.chat_remove_photo, i + 1)
            Box(Modifier.size(64.dp)) {
                Image(
                    photo.preview,
                    contentDescription = stringResource(R.string.chat_photo_n, i + 1),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.size(64.dp).clip(RoundedCornerShape(10.dp)).border(1.dp, p.line, RoundedCornerShape(10.dp))
                        .clickable(role = androidx.compose.ui.semantics.Role.Image) { opened = i }.testTag("composer.photo.$i"),
                )
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .size(40.dp)
                        .clip(CircleShape)
                        .clickable { onRemove(photo.id) }
                        .semantics { contentDescription = removeLabel },
                    contentAlignment = Alignment.TopEnd,
                ) {
                    Box(Modifier.padding(3.dp).size(20.dp).clip(CircleShape).background(p.ink.copy(alpha = 0.72f)), contentAlignment = Alignment.Center) {
                        Icon(Icons.Filled.Close, contentDescription = null, tint = p.paper, modifier = Modifier.size(14.dp))
                    }
                }
            }
        }
        val addingLabel = stringResource(R.string.chat_adding_photo)
        repeat(adding) {
            Box(
                Modifier.size(64.dp).clip(RoundedCornerShape(10.dp)).background(p.surface2).semantics { contentDescription = addingLabel },
                contentAlignment = Alignment.Center,
            ) {
                CircularProgressIndicator(strokeWidth = 2.dp, color = p.accent, modifier = Modifier.size(20.dp))
            }
        }
    }
}

/**
 * Videos with the message (#2777): each goes to the computer as soon as it is picked, its
 * progress shown, then *Attached*. One still going or that failed can be removed; one attached
 * is already in the chat on the computer.
 */
@Composable
private fun ClipStrip(clips: List<com.nekko.android.chat.ClipTray.Clip>, onRemove: (String) -> Unit) {
    val p = Nekko.palette
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        clips.forEachIndexed { i, clip ->
            val status = when (clip.status) {
                com.nekko.android.chat.ClipTray.Status.SENDING -> stringResource(R.string.chat_clip_sending, (clip.progress * 100).toInt())
                com.nekko.android.chat.ClipTray.Status.ARRIVED -> stringResource(R.string.chat_clip_attached)
                com.nekko.android.chat.ClipTray.Status.FAILED -> clip.error ?: stringResource(R.string.chat_clip_failed)
            }
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(p.surface2).padding(start = 10.dp).heightIn(min = 48.dp).testTag("composer.clip.$i"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(Icons.Filled.Videocam, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
                Column(Modifier.weight(1f).padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(clip.name, style = MaterialTheme.typography.bodySmall, color = p.ink, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.MiddleEllipsis)
                    Text(status, style = MaterialTheme.typography.labelSmall, color = if (clip.status == com.nekko.android.chat.ClipTray.Status.FAILED) p.danger else p.inkSoft, modifier = Modifier.testTag("composer.clip.status"))
                    if (clip.status == com.nekko.android.chat.ClipTray.Status.SENDING) {
                        LinearProgressIndicator(progress = { clip.progress }, color = p.accent, trackColor = p.line, modifier = Modifier.fillMaxWidth().height(3.dp))
                    }
                }
                if (clip.status != com.nekko.android.chat.ClipTray.Status.ARRIVED) {
                    val removeLabel = stringResource(R.string.chat_remove_clip, clip.name)
                    IconButton(onClick = { onRemove(clip.id) }, modifier = Modifier.semantics { contentDescription = removeLabel }) {
                        Icon(Icons.Filled.Close, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(18.dp))
                    }
                } else {
                    Box(Modifier.size(12.dp))
                }
            }
        }
    }
}

/** The microphone as the composer sees it; the chat screen builds it from [DictationController]. */
class MicUi(
    val state: MicState,
    val error: String?,
    val computerName: String,
    /** Drop what is being dictated, nothing typed (a double tap turned it into Talk). */
    val onCancel: () -> Unit = {},
    /** Double tap: runs [start] (Talk) through the first-use sheet and the microphone permission. */
    val onTalk: ((start: () -> Unit) -> Unit)? = null,
    /** Tap: start, or stop and transcribe. The screen asks for the microphone permission first. */
    val onTap: (onText: (String) -> Unit) -> Unit,
)

@Composable
private fun RecordingBar(st: MicState.Recording) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.size(10.dp).clip(CircleShape).background(p.danger))
        Text(
            when {
                st.engine != Engine.COMPUTER -> stringResource(R.string.chat_listening)
                // Tap mode has no cap: just the time listened.
                st.continuous -> stringResource(R.string.chat_listening_clock, Dictation.elapsed(st.samples))
                else -> stringResource(R.string.chat_listening_clock, Dictation.clock(st.samples))
            },
            style = MaterialTheme.typography.bodySmall,
            color = p.ink,
        )
        // Five plum bars that follow the voice's level: they move only while it is heard (design v3, dictating).
        Row(Modifier.weight(1f).height(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            listOf(.55f, .85f, 1f, .75f, .5f).forEach { share ->
                Box(
                    Modifier.size(width = 3.dp, height = 16.dp)
                        .graphicsLayer { scaleY = (.2f + .8f * st.level * share).coerceIn(.2f, 1f) }
                        .background(p.accent, RoundedCornerShape(2.dp)),
                )
            }
        }
        // Earlier pauses' words on their way while listening goes on.
        Text(
            stringResource(if (st.transcribing > 0) R.string.chat_transcribing else R.string.chat_tap_when_done),
            style = MaterialTheme.typography.bodySmall,
            color = p.inkFaint,
            modifier = Modifier.testTag("chat.dictation.hint"),
        )
    }
}

/** Under the draft: each value Privacy Shield will replace, and what the model reads instead. */
@Composable
internal fun PrivacyMarksLine(marks: List<PrivacyMark>, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    val label = stringResource(R.string.chat_privacy_marks, marks.joinToString(", ") { it.value })
    val line = buildAnnotatedString {
        marks.take(3).forEachIndexed { i, m ->
            if (i > 0) append("  ·  ")
            withStyle(SpanStyle(color = p.ink)) { append(m.value) }
            withStyle(SpanStyle(color = p.inkFaint)) { append(" → ") }
            withStyle(SpanStyle(color = p.info, fontFamily = FontFamily.Monospace)) { append(m.token) }
        }
        if (marks.size > 3) withStyle(SpanStyle(color = p.inkSoft)) { append("  +${marks.size - 3}") }
    }
    Row(
        modifier.fillMaxWidth().testTag("composer.privacyMarks").clearAndSetSemantics { contentDescription = label },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(Icons.Outlined.Shield, contentDescription = null, tint = p.info, modifier = Modifier.size(14.dp))
        Text(line, style = MaterialTheme.typography.labelSmall, color = p.inkFaint, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}
