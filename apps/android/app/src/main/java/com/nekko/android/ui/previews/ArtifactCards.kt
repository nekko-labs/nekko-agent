package com.nekko.android.ui.previews

import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.BrokenImage
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.invisibleToUser
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.NekkoApp
import com.nekko.android.R
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.previews.ChatLibrary
import com.nekko.android.previews.ChatPreviews
import com.nekko.android.previews.LocalOpenInLibrary
import com.nekko.android.previews.PreviewSource
import com.nekko.android.previews.PreviewWeb
import com.nekko.android.previews.PreviewWebState
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ArtifactKind
import com.nekko.protocol.ChatPreviewLink
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.PreviewUrls
import com.nekko.protocol.RelayException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// The cards under a reply (#5181, the desktop's ChatArtifacts, #4639): one per file or loopback page the reply names,
// right after the paragraph or list that first names it, once the reply has stopped streaming. A page, design or image
// shows its picture above the title and filename; any other file a kind badge; a dev server on the computer a Live
// preview. A tap anywhere opens the isolated preview viewer; a file the phone's Library holds also offers Open in
// Library (a design: Open in Library, then Open). Nothing is read until a card is on screen, and a synced Library
// thumbnail needs no read at all.

/** The chat's previews with its folder and Library filled in (the screen's own [ChatViewModel.previews] knows neither). */
@Composable
fun rememberChatPreviews(vm: ChatViewModel, folder: String?, computerId: String?, computerName: String?): ChatPreviews {
    val app = androidx.compose.ui.platform.LocalContext.current.applicationContext as? NekkoApp
    val openLibrary = LocalOpenInLibrary.current
    val view = app?.cloud?.view?.collectAsStateWithLifecycle()?.value
    val entries = view?.library.orEmpty()
    return remember(vm.previews, folder, entries, computerId, computerName, openLibrary) {
        val library = if (app != null && openLibrary != null && entries.isNotEmpty()) {
            ChatLibrary(entries, computerId, computerName, { app.libraryFiles.thumbBytes(it.key) }, { openLibrary(it.key) })
        } else null
        vm.previews.with(folder, library)
    }
}

/** The cards of one block, a gap above each; a named file's card appears only once its file is known to exist. */
@Composable
fun ArtifactCards(links: List<ChatPreviewLink>, previews: ChatPreviews) {
    Column(Modifier.widthIn(max = 440.dp).fillMaxWidth()) {
        for (link in links) androidx.compose.runtime.key(link.id) { ArtifactCard(link, previews) }
    }
}

private fun ChatPreviewLink.showsPicture() = isWeb || kind == ArtifactKind.IMAGE

@Composable
private fun ArtifactCard(link: ChatPreviewLink, previews: ChatPreviews) {
    val path = (link.target as? ChatPreviewLink.Target.Artifact)?.path
    val entry = if (path != null) previews.library?.find(path) else null
    // Named is not made: a file the reply only names counts once Library holds it or its picture was read.
    var found by remember(link.id) { mutableStateOf(false) }
    var missing by remember(link.id) { mutableStateOf(false) }
    val picture = link.showsPicture()
    val visible = !link.named || entry != null || (found && !missing)
    if (!visible && (!picture || missing)) return
    val p = Nekko.palette
    val shape = RoundedCornerShape(16.dp)
    val kind = stringResource(kindName(link))
    val description = if (link.isLoopback) stringResource(R.string.chat_artifact_live_description, stringResource(R.string.chat_artifact_live), link.detail)
    else stringResource(R.string.chat_artifact_card_description, link.title, kind, link.detail)
    val open = stringResource(R.string.chat_artifact_open)
    val openInLibrary = stringResource(R.string.chat_artifact_open_in_library)
    // A hidden card still draws (at no height) so that its picture can be read and prove the file is there.
    Column(
        (if (visible) Modifier.padding(top = 8.dp, bottom = 4.dp, start = 2.dp, end = 2.dp).shadow(3.dp, shape) else Modifier.fillMaxWidth().height(0.dp).clipToBounds())
            .clip(shape).background(p.surface).testTag("preview.card"),
    ) {
        Column(
            Modifier.clickable(role = Role.Button) { previews.open(link) }
                .semantics(mergeDescendants = true) { contentDescription = description },
        ) {
            if (picture) Thumbnail(link, previews, entry, onFound = { found = true }, onMissing = { missing = true })
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (!picture && !link.isLoopback) {
                    Text(
                        link.detail.substringAfterLast('.', "file").uppercase(),
                        style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, color = p.inkSoft,
                        modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(p.surface2).padding(horizontal = 8.dp, vertical = 6.dp),
                    )
                }
                if (link.isLoopback) {
                    Icon(Icons.Outlined.Language, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
                }
                Column(Modifier.weight(1f)) {
                    if (link.isLoopback) {
                        Text(stringResource(R.string.chat_artifact_live), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = p.ink, maxLines = 1)
                        Text(link.detail, style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    } else {
                        Text(link.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = p.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(link.detail, style = MaterialTheme.typography.labelSmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                    }
                }
                Icon(painterResource(R.drawable.gf_arrow_up_right), contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(16.dp))
            }
        }
        val library = previews.library
        if (entry != null && library != null) {
            Row(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CardAction(openInLibrary, "preview.card.library") { library.open(entry) }
                if (entry.kind == "design") CardAction(open, "preview.card.open") { previews.open(link) }
            }
        }
    }
}

@Composable
private fun CardAction(label: String, tag: String, onClick: () -> Unit) {
    val p = Nekko.palette
    Box(
        Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(8.dp)).background(p.surface2)
            .clickable(role = Role.Button, onClick = onClick).padding(horizontal = 12.dp).testTag(tag),
        contentAlignment = Alignment.Center,
    ) { Text(label, style = MaterialTheme.typography.labelLarge, color = p.ink) }
}

private fun kindName(link: ChatPreviewLink): Int = when {
    link.isLoopback -> R.string.chat_artifact_live
    link.kind == ArtifactKind.IMAGE -> R.string.chat_artifact_kind_image
    link.kind?.isWeb == true -> R.string.chat_artifact_kind_page
    link.kind == ArtifactKind.PDF -> R.string.chat_artifact_kind_pdf
    else -> R.string.chat_artifact_kind_document
}

/** Pictures of pages and images already drawn, so scrolling back doesn't load them again. */
private object Thumbnails {
    val images = LruCache<String, ImageBitmap>(60)
}

private val VIEWPORT = 390.dp
private val THUMB_HEIGHT = 160.dp

/**
 * A card's picture: the phone's synced Library thumbnail when it has one (no relay read); else a page renders in the
 * isolated web view at a phone's width (390 dp), scaled down, without touches, and is then kept as a picture so a long
 * chat holds no live web views. Only a few load at a time. [onFound] says the file was read (it exists), [onMissing]
 * that the read failed.
 */
@Composable
private fun Thumbnail(link: ChatPreviewLink, previews: ChatPreviews, entry: LibraryEntry?, onFound: () -> Unit, onMissing: () -> Unit) {
    val p = Nekko.palette
    val sessionId = previews.sessionId
    val loader = previews.loader
    val key = if (entry?.hasThumb == true) "lib|${entry.key}|${entry.modifiedAt}" else "$sessionId|${link.id}"
    var image by remember(key) { mutableStateOf(Thumbnails.images.get(key)) }
    var source by remember(key) { mutableStateOf<PreviewSource?>(null) }
    var failed by remember(key) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(key) {
        if (image != null) {
            onFound()
            return@LaunchedEffect
        }
        try {
            val synced = if (entry?.hasThumb == true) previews.library?.thumbnail?.invoke(entry) else null
            val syncedImage = synced?.let { withContext(Dispatchers.Default) { decode(it, 900) } }
            if (syncedImage != null) {
                Thumbnails.images.put(key, syncedImage)
                image = syncedImage
                onFound()
                return@LaunchedEffect
            }
            loader.withThumbnailSlot {
                when (val t = link.target) {
                    is ChatPreviewLink.Target.Artifact -> {
                        val body = loader.artifact(sessionId, t.path)
                        onFound()
                        if (link.kind == ArtifactKind.IMAGE) {
                            val thumb = withContext(Dispatchers.Default) { decode(body.data, 900) } ?: throw RelayException("not an image")
                            Thumbnails.images.put(key, thumb)
                            image = thumb
                        } else if (!body.truncated) {
                            source = PreviewSource(sessionId, loader, PreviewUrls.artifactUrl(t.path), null)
                        } else {
                            failed = true
                        }
                    }
                    is ChatPreviewLink.Target.Loopback -> {
                        val local = PreviewUrls.previewUrl(t.url)
                        val first = local?.let { PreviewUrls.upstream(it.substringBefore('#'), t.url) }
                        if (local == null || first == null) {
                            failed = true
                        } else {
                            loader.fetch(sessionId, first)
                            source = PreviewSource(sessionId, loader, local, t.url)
                        }
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
            onMissing()
        }
    }
    BoxWithConstraints(
        Modifier.fillMaxWidth().height(THUMB_HEIGHT).background(p.surface2).clipToBounds().semantics { invisibleToUser() },
    ) {
        val img = image
        val src = source
        when {
            img != null -> Image(img, contentDescription = null, contentScale = ContentScale.FillWidth, alignment = Alignment.TopCenter, modifier = Modifier.fillMaxSize().testTag("preview.card.picture"))
            src != null -> {
                val scale = maxWidth / VIEWPORT
                Box(
                    Modifier.wrapContentSize(Alignment.TopStart, unbounded = true)
                        .requiredSize(VIEWPORT, THUMB_HEIGHT / scale)
                        .graphicsLayer {
                            scaleX = scale
                            scaleY = scale
                            transformOrigin = TransformOrigin(0f, 0f)
                        },
                ) {
                    PreviewWebView(src, interactive = false, modifier = Modifier.fillMaxSize(), onState = { state ->
                        when (state) {
                            // Let the page's scripts draw for a moment, then keep a picture of it.
                            is PreviewWebState.Loaded -> scope.launch {
                                delay(700)
                                if (source == null) return@launch
                                PreviewWeb.snapshot(state.web)?.asImageBitmap()?.let {
                                    Thumbnails.images.put(key, it)
                                    image = it
                                }
                                source = null
                            }
                            is PreviewWebState.Failed -> {
                                failed = true
                                source = null
                            }
                            PreviewWebState.Loading -> {}
                        }
                    })
                }
            }
            failed -> Icon(
                if (link.isWeb) Icons.Outlined.Language else Icons.Outlined.BrokenImage, contentDescription = null, tint = p.inkFaint,
                modifier = Modifier.align(Alignment.Center).size(32.dp),
            )
            else -> CircularProgressIndicator(color = p.accent, strokeWidth = 2.dp, modifier = Modifier.align(Alignment.Center).size(24.dp))
        }
    }
}
