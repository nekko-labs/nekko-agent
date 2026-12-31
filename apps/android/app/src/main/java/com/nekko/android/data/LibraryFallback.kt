package com.nekko.android.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Picture
import android.graphics.Typeface
import android.text.Html
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import com.nekko.android.mermaid.MermaidRenderer
import com.nekko.protocol.LibraryEntry
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** A local still, never a viewer. Only the visible card asks, and a long scroll cannot start a web view per row. */
internal object LibraryFallback {
    private const val WIDTH = 480
    private const val HEIGHT = 328
    private const val TEXT_LIMIT = 16 * 1024
    private val drawing = Semaphore(1)

    suspend fun make(context: Context, entry: LibraryEntry, file: File): ByteArray? = drawing.withPermit {
        val ext = entry.path.substringAfterLast('.', "").lowercase()
        if (entry.thumbOnly || !file.isFile || file.length() !in 1L..8_000_000L) return@withPermit null
        val bitmap = when {
            ext in setOf("jpg", "jpeg", "webp", "png", "heic", "avif", "gif", "bmp") -> {
                ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
                    val longest = maxOf(info.size.width, info.size.height)
                    decoder.setTargetSampleSize(1 + (longest - 1) / WIDTH)
                    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                }
            }
            ext in setOf("html", "htm", "svg") -> {
                val source = file.inputStream().use { it.readNBytesCompat(256 * 1024) }.decodeToString()
                page(context, source) ?: words(Html.fromHtml(source.take(TEXT_LIMIT), Html.FROM_HTML_MODE_COMPACT).toString())
            }
            ext in setOf("mmd", "mermaid") && file.length() <= TEXT_LIMIT ->
                MermaidRenderer.still(context, file.readText(), WIDTH)
            ext in setOf("md", "mdx", "markdown", "txt", "csv", "tsv", "json", "yaml", "yml", "log", "xml") -> {
                val text = file.inputStream().use { it.readNBytesCompat(TEXT_LIMIT) }.decodeToString()
                words(text.trimStart('#', ' ', '\n', '\r'))
            }
            else -> null
        } ?: return@withPermit null
        // The app already has a size-bounded decoded-picture cache. Only a small still goes beside the file.
        ByteArrayOutputStream().use { out ->
            if (bitmap.compress(Bitmap.CompressFormat.PNG, 100, out) && out.size() <= 512 * 1024) out.toByteArray() else null
        }
    }

    private fun java.io.InputStream.readNBytesCompat(limit: Int): ByteArray {
        val bytes = ByteArray(limit)
        var size = 0
        while (size < limit) {
            val n = read(bytes, size, limit - size)
            if (n <= 0) break
            size += n
        }
        return bytes.copyOf(size)
    }

    private fun words(text: String): Bitmap? {
        if (text.isBlank() || '\u0000' in text) return null
        val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(35, 40, 48)
            textSize = 24f
            typeface = Typeface.SANS_SERIF
        }
        val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, WIDTH - 56)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL).setMaxLines(10).build()
        return Bitmap.createBitmap(WIDTH, HEIGHT, Bitmap.Config.ARGB_8888).also {
            val canvas = Canvas(it)
            canvas.drawColor(Color.WHITE)
            canvas.translate(28f, 22f)
            layout.draw(canvas)
        }
    }

    // The interactive preview enables scripts. This renderer must not: never execute a page simply by scrolling.
    private suspend fun page(context: Context, source: String): Bitmap? = withContext(Dispatchers.Main) {
        val web = WebView(context)
        try {
            var loaded = false
            web.settings.apply {
                javaScriptEnabled = false
                domStorageEnabled = false
                allowFileAccess = false
                allowContentAccess = false
                blockNetworkLoads = true
                cacheMode = android.webkit.WebSettings.LOAD_NO_CACHE
            }
            val localPage = "https://library.nekko.invalid/preview"
            var failed = false
            web.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                    if (request.isForMainFrame && request.url.toString() == localPage)
                        WebResourceResponse("text/html", "utf-8", source.byteInputStream())
                    else WebResourceResponse("text/plain", "utf-8", null)
                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                    if (request.isForMainFrame) failed = true
                }
                override fun onPageFinished(view: WebView, url: String?) { loaded = url == localPage }
            }
            web.layout(0, 0, WIDTH, HEIGHT)
            web.loadUrl(localPage)
            withTimeoutOrNull(2000) {
                while (!failed && (!loaded || web.contentHeight == 0)) delay(40)
                if (failed) return@withTimeoutOrNull null
                @Suppress("DEPRECATION") val picture: Picture = web.capturePicture()
                if (picture.width == 0 || picture.height == 0) return@withTimeoutOrNull null
                Bitmap.createBitmap(WIDTH, HEIGHT, Bitmap.Config.ARGB_8888).also {
                    val canvas = Canvas(it)
                    canvas.drawColor(Color.WHITE)
                    canvas.drawPicture(picture)
                }
            }
        } finally {
            web.stopLoading()
            web.destroy()
        }
    }
}
