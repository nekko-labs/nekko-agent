package com.nekko.android.ui.library

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.ui.components.PixelCat
import com.nekko.android.ui.screens.openWeb
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.SharedJoin
import com.nekko.protocol.SharedJoin.Step
import com.nekko.protocol.SharedOpening
import com.nekko.protocol.SharedProblem

/**
 * Joining a shared file on the card over Library (#5711): the invited address, its emailed code, then an account or just
 * the file ([SharedJoin] holds the rules). Once they can open it, the card goes back to its three steps on the same link.
 */
@Composable
internal fun JoinCard(opening: SharedOpening, sharing: LibrarySharing, onClose: () -> Unit) {
    val p = Nekko.palette
    val context = LocalContext.current
    val link = opening.link
    val join = remember(link, opening.problem) { SharedJoin(link, sharing.cloud, sharing.scope) { file -> sharing.reopen(link.copy(ticket = null), file) } }
    val v by join.view.collectAsStateWithLifecycle()
    // This account can't open it, and they haven't asked to use another address yet.
    var refused by remember(join) { mutableStateOf(opening.problem == SharedProblem.DENIED) }
    val web = @Composable { QuietButton(stringResource(R.string.library_shared_web), "library.sharedLoader.web") { openWeb(context, link.web); onClose() } }
    val close = @Composable { QuietButton(stringResource(R.string.library_shared_close), "library.sharedLoader.close", color = p.inkSoft, onClick = onClose) }
    val error = @Composable {
        v.error?.let {
            Text(
                it.ifEmpty { stringResource(R.string.library_share_offline) }, style = MaterialTheme.typography.bodyMedium, color = p.danger,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive }.testTag("library.join.error"),
            )
        }
    }
    when {
        refused -> {
            Heading("denied", stringResource(R.string.library_shared_problem_denied), stringResource(R.string.library_join_denied))
            MainButton(stringResource(R.string.library_join_another), "library.join.another") { refused = false }
            web(); close()
        }
        v.step == Step.EMAIL -> {
            Heading("sign_in", stringResource(R.string.library_shared_problem_sign_in), stringResource(if (opening.access == "link") R.string.library_join_link else R.string.library_join_address))
            ShareField(v.email, join::email, "you@example.com", "library.join.email", action = ImeAction.Send, label = stringResource(R.string.cloud_email)) { join.sendCode() }
            error()
            MainButton(stringResource(R.string.cloud_send_code), "library.join.send", busy = v.busy, enabled = v.canSend) { join.sendCode() }
            web(); close()
        }
        v.step == Step.CODE -> {
            Heading("code", stringResource(R.string.cloud_check_email), stringResource(R.string.cloud_code_sent, v.email.trim()))
            val focus = remember { FocusRequester() }
            LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
            ShareField(v.code, join::code, "123456", "library.join.code.field", Modifier.focusRequester(focus), KeyboardType.NumberPassword, enabled = !v.busy, label = stringResource(R.string.cloud_code_label)) {}
            error()
            val signingIn = stringResource(R.string.cloud_signing_in)
            if (v.busy) Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).semantics { contentDescription = signingIn }, contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(24.dp), color = p.accent) }
            else QuietButton(stringResource(R.string.cloud_different_email), "library.join.another", onClick = join::useAnother)
            close()
        }
        v.step == Step.CHOOSE -> {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    KittFace(Modifier.size(72.dp))
                    PixelCat(Modifier.size(72.dp), happy = true)
                }
                Heading("choose", stringResource(R.string.library_join_invited), stringResource(R.string.library_join_invited_line), TextAlign.Center)
            }
            MainButton(stringResource(R.string.library_join_create), "library.join.create", busy = v.busy) { join.choose(account = true) }
            Text(
                withLinks(stringResource(R.string.library_join_terms)), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("library.join.terms"),
            )
            QuietButton(stringResource(R.string.library_join_just_open), "library.join.guest", enabled = !v.busy) { join.choose(account = false) }
            error()
        }
        v.step == Step.WRONG -> {
            Heading("wrong", stringResource(R.string.library_join_wrong), stringResource(R.string.library_join_wrong_line))
            MainButton(stringResource(R.string.library_join_another), "library.join.another", onClick = join::useAnother)
            web(); close()
        }
        else -> {
            Heading("gone", stringResource(R.string.library_shared_problem_gone), stringResource(R.string.library_shared_problem_gone_body))
            MainButton(stringResource(R.string.library_join_back), "library.sharedLoader.close", color = p.surface2, ink = p.ink, onClick = onClose)
        }
    }
}

@Composable
private fun Heading(id: String, title: String, text: String, align: TextAlign = TextAlign.Start) {
    val p = Nekko.palette
    // TalkBack says where the card is now, at every step.
    Text(
        title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Medium, color = p.ink, textAlign = align,
        modifier = Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite }.testTag("library.join.$id"),
    )
    Text(text, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, textAlign = align, modifier = Modifier.padding(bottom = 8.dp))
}

private val LINK = Regex("""\[([^\]]+)]\((https://[^)]+)\)""")

/** [text] with its `[words](https://…)` as links. */
@Composable
private fun withLinks(text: String): AnnotatedString {
    val style = TextLinkStyles(SpanStyle(color = Nekko.palette.accent))
    return buildAnnotatedString {
        var at = 0
        for (m in LINK.findAll(text)) {
            append(text, at, m.range.first)
            withLink(LinkAnnotation.Url(m.groupValues[2], style)) { append(m.groupValues[1]) }
            at = m.range.last + 1
        }
        append(text, at, text.length)
    }
}
