package com.nekko.android.data

import android.content.Context
import com.nekko.android.ui.library.LibraryThumbnails
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryFiles
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Library files synced from the account's computers (#4388), in the app's no-backup folder: never in Auto Backup or
 * a device transfer. Each file is `<key>.bin` and its thumbnail `<key>.thumb`; the key is a digest, so no path from a
 * record reaches the disk. Every write and read runs off the main thread, as the saved chats do.
 */
class LibraryFileStore(context: Context, private val onForget: suspend () -> Unit = {}) : LibraryFiles {
    private val app = context.applicationContext
    private val dir = File(context.noBackupFilesDir, "library")
    private val writes = Mutex()
    private val pictures = Mutex()
    private var generation = 0L

    private fun invalidate(key: String) {
        generation++
        LibraryThumbnails.invalidate(key)
    }

    private fun file(key: String) = File(dir, "$key.bin")
    private fun thumb(key: String) = File(dir, "$key.thumb")
    private val index get() = File(dir, "index.json")

    override suspend fun put(key: String, data: ByteArray?, thumb: ByteArray?) = withContext(Dispatchers.IO) {
        writes.withLock {
            invalidate(key)
            dir.mkdirs()
            write(file(key), data)
            write(thumb(key), thumb)
        }
    }

    /** Written whole, then renamed: a crash mid-write leaves the last good copy. Null deletes. */
    private fun write(target: File, bytes: ByteArray?) {
        if (bytes == null) {
            target.delete()
            return
        }
        val tmp = File(target.parentFile, target.name + ".tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(target)) {
            tmp.delete()
            throw java.io.IOException("Couldn't save ${target.name}")
        }
    }

    override suspend fun putThumbnail(key: String, thumb: ByteArray) = withContext(Dispatchers.IO) {
        writes.withLock {
            invalidate(key)
            write(this@LibraryFileStore.thumb(key), thumb)
        }
    }

    override suspend fun remove(key: String) = withContext(Dispatchers.IO) {
        writes.withLock {
            invalidate(key)
            file(key).delete()
            thumb(key).delete()
            Unit
        }
    }

    override suspend fun clear() = withContext(Dispatchers.IO) {
        writes.withLock {
            generation++
            dir.deleteRecursively()
            LibraryThumbnails.clear()
        }
        Unit
    }

    override suspend fun forget() {
        clear()
        onForget()
    }

    override suspend fun loadIndex(): String? = withContext(Dispatchers.IO) { runCatching { index.readText() }.getOrNull() }

    override suspend fun saveIndex(text: String) = withContext(Dispatchers.IO) {
        dir.mkdirs()
        write(index, text.toByteArray(Charsets.UTF_8))
    }

    /** The file's bytes on disk, or null when they were never synced or are gone. Read off the main thread. */
    fun fileOrNull(key: String): File? = file(key).takeIf { it.isFile }

    suspend fun picture(entry: LibraryEntry): ByteArray? = withContext(Dispatchers.IO) {
        val key = entry.key
        try {
            val target = thumb(key)
            if (target.isFile) return@withContext target.readBytes()
            if (entry.thumbOnly) return@withContext null
            pictures.withLock {
                if (target.isFile) return@withLock target.readBytes()
                val started = writes.withLock { generation }
                // Drawing must never hold up sync. A later synced picture or replacement wins.
                val bytes = LibraryFallback.make(app, entry, file(key)) ?: return@withLock null
                writes.withLock {
                    when {
                        target.isFile -> target.readBytes()
                        started != generation || !file(key).isFile -> null
                        else -> bytes.also { write(target, it) }
                    }
                }
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            null // A missing or unreadable file keeps its kind icon.
        }
    }
}
