package com.nekko.android.data

import android.content.Context
import com.nekko.protocol.LibraryFiles
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Library files synced from the account's computers (#4388), in the app's no-backup folder: never in Auto Backup or
 * a device transfer. Each file is `<key>.bin` and its thumbnail `<key>.thumb`; the key is a digest, so no path from a
 * record reaches the disk. Every write and read runs off the main thread, as the saved chats do.
 */
class LibraryFileStore(context: Context, private val onForget: suspend () -> Unit = {}) : LibraryFiles {
    private val dir = File(context.noBackupFilesDir, "library")

    private fun file(key: String) = File(dir, "$key.bin")
    private fun thumb(key: String) = File(dir, "$key.thumb")
    private val index get() = File(dir, "index.json")

    override suspend fun put(key: String, data: ByteArray?, thumb: ByteArray?) = withContext(Dispatchers.IO) {
        dir.mkdirs()
        write(file(key), data)
        write(thumb(key), thumb)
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
        write(this@LibraryFileStore.thumb(key), thumb)
    }

    override suspend fun remove(key: String) = withContext(Dispatchers.IO) {
        file(key).delete()
        thumb(key).delete()
        Unit
    }

    override suspend fun clear() = withContext(Dispatchers.IO) {
        dir.deleteRecursively()
        // The pictures already decoded leave with the files.
        com.nekko.android.ui.library.LibraryThumbnails.clear()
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

    suspend fun thumbBytes(key: String): ByteArray? = withContext(Dispatchers.IO) { runCatching { thumb(key).readBytes() }.getOrNull() }
}
