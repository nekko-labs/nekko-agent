package com.nekko.android.ui.chat

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AltRoute
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.InsertDriveFile
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Photo
import androidx.compose.material.icons.outlined.Web
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.previews.ChatPreviews
import com.nekko.protocol.ArtifactKind
import com.nekko.protocol.Markdown
import com.nekko.protocol.MarkdownPreview
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Compose placeholders let chips wrap as a unit while the surrounding prose stays native text. */
@Composable
internal fun MarkdownProse(text: String, style: MarkdownStyle, body: TextStyle, previews: ChatPreviews?) {
    if (previews == null) {
        ReplyText(inline(text, style), text, style = body)
        return
    }
    val spans = remember(text) { Markdown.inline(text, rich = true) }
    val folder = previews.folder
    val targets = remember(spans, folder) { spans.map { MarkdownPreview.of(it, folder) } }
    val links = TextLinkStyles(SpanStyle(color = style.link, textDecoration = TextDecoration.Underline))
    if (targets.all { it == null }) {
        val annotated = remember(spans, style, previews) {
            buildAnnotatedString { spans.forEach { appendInlineSpan(it, style, previews, links) } }
        }
        ReplyText(annotated, text, style = body)
        return
    }
    val embedded by key(spans) {
        produceState(emptyMap<Int, ImageBitmap>(), targets) {
            val candidates = targets.withIndex().filter { it.value is MarkdownPreview.Embedded }.take(4)
            if (candidates.isNotEmpty()) value = withContext(Dispatchers.Default) {
                candidates.mapNotNull { (i, target) -> decodeEmbedded(target as MarkdownPreview.Embedded)?.let { i to it } }.toMap()
            }
        }
    }
    BoxWithConstraints {
        val cap = minOf(maxWidth, 224.dp)
        if (embedded.isEmpty() || cap < 24.dp) {
            ProseRun(spans, targets, spans.indices, style, body, previews, links, cap)
        } else {
            // A bitmap is taller than the prose line box. Measure it as a sibling of the
            // text runs so surrounding lines and the next Markdown block cannot overlap it.
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                var start = 0
                for (i in spans.indices) {
                    val bitmap = embedded[i] ?: continue
                    ProseRun(spans, targets, start until i, style, body, previews, links, cap, split = true)
                    val aspect = bitmap.width.toFloat() / bitmap.height
                    val width = minOf(cap, 144.dp, 80.dp * aspect).coerceAtLeast(1.dp)
                    val height = minOf(80.dp, width / aspect).coerceAtLeast(1.dp)
                    Image(bitmap, spans[i].text, Modifier.size(width, height).testTag("markdown.embeddedImage"))
                    start = i + 1
                }
                ProseRun(spans, targets, start until spans.size, style, body, previews, links, cap, split = true)
            }
        }
    }
}

@Composable
private fun ProseRun(
    spans: List<Markdown.Span>,
    targets: List<MarkdownPreview?>,
    range: IntRange,
    style: MarkdownStyle,
    body: TextStyle,
    previews: ChatPreviews,
    links: TextLinkStyles,
    cap: Dp,
    split: Boolean = false,
) {
    if (range.isEmpty()) return
    val handler = LocalUriHandler.current
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val labelStyle = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold)
    val openImage = stringResource(R.string.chat_open_markdown_image)
    val openPreview = stringResource(R.string.chat_open_markdown_preview)
    val content = mutableMapOf<String, InlineTextContent>()
    val annotated = buildAnnotatedString {
        for (i in range) {
            val span = spans[i]
            val target = targets[i]
            val id = "preview-$i"
            if (cap >= 32.dp && (target is MarkdownPreview.Local || target is MarkdownPreview.External)) {
                val external = target as? MarkdownPreview.External
                val local = (target as? MarkdownPreview.Local)?.link
                val github = external?.github
                val label = when {
                    github != null && span.text == external.url -> "${github.repo}#${github.number}"
                    github != null || span.image && local != null -> span.text
                    local != null -> local.title
                    external != null && span.text != external.url -> "${span.text} · ${external.host}"
                    else -> span.text
                }.replace('\n', ' ')
                val icon = when {
                    span.image || local?.kind == ArtifactKind.IMAGE -> Icons.Outlined.Photo
                    github?.pull == true -> Icons.Outlined.AltRoute
                    github != null -> Icons.Outlined.ErrorOutline
                    local != null && !local.isLoopback -> if (local.isWeb) Icons.Outlined.Web else Icons.Outlined.InsertDriveFile
                    else -> Icons.Outlined.Language
                }
                val width = with(density) {
                    minOf(cap, measurer.measure(label, style = labelStyle, maxLines = 1).size.width.toDp() + 32.dp)
                }
                content[id] = InlineTextContent(Placeholder(with(density) { width.toSp() }, body.lineHeight, PlaceholderVerticalAlign.TextCenter)) {
                    Row(
                        Modifier.fillMaxSize().padding(vertical = 1.dp).clip(RoundedCornerShape(6.dp))
                            .background(style.codeFill)
                            .testTag("markdown.previewChip")
                            .clickable(role = Role.Button, onClickLabel = if (span.image) openImage else if (local != null) openPreview else null) {
                                if (local != null) previews.open(local)
                                else if (external != null) {
                                    try { handler.openUri(external.url) } catch (_: IllegalArgumentException) { /* No app handles the link. */ }
                                }
                            }.padding(horizontal = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(icon, contentDescription = null, tint = style.soft, modifier = Modifier.size(14.dp))
                        Text(label, style = labelStyle, maxLines = 1, overflow = TextOverflow.Ellipsis, color = style.ink)
                    }
                }
                appendInlineContent(id, label)
            } else appendInlineSpan(span, style, previews, links)
        }
    }
    if (split) {
        // Whitespace adjoining an image is a separator, not indentation or an empty row.
        val start = annotated.text.indexOfFirst { !it.isWhitespace() }
        if (start < 0) return
        val end = annotated.text.indexOfLast { !it.isWhitespace() } + 1
        Text(annotated.subSequence(start, end), style = body, inlineContent = content)
    } else Text(annotated, style = body, inlineContent = content)
}

/** Only an inert first raster frame, never a WebView or a request. Check type and allocation before decoding. */
internal fun decodeEmbedded(image: MarkdownPreview.Embedded): ImageBitmap? {
    val bytes = try { Base64.decode(image.base64, Base64.DEFAULT) } catch (_: IllegalArgumentException) { return null }
    if (bytes.size > 256 * 1024) return null
    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
    if (opts.outMimeType != image.mime || opts.outWidth !in 1..4096 || opts.outHeight !in 1..4096) return null
    opts.inSampleSize = 1
    while (maxOf(opts.outWidth, opts.outHeight) / opts.inSampleSize > 512) opts.inSampleSize *= 2
    opts.inJustDecodeBounds = false
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)?.asImageBitmap()
}
