package com.nekko.android.ui.chat

import androidx.compose.ui.platform.LocalResources
import com.nekko.android.R
import androidx.compose.ui.res.stringResource
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.Intent
import android.graphics.Bitmap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Save
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.Schema
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.key
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.res.painterResource
import com.nekko.android.mermaid.MermaidRenderer.Theme
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import com.nekko.android.mermaid.MermaidRenderer
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.MermaidRules
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayInputStream
import java.io.File

private sealed interface Phase {
    data object Waiting : Phase
    class Drawn(val drawing: MermaidRenderer.Drawing) : Phase
    class Failed(val message: String) : Phase
}

/**
 * A ```` ```mermaid ```` fence drawn as its diagram (MM-4, the iPhone's
 * `MermaidBlock`): a picture scaled to the bubble, tap for full screen. While
 * the reply streams the fence shows as source; a diagram that fails falls
 * back to its source with Mermaid's error.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun MermaidBlock(source: String, closed: Boolean, style: MarkdownStyle) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val dark = Nekko.palette.paper.luminance() < 0.5f
    val scale = LocalDensity.current.density
    when (MermaidRules.decide(source, closed)) {
        MermaidRules.Decision.WAIT_FOR_FENCE -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            CodeBlock("mermaid", source, style)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Schema, contentDescription = null, tint = style.faint, modifier = Modifier.size(14.dp))
                Text(stringResource(R.string.chat_drawing_when_finished), style = MaterialTheme.typography.labelSmall, color = style.faint, modifier = Modifier.padding(start = 6.dp))
            }
        }
        MermaidRules.Decision.TOO_LARGE -> Fallback(MermaidRenderer.Failure.TOO_LARGE.message.orEmpty(), source, style)
        MermaidRules.Decision.DRAW -> BoxWithConstraints(Modifier.fillMaxWidth()) {
            val width = MermaidRules.drawWidth(maxWidth.value.toDouble())
            var theme by rememberSaveable(source) { mutableStateOf(Theme.Smart) }
            var phase by remember(source, dark, width) { mutableStateOf<Phase>(Phase.Waiting) }
            var full by remember { mutableStateOf(false) }
            var menu by remember { mutableStateOf(false) }
            var showSource by remember { mutableStateOf(false) }
            LaunchedEffect(source, dark, width, scale, theme) {
                phase = try {
                    Phase.Drawn(MermaidRenderer.draw(context, source, dark, width, scale, theme))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Phase.Failed(e.message ?: resources.getString(R.string.chat_diagram_failed))
                }
            }
            when (val ph = phase) {
                is Phase.Drawn -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Box {
                        val kind = MermaidRules.kind(source)
                        val openLabel = stringResource(R.string.chat_open_full_screen)
                        val diagramLabel = stringResource(R.string.chat_diagram_kind, kind)
                        val sourceLabel = if (showSource) stringResource(R.string.chat_hide_source) else stringResource(R.string.chat_show_source)
                        Image(
                            ph.drawing.image.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Fit,
                            modifier = Modifier.widthIn(max = (ph.drawing.image.width / scale).dp)
                                .combinedClickable(onClick = { full = true }, onLongClick = { menu = true }, onClickLabel = openLabel)
                                .semantics {
                                    contentDescription = diagramLabel
                                    customActions = listOf(CustomAccessibilityAction(sourceLabel) { showSource = !showSource; true })
                                }
                                .testTag("mermaid.diagram"),
                        )
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.chat_copy_source)) }, leadingIcon = { Icon(Icons.Outlined.ContentCopy, null) }, onClick = {
                                menu = false
                                scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Diagram", source))) }
                            })
                            DropdownMenuItem(text = { Text(sourceLabel) }, leadingIcon = { Icon(Icons.Outlined.Code, null) }, onClick = {
                                menu = false
                                showSource = !showSource
                            })
                        }
                    }
                    DiagramThemeMenu(theme) { theme = it }
                    if (showSource) CodeBlock("mermaid", source, style)
                    if (full) MermaidScreen(source, ph.drawing, dark, theme, { theme = it }) { full = false }
                }
                is Phase.Failed -> Fallback(ph.message, source, style)
                Phase.Waiting -> Row(Modifier.heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(strokeWidth = 2.dp, color = style.soft, modifier = Modifier.size(16.dp))
                    Text(stringResource(R.string.chat_drawing_diagram), style = MaterialTheme.typography.labelSmall, color = style.faint, modifier = Modifier.padding(start = 8.dp))
                }
            }
        }
    }
}

@Composable
private fun Fallback(message: String, source: String, style: MarkdownStyle) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.testTag("mermaid.error")) {
        Row {
            Icon(Icons.Outlined.WarningAmber, contentDescription = null, tint = style.soft, modifier = Modifier.size(16.dp))
            Text(message, style = MaterialTheme.typography.labelMedium, color = style.soft, modifier = Modifier.padding(start = 6.dp))
        }
        CodeBlock("mermaid", source, style)
    }
}

@Composable
private fun DiagramThemeMenu(selected: Theme, select: (Theme) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.testTag("mermaid.theme")) {
            Icon(painterResource(R.drawable.diagram_palette), stringResource(R.string.chat_diagram_theme, selected.name),
                tint = Nekko.palette.ink, modifier = Modifier.size(20.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            Theme.entries.forEach { choice ->
                DropdownMenuItem(text = { Text(choice.name) },
                    trailingIcon = { if (choice == selected) Text("✓") },
                    onClick = { open = false; select(choice) })
            }
        }
    }
}

/**
 * A diagram full screen: pinch to zoom and pan the SVG (in a WebView with
 * JavaScript off and every load refused), Copy source, Share image, Save to
 * Photos and Show source.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MermaidScreen(
    source: String, drawing: MermaidRenderer.Drawing, dark: Boolean,
    theme: Theme, onTheme: (Theme) -> Unit, onDismiss: () -> Unit,
) {
    val p = Nekko.palette
    val context = LocalContext.current
    val resources = LocalResources.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    var showSource by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(note) {
        if (note != null) {
            delay(1500)
            note = null
        }
    }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        BackHandler(onBack = onDismiss)
        // The dialog has its own window: its status bar icons follow the app's theme, as the activity's do.
        val view = LocalView.current
        val light = p.paper.luminance() > 0.5f
        LaunchedEffect(light) {
            (view.parent as? DialogWindowProvider)?.window?.let { w ->
                WindowCompat.getInsetsController(w, view).apply {
                    isAppearanceLightStatusBars = light
                    isAppearanceLightNavigationBars = light
                }
            }
        }
        // Android 9 asks for storage access the first time; later versions save with no question.
        val saveToGallery = rememberGallerySave { note = resources.getString(R.string.chat_save_needs_storage) }
        Scaffold(
            containerColor = p.paper,
            topBar = {
                TopAppBar(
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                    title = { Text(stringResource(R.string.chat_diagram)) },
                    navigationIcon = { IconButton(onClick = onDismiss, modifier = Modifier.testTag("mermaid.done")) { Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.chat_done)) } },
                    actions = {
                        DiagramThemeMenu(theme, onTheme)
                        Box {
                            IconButton(onClick = { menu = true }, modifier = Modifier.testTag("mermaid.actions")) { Icon(Icons.Outlined.MoreVert, contentDescription = stringResource(R.string.chat_diagram_actions)) }
                            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                DropdownMenuItem(text = { Text(stringResource(R.string.chat_copy_source)) }, leadingIcon = { Icon(Icons.Outlined.ContentCopy, null) }, onClick = {
                                    menu = false
                                    scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Diagram", source))) }
                                    note = resources.getString(R.string.chat_copied_source)
                                })
                                DropdownMenuItem(text = { Text(stringResource(R.string.chat_share_image)) }, leadingIcon = { Icon(Icons.Outlined.Share, null) }, onClick = {
                                    menu = false
                                    scope.launch { shareImage(context, drawing.image) }
                                })
                                DropdownMenuItem(text = { Text(stringResource(R.string.chat_save_to_photos)) }, leadingIcon = { Icon(Icons.Outlined.Save, null) }, onClick = {
                                    menu = false
                                    saveToGallery { note = if (saveToPhotos(context, drawing.image)) resources.getString(R.string.chat_saved_to_photos) else resources.getString(R.string.chat_save_failed) }
                                })
                                DropdownMenuItem(text = { Text(if (showSource) stringResource(R.string.chat_show_diagram) else stringResource(R.string.chat_show_source)) }, leadingIcon = { Icon(Icons.Outlined.Code, null) }, onClick = {
                                    menu = false
                                    showSource = !showSource
                                })
                            }
                        }
                    },
                )
            },
        ) { padding ->
            Box(Modifier.fillMaxSize().padding(padding)) {
                if (showSource) {
                    SelectionContainer(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState())) {
                        Text(source, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = p.ink, modifier = Modifier.padding(16.dp))
                    }
                } else {
                    val diagramLabel = stringResource(R.string.chat_diagram_kind, MermaidRules.kind(source))
                    key(drawing.svg) {
                        LockedSvg(drawing.svg, dark, Modifier.fillMaxSize().semantics { contentDescription = diagramLabel })
                    }
                }
                note?.let {
                    Text(
                        it, style = MaterialTheme.typography.labelMedium, color = p.ink,
                        modifier = Modifier.align(Alignment.BottomCenter).padding(24.dp),
                    )
                }
            }
        }
    }
}

private const val SVG_PAGE = "https://diagram.nekko.invalid/"

/** The SVG shown crisp at any zoom: a WebView with JavaScript off, no navigation and every load refused, holding only the SVG text. */
@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun LockedSvg(svg: String, dark: Boolean, modifier: Modifier = Modifier) {
    val html = remember(svg, dark) {
        """<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=0.25, maximum-scale=8, user-scalable=yes">
<style>html,body{margin:0;background:${if (dark) "#0B0C14" else "#FFFFFF"}}body{display:flex;justify-content:center;padding:16px}svg{max-width:100%;height:auto}</style>
</head><body>$svg</body></html>"""
    }
    AndroidView(
        factory = { ctx ->
            WebView(ctx).apply {
                settings.javaScriptEnabled = false
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.builtInZoomControls = true
                settings.displayZoomControls = false
                settings.useWideViewPort = true
                settings.loadWithOverviewMode = true
                webViewClient = object : WebViewClient() {
                    // The page itself, and nothing else.
                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) =
                        if (request.url.toString() == SVG_PAGE) WebResourceResponse("text/html", "utf-8", ByteArrayInputStream(html.toByteArray(Charsets.UTF_8)))
                        else WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))

                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                }
                loadUrl(SVG_PAGE)
            }
        },
        onRelease = { it.destroy() },
        modifier = modifier,
    )
}

/** Share the picture through the app's FileProvider: one file in the cache, replaced by the next share. */
private suspend fun shareImage(context: android.content.Context, image: Bitmap) {
    val file = withContext(Dispatchers.IO) {
        File(context.cacheDir, "diagram-share").apply { mkdirs() }.let { dir ->
            File(dir, "diagram.png").apply { outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) } }
        }
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.photos", file)
    val send = Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(Intent.createChooser(send, null))
}

/** Pictures/Nekko in the phone's gallery, as a PNG ([Gallery]: on Android 9 too). */
private suspend fun saveToPhotos(context: android.content.Context, image: Bitmap): Boolean {
    val bytes = withContext(Dispatchers.Default) { java.io.ByteArrayOutputStream().also { image.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray() }
    return Gallery.save(context, bytes, "image/png", "Diagram ${System.currentTimeMillis()}.png")
}
