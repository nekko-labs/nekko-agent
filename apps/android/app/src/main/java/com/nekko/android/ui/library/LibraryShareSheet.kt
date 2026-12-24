package com.nekko.android.ui.library

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipDescription
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Business
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.ui.screens.BrowserSignIn
import com.nekko.android.ui.screens.CloudSignInFields
import com.nekko.android.ui.screens.rememberCloudSignIn
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.CloudShares
import com.nekko.protocol.CloudSync
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LiveFile
import com.nekko.protocol.ShareAccess
import com.nekko.protocol.ShareOrg
import com.nekko.protocol.SharePerson
import com.nekko.protocol.ShareRefusal
import com.nekko.protocol.ShareSheet
import com.nekko.protocol.ShareSheet.Face
import com.nekko.protocol.ShareSheet.Sent
import com.nekko.protocol.ShareSheet.Trouble
import com.nekko.protocol.ShareSuggestion
import com.nekko.protocol.SharedBlob
import com.nekko.protocol.SharedEdits
import com.nekko.protocol.SharedLink
import com.nekko.protocol.WsTransport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What sharing from Library and joining a shared file need (#5711). [scope] outlives the page, so closing it never stops a Send halfway. */
class LibrarySharing(
    val cloud: CloudSync,
    val shares: CloudShares,
    val scope: CoroutineScope,
    val browser: BrowserSignIn = BrowserSignIn(),
    /** Opens a share link again once its reader has joined, with the file when joining handed it over. */
    val reopen: (SharedLink, SharedBlob?) -> Unit = { _, _ -> },
    /** Reaches the live room of a shared file (#5722); without it nothing is edited together. */
    val live: WsTransport? = null,
    val liveTimes: LiveFile.Times = LiveFile.Times(),
)

/** What the file says once the sheet has closed: Invite sent, Link copied, No longer shared. */
internal class ShareDone(
    val text: String,
    val undo: (suspend () -> Boolean)? = null,
    /** Something to act on, so it stays up longer. */
    val stays: Boolean = undo != null,
    /** What it says once undone. */
    val undone: Int = R.string.library_share_shared_again,
)

/**
 * Share, for one Library file (#5711, design: nekko-designs/phone-library-tour-and-cards-design-v2.html): one sheet with a
 * few faces (sign in, the people on it, who can open it, stop sharing, and why it can't be shared). [ShareSheet] holds
 * the rules; this only draws them. [onSendCopy] hands the file itself to the system's share sheet.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LibraryShareSheet(sheet: ShareSheet, sharing: LibrarySharing, still: Boolean, onSendCopy: () -> Unit, onDismiss: () -> Unit, onDone: (ShareDone) -> Unit) {
    val p = Nekko.palette
    val v by sheet.view.collectAsStateWithLifecycle()
    val cloud by sharing.cloud.view.collectAsStateWithLifecycle()
    // Signing in, however it was done, goes on with the same file.
    LaunchedEffect(sheet, cloud.signedIn) { sharing.scope.launch { sheet.load() } }
    val at = remember(sheet) { SheetState(sheet, sharing) }
    ModalBottomSheet(
        onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = p.surface,
        modifier = Modifier.testTag("library.share.sheet"),
    ) {
        Column(
            Modifier.fillMaxWidth().animateContentSize(if (still) snap() else tween(200)).verticalScroll(rememberScrollState())
                .imePadding().padding(horizontal = 20.dp).padding(bottom = 16.dp),
        ) {
            val title = stringResource(R.string.library_share_title, sheet.entry.name)
            val close: () -> Unit = onDismiss
            when (val face = v.face) {
                Face.Loading -> {
                    Header(title, close)
                    Box(Modifier.fillMaxWidth().heightIn(min = 160.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.accent) }
                }
                Face.SignIn -> SignIn(sharing, close)
                Face.Plan -> {
                    val context = LocalContext.current
                    Header(title, close)
                    Line(stringResource(R.string.library_share_plan))
                    MainButton(stringResource(R.string.library_share_account), "library.share.account", color = p.surface2, ink = p.ink) { openUrl(context, "https://nekkoagent.com/account") }
                    QuietButton(stringResource(R.string.library_share_send_copy_instead), "library.share.copy-file", onClick = onSendCopy)
                }
                Face.Unavailable -> {
                    Header(title, close)
                    Line(stringResource(R.string.library_share_unavailable))
                    QuietButton(stringResource(R.string.library_share_send_copy_instead), "library.share.copy-file", onClick = onSendCopy)
                }
                is Face.Refused -> {
                    Header(title, close)
                    Line(stringResource(words(face.why)))
                    if (face.why != ShareRefusal.MISSING) QuietButton(stringResource(R.string.library_share_send_copy_instead), "library.share.copy-file", onClick = onSendCopy)
                }
                Face.Main -> Main(at, v, title, onSendCopy, close) { onDismiss(); onDone(it) }
                Face.Access -> Access(at, v, close)
                Face.Stop -> Stop(at, v, close) { onDismiss(); onDone(it) }
            }
        }
    }
}

/** What the sheet itself remembers while it is up. */
private class SheetState(val sheet: ShareSheet, val sharing: LibrarySharing) {
    /** Which button is working, so only it spins. */
    var working by mutableStateOf("")
    var removed by mutableStateOf<Pair<SharePerson, suspend () -> Boolean>?>(null)

    fun launch(name: String = "", work: suspend () -> Unit) {
        sharing.scope.launch {
            working = name
            try { work() } finally { working = "" }
        }
    }
}

private fun openUrl(context: Context, url: String) {
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    } catch (_: ActivityNotFoundException) { /* no browser */ }
}

// ---- Pieces ----

@Composable
private fun Header(title: String, onClose: () -> Unit, onBack: (() -> Unit)? = null) {
    val p = Nekko.palette
    Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) IconButton(onBack, Modifier.offset(x = (-12).dp).testTag("library.share.back")) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.library_share_back), tint = p.inkSoft)
        }
        Text(
            title, style = MaterialTheme.typography.titleLarge, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).semantics { heading() }.testTag("library.share.title"),
        )
        IconButton(onClose, Modifier.offset(x = 12.dp).testTag("library.share.close")) {
            Icon(Icons.Filled.Close, contentDescription = stringResource(R.string.library_share_close), tint = p.inkSoft)
        }
    }
}

@Composable
private fun Line(text: String) = Text(text, style = MaterialTheme.typography.bodyLarge, color = Nekko.palette.inkSoft, modifier = Modifier.padding(bottom = 12.dp))

/** The one main button: a spinner while it works. */
@Composable
internal fun MainButton(
    text: String, tag: String, busy: Boolean = false, enabled: Boolean = true, color: Color = Nekko.palette.accent, ink: Color = Nekko.palette.accentInk, onClick: () -> Unit,
) = Button(
    onClick, Modifier.fillMaxWidth().heightIn(min = 52.dp).testTag(tag), enabled = enabled && !busy, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
    colors = ButtonDefaults.buttonColors(
        containerColor = color, contentColor = ink,
        // Working keeps its colour, so the spinner reads; only what can't be pressed yet goes faint.
        disabledContainerColor = if (busy) color else color.copy(alpha = 0.45f), disabledContentColor = if (busy) ink else ink.copy(alpha = 0.6f),
    ),
) {
    if (busy) CircularProgressIndicator(Modifier.size(24.dp), color = ink, strokeWidth = 2.5.dp)
    else Text(text, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
}

/** A quiet button under the main one. */
@Composable
internal fun QuietButton(text: String, tag: String, enabled: Boolean = true, color: Color = Nekko.palette.accent, onClick: () -> Unit) =
    TextButton(onClick, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(tag), enabled = enabled) { Text(text, style = MaterialTheme.typography.bodyLarge, color = color, textAlign = TextAlign.Center) }

/** The rounded field Share and joining type in. */
@Composable
internal fun ShareField(
    value: String, onValue: (String) -> Unit, placeholder: String, tag: String, modifier: Modifier = Modifier,
    keyboard: KeyboardType = KeyboardType.Email, action: ImeAction = ImeAction.Done, enabled: Boolean = true, label: String = placeholder, onAction: () -> Unit,
) {
    val p = Nekko.palette
    TextField(
        value, onValue, modifier.fillMaxWidth().semantics { contentDescription = label }.testTag(tag), enabled = enabled, singleLine = true,
        placeholder = { Text(placeholder, color = p.inkFaint) }, shape = RoundedCornerShape(12.dp),
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = keyboard, imeAction = action),
        keyboardActions = KeyboardActions { onAction() },
        colors = TextFieldDefaults.colors(
            focusedContainerColor = p.surface2, unfocusedContainerColor = p.surface2, disabledContainerColor = p.surface2,
            unfocusedIndicatorColor = Color.Transparent, disabledIndicatorColor = Color.Transparent, focusedIndicatorColor = p.accent,
        ),
    )
}

private fun words(why: ShareRefusal) = when (why) {
    ShareRefusal.KIND -> R.string.library_share_refused_kind
    ShareRefusal.TOO_LARGE -> R.string.library_share_refused_large
    ShareRefusal.PICTURE_TOO_LARGE -> R.string.library_share_refused_picture
    ShareRefusal.MISSING -> R.string.library_share_refused_missing
}

@Composable
private fun SignIn(sharing: LibrarySharing, onClose: () -> Unit) {
    val state = rememberCloudSignIn(sharing.cloud, sharing.browser)
    Header(stringResource(if (state.sent) R.string.cloud_check_email else R.string.library_share_sign_in), onClose)
    Line(if (state.sent) stringResource(R.string.cloud_code_sent, state.email.trim()) else stringResource(R.string.library_share_sign_in_line))
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) { CloudSignInFields(state) }
}

// ---- The people on it ----

@Composable
private fun ColumnScope.Main(at: SheetState, v: ShareSheet.View, title: String, onSendCopy: () -> Unit, onClose: () -> Unit, onDone: (ShareDone) -> Unit) {
    val p = Nekko.palette
    val sheet = at.sheet
    val focus = LocalFocusManager.current
    val res = LocalResources.current
    val clipboard = LocalClipboard.current
    Header(title, onClose)
    PeopleField(sheet)
    PersonRow(stringResource(R.string.library_share_you), null, Modifier.semantics(mergeDescendants = true) {}, face = { ShareFace(SharePerson(v.email ?: "?", opened = true)) }) {
        Text(stringResource(R.string.library_share_owner), style = MaterialTheme.typography.bodyMedium, color = p.inkFaint)
    }
    v.people.forEach { person -> Person(at, v, person) }
    at.removed?.let { (person, undo) ->
        Row(
            Modifier.fillMaxWidth().padding(vertical = 4.dp).clip(RoundedCornerShape(12.dp)).background(p.surface2).padding(start = 16.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                stringResource(R.string.library_share_removed, person.displayName), style = MaterialTheme.typography.bodyMedium, color = p.ink,
                modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }.testTag("library.share.removed"),
            )
            TextButton({ at.launch { if (undo()) at.removed = null } }, Modifier.heightIn(min = 48.dp).testTag("library.share.undo"), enabled = !v.busy) {
                Text(stringResource(R.string.library_share_undo), color = p.accent)
            }
        }
    }
    AccessRow(v.access, v.org, v.linkRole, Modifier.clickable(enabled = !v.busy, role = Role.Button) { focus.clearFocus(); sheet.show(Face.Access) }.testTag("library.share.access")) {
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint)
    }

    val fresh = v.freshPeople
    val copyLink = {
        focus.clearFocus()
        at.launch("link") {
            val link = sheet.link() ?: return@launch
            clipboard.setClipEntry(ClipEntry(linkClip(link)))
            onDone(ShareDone(res.getString(if (sheet.view.value.access == ShareAccess.PEOPLE) R.string.library_share_copied_people else R.string.library_share_copied)))
        }
    }
    Box(Modifier.padding(top = 12.dp)) {
        if (fresh.isEmpty()) MainButton(stringResource(R.string.library_share_copy), "library.share.link", busy = at.working == "link", enabled = !v.busy, onClick = copyLink)
        else {
            val label = when {
                v.sendFailed -> stringResource(R.string.library_share_again)
                fresh.size == 1 -> stringResource(R.string.library_share_send)
                else -> stringResource(R.string.library_share_send_many, fresh.size)
            }
            MainButton(label, "library.share.send", busy = at.working == "send", enabled = !v.busy) {
                focus.clearFocus()
                at.launch("send") {
                    when (val sent = sheet.send()) {
                        null -> Unit
                        is Sent.Invited -> onDone(ShareDone(
                            if (sent.people.size == 1) res.getString(R.string.library_share_sent, sent.people[0].displayName) else res.getString(R.string.library_share_sent_many, sent.people.size),
                        ))
                        is Sent.Unsent -> onDone(ShareDone(res.getString(R.string.library_share_unsent), stays = true))
                        is Sent.Shared -> onDone(ShareDone(
                            if (sent.people.size == 1) res.getString(R.string.library_share_can_open, sent.people[0].displayName) else res.getString(R.string.library_share_can_open_many, sent.people.size),
                        ))
                    }
                }
            }
        }
    }
    if (fresh.isNotEmpty()) QuietButton(stringResource(R.string.library_share_copy), "library.share.link", enabled = !v.busy, onClick = copyLink)
    else if (v.shared) QuietButton(stringResource(R.string.library_share_stop), "library.share.stop", enabled = !v.busy, color = p.danger) { sheet.show(Face.Stop) }
    QuietButton(stringResource(R.string.library_share_send_copy), "library.share.copy-file", onClick = onSendCopy)
    // The promise under the buttons, or in its place what went wrong.
    val trouble = v.trouble
    if (trouble != null) TroubleLine(trouble, v.sendFailed)
    else Row(Modifier.fillMaxWidth().padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally)) {
        Icon(Icons.Outlined.Lock, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(14.dp))
        Text(stringResource(R.string.library_share_sealed), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
    }
}

/** The link holds the file's key, so Android's clipboard preview keeps it covered. */
private fun linkClip(link: String) = ClipData.newPlainText("Link", link).apply {
    if (Build.VERSION.SDK_INT >= 33) description.extras = PersistableBundle().apply { putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true) }
}

/** Add people by name or email: who to offer, then a hint when there is nobody. */
@Composable
private fun PeopleField(sheet: ShareSheet) {
    val p = Nekko.palette
    var typed by remember { mutableStateOf("") }
    // Who to offer, and the text they answer, so a hint never speaks of half-typed text.
    var hits by remember { mutableStateOf<Pair<String, List<ShareSuggestion>>>("" to emptyList()) }
    LaunchedEffect(typed) {
        val q = typed.trim()
        if (q.isNotEmpty()) delay(150)
        hits = q to sheet.suggestions(q)
    }
    val add = { s: ShareSuggestion -> sheet.add(s); typed = ""; hits = "" to emptyList() }
    ShareField(typed, { typed = it }, stringResource(R.string.library_share_field), "library.share.field") { hits.second.firstOrNull()?.let(add) }
    hits.second.take(4).forEach { s ->
        val known = !s.name.isNullOrBlank()
        PersonRow(
            if (known) s.name.orEmpty() else stringResource(R.string.library_share_invite, s.email), if (known) s.email else stringResource(R.string.library_share_invite_line),
            Modifier.clickable(role = Role.Button) { add(s) }.testTag("library.share.suggestion"), face = { ShareFace(SharePerson(s.email, s.name, opened = true)) },
        ) {}
    }
    val (asked, found) = hits
    if (found.isEmpty() && asked.isNotEmpty()) Text(
        stringResource(
            when {
                // A whole address with nothing to offer is one that is already here.
                ShareSheet.isEmail(asked) -> R.string.library_share_hint_on
                '@' in asked -> R.string.library_share_hint_typing
                else -> R.string.library_share_hint_nobody
            },
        ),
        style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.padding(top = 12.dp).testTag("library.share.hint"),
    )
}

@Composable
private fun Person(at: SheetState, v: ShareSheet.View, person: SharePerson) {
    val p = Nekko.palette
    val new = person.email in v.fresh
    val role = stringResource(if (person.role == "editor") R.string.library_share_can_edit else R.string.library_share_can_view)
    var menu by remember { mutableStateOf(false) }
    PersonRow(
        person.displayName, stringResource(if (new) R.string.library_share_gets_invite else if (person.opened) R.string.library_share_opened else R.string.library_share_not_opened),
        Modifier.testTag("library.share.person"), face = { ShareFace(person, faint = !new && !person.opened) },
    ) {
        Box {
            TextButton({ menu = true }, Modifier.heightIn(min = 48.dp).testTag("library.share.role"), enabled = !v.busy, contentPadding = PaddingValues(start = 8.dp)) {
                Text(role, style = MaterialTheme.typography.labelLarge, color = p.accent)
                Icon(Icons.Filled.KeyboardArrowDown, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp))
            }
            DropdownMenu(menu, { menu = false }, containerColor = p.surface2, shape = RoundedCornerShape(12.dp)) {
                // Can edit is for text only: a picture is replaced whole, and a design changes by a new version.
                (if (at.sheet.editable) listOf(SharedEdits.VIEWER, SharedEdits.EDITOR) else listOf(person.role)).forEach { r ->
                    DropdownMenuItem(
                        { Text(stringResource(if (r == SharedEdits.EDITOR) R.string.library_share_can_edit else R.string.library_share_can_view)) },
                        { menu = false; if (r != person.role) at.launch { at.sheet.setRole(person, r) } }, Modifier.testTag("library.share.role.$r"),
                        trailingIcon = { if (r == person.role) Icon(Icons.Filled.Check, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp)) },
                    )
                }
                DropdownMenuItem(
                    { Text(stringResource(R.string.library_share_remove), color = p.danger) },
                    { menu = false; at.launch { at.sheet.remove(person)?.let { at.removed = person to it } } }, Modifier.testTag("library.share.remove"),
                )
            }
        }
    }
}

@Composable
private fun AccessRow(access: ShareAccess, org: ShareOrg?, linkRole: String, modifier: Modifier, trailing: @Composable () -> Unit) {
    val name = org?.name.orEmpty()
    val (icon: ImageVector, title, detail) = when (access) {
        ShareAccess.PEOPLE -> Triple(Icons.Outlined.Lock, stringResource(R.string.library_share_only_people), stringResource(R.string.library_share_only_people_line))
        ShareAccess.ORG -> Triple(Icons.Outlined.Business, stringResource(R.string.library_share_org, name), stringResource(R.string.library_share_org_line, name))
        ShareAccess.LINK -> Triple(Icons.Outlined.Language, stringResource(R.string.library_share_link), stringResource(if (linkRole == SharedEdits.EDITOR) R.string.library_share_link_edit_line else R.string.library_share_link_line))
    }
    PersonRow(title, detail, modifier, face = { Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) { Icon(icon, contentDescription = null, tint = Nekko.palette.inkSoft) } }) { trailing() }
}

@Composable
private fun TroubleLine(trouble: Trouble, sendFailed: Boolean) = Text(
    when (trouble) {
        Trouble.Offline -> stringResource(if (sendFailed) R.string.library_share_nothing_sent else R.string.library_share_offline)
        Trouble.NoAnswer -> stringResource(R.string.library_share_no_answer)
        Trouble.Full -> stringResource(R.string.library_share_full)
        Trouble.Stopped -> stringResource(R.string.library_share_stopped)
        is Trouble.Said -> trouble.text
    },
    style = MaterialTheme.typography.bodyMedium, color = Nekko.palette.danger, textAlign = TextAlign.Center,
    modifier = Modifier.fillMaxWidth().padding(top = 4.dp).semantics { liveRegion = LiveRegionMode.Assertive }.testTag("library.share.trouble"),
)

// ---- Who can open it ----

@Composable
private fun ColumnScope.Access(at: SheetState, v: ShareSheet.View, onClose: () -> Unit) {
    // The choice, until Done.
    var choice by remember { mutableStateOf(v.access to v.orgId.takeIf { v.access == ShareAccess.ORG }) }
    Header(stringResource(R.string.library_share_who), onClose) { at.sheet.show(Face.Main) }
    var role by remember { mutableStateOf(v.linkRole) }
    val options = listOf(ShareAccess.PEOPLE to null) + v.orgs.map { ShareAccess.ORG to it } + (ShareAccess.LINK to null)
    options.forEach { (access, org) ->
        val on = choice == (access to org?.id)
        AccessRow(access, org, role, Modifier.selectable(on, role = Role.RadioButton) { choice = access to org?.id }.testTag("library.share.access.${access.wire}")) {
            if (on) Icon(Icons.Filled.Check, contentDescription = null, tint = Nekko.palette.accent)
        }
    }
    // People you add each have their own.
    if (choice.first != ShareAccess.PEOPLE && at.sheet.editable) Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.library_share_they_can), style = MaterialTheme.typography.bodyLarge, color = Nekko.palette.ink, modifier = Modifier.weight(1f))
        SingleChoiceSegmentedButtonRow {
            listOf(SharedEdits.VIEWER to R.string.library_share_view, SharedEdits.EDITOR to R.string.library_share_edit).forEachIndexed { i, (r, label) ->
                SegmentedButton(
                    role == r, { role = r }, SegmentedButtonDefaults.itemShape(i, 2), Modifier.heightIn(min = 48.dp).testTag("library.share.they.$r"),
                    colors = SegmentedButtonDefaults.colors(activeContainerColor = Nekko.palette.accentSoft, activeContentColor = Nekko.palette.ink, inactiveContainerColor = Color.Transparent, inactiveContentColor = Nekko.palette.inkSoft),
                ) { Text(stringResource(label)) }
            }
        }
    }
    Box(Modifier.padding(top = 12.dp)) {
        MainButton(stringResource(R.string.library_share_done), "library.share.access.done", busy = at.working == "access", enabled = !v.busy) {
            at.launch("access") { at.sheet.setAccess(choice.first, choice.second, if (choice.first == ShareAccess.PEOPLE) SharedEdits.VIEWER else role) }
        }
    }
    v.trouble?.let { TroubleLine(it, sendFailed = false) }
}

// ---- Stop sharing ----

@Composable
private fun ColumnScope.Stop(at: SheetState, v: ShareSheet.View, onClose: () -> Unit, onDone: (ShareDone) -> Unit) {
    val p = Nekko.palette
    val res = LocalResources.current
    Header(stringResource(R.string.library_share_stop_title), onClose)
    Line(v.people.singleOrNull()?.let { stringResource(R.string.library_share_stop_one, it.displayName) } ?: stringResource(R.string.library_share_stop_all))
    MainButton(stringResource(R.string.library_share_stop), "library.share.stop.confirm", busy = at.working == "stop", enabled = !v.busy, color = p.danger, ink = p.paper) {
        at.launch("stop") { at.sheet.stop()?.let { onDone(ShareDone(res.getString(R.string.library_share_no_longer), undo = it)) } }
    }
    QuietButton(stringResource(R.string.library_share_keep), "library.share.keep", enabled = !v.busy) { at.sheet.show(Face.Main) }
    v.trouble?.let { TroubleLine(it, sendFailed = false) }
}

// ---- Faces ----

/** Fixed colours, all light enough for the same dark letter. */
internal val FACES = listOf(0xFFE0A44A, 0xFF7CC4A0, 0xFF8FB4F0, 0xFFD49CC8, 0xFFEF9A8A, 0xFF9FC9D9).map(::Color)

/** Someone's initial on their own colour; faint and outlined until they open the file. */
@Composable
private fun ShareFace(person: SharePerson, faint: Boolean = false, size: Int = 32) {
    val p = Nekko.palette
    // The circle is drawn at a fixed size, so its letter is too, at any font size.
    val letter = with(LocalDensity.current) { (size * 0.44f).dp.toSp() }
    val color = FACES[person.email.sumOf { it.code } % FACES.size]
    Box(
        Modifier.size(size.dp).clip(CircleShape).background(if (faint) p.surface2 else color).then(if (faint) Modifier.border(1.5.dp, color, CircleShape) else Modifier)
            .clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) { Text(person.initial, fontSize = letter, lineHeight = letter, fontWeight = FontWeight.SemiBold, color = if (faint) p.inkSoft else Color(0xFF17171D)) }
}

/** Up to three faces of the people a file is shared with, on its card and beside its Share button. */
@Composable
internal fun ShareFaces(people: List<SharePerson>, ring: Color, modifier: Modifier = Modifier) {
    if (people.isNotEmpty()) Row(modifier.testTag("library.faces"), horizontalArrangement = Arrangement.spacedBy((-8).dp)) {
        people.take(3).forEach { Box(Modifier.background(ring, CircleShape).padding(2.dp)) { ShareFace(it, faint = !it.opened, size = 26) } }
    }
}

// ---- What Share did ----

/** The line that rises over the file's foot, for [ShareDone]; one with Undo stays longer, since it is the only way back on this page. */
@Composable
internal fun ShareDoneToast(done: ShareDone, sharing: LibrarySharing, modifier: Modifier = Modifier, onNext: (ShareDone?) -> Unit) {
    val p = Nekko.palette
    val res = LocalResources.current
    var working by remember(done) { mutableStateOf(false) }
    LaunchedEffect(done, working) {
        if (working) return@LaunchedEffect
        delay(if (done.stays) 8_000 else 4_000)
        onNext(null)
    }
    Row(
        modifier.fillMaxWidth().shadow(6.dp, RoundedCornerShape(12.dp)).background(p.surface2).padding(start = 16.dp, end = 4.dp).heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            done.text, style = MaterialTheme.typography.bodyMedium, color = p.ink,
            modifier = Modifier.weight(1f).padding(vertical = 14.dp).padding(end = 12.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("library.toast"),
        )
        done.undo?.let { undo ->
            TextButton({
                working = true
                sharing.scope.launch {
                    onNext(if (undo()) ShareDone(res.getString(done.undone)) else ShareDone(res.getString(R.string.library_share_offline), undo = undo, undone = done.undone))
                }
            }, Modifier.heightIn(min = 48.dp).testTag("library.toast.undo"), enabled = !working) { Text(stringResource(R.string.library_share_undo), color = p.accent) }
        }
    }
}
