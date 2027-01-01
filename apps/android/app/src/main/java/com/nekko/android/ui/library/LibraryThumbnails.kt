package com.nekko.android.ui.library

import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import android.graphics.BitmapFactory
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.nekko.protocol.BoundedCache
import com.nekko.protocol.LibraryThumbSize
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Library's pictures, decoded off the main thread at the size they are shown (never the full image), in a cache capped by
 * bytes: pictures scrolled past are let go once it is full, and all of them when the phone is short of memory, when the
 * app leaves the screen, and with the account's files (LibraryFileStore.clear).
 */
object LibraryThumbnails {
    /** About fifty two-column card pictures on a 3x phone, the iPhone's cap. */
    const val COST_LIMIT = 40L * 1024 * 1024
    private val cache = BoundedCache<String, ImageBitmap>(COST_LIMIT)
    @Volatile private var watching = false

    fun cached(key: String): ImageBitmap? = cache[key]

    private var generation = 0L

    @Synchronized fun invalidate(fileKey: String) {
        generation++
        cache.removeWhere { it.startsWith("$fileKey|") }
    }

    @Synchronized fun clear() {
        generation++
        cache.clear()
    }

    /** The picture for [key], from the cache or decoded from what [read] answers. Null when there is none, or it is not a picture. */
    suspend fun load(context: Context, key: String, width: Int, height: Int, read: suspend () -> ByteArray?): ImageBitmap? {
        cached(key)?.let { return it }
        watch(context.applicationContext)
        return withContext(Dispatchers.Default) {
            val started = synchronized(this@LibraryThumbnails) { generation }
            val image = read()?.let { decode(it, width, height) } ?: return@withContext null
            synchronized(this@LibraryThumbnails) {
                if (started != generation) null
                else image.also { cache.put(key, it, it.width.toLong() * it.height * 4) }
            }
        }
    }

    /** Reads the picture's size from its header, then decodes only enough pixels to fill the box. */
    fun decode(bytes: ByteArray, width: Int, height: Int): ImageBitmap? {
        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, size)
        val (w, _) = LibraryThumbSize.fill(size.outWidth, size.outHeight, width, height) ?: return null
        val sample = LibraryThumbSize.sample(size.outWidth, size.outHeight, width, height)
        val options = BitmapFactory.Options().apply {
            inSampleSize = sample
            // The rest of the way down, in the decoder: density is only a ratio here.
            inScaled = true
            inDensity = size.outWidth / sample
            inTargetDensity = w
        }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
    }

    private fun watch(app: Context) {
        if (watching) return
        watching = true
        app.registerComponentCallbacks(object : ComponentCallbacks2 {
            override fun onTrimMemory(level: Int) = clear()
            override fun onConfigurationChanged(newConfig: Configuration) = Unit
            @Deprecated("Deprecated in Java") override fun onLowMemory() = clear()
        })
    }
}
