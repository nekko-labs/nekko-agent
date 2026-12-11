package com.nekko.android.data

import android.content.Context
import com.nekko.protocol.SharedCopy
import com.nekko.protocol.SharedFile
import com.nekko.protocol.SharedLink
import com.nekko.protocol.SharedLinks
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * Copies of files opened from a Nekko Cloud share link (#4729), in the app's no-backup folder: never in Auto Backup
 * or a device transfer. One copy per share, `<share id>.bin`, the newest replacing the last; the share id is checked
 * as a link's (22 URL-safe characters), so no name from a file or a server reaches the disk. `index.json` holds what a
 * Library row shows and the link's key, which opens only that one share, whose unlocked bytes already sit beside it.
 */
class SharedCopyStore(context: Context) {
    private val dir = File(context.noBackupFilesDir, "shared-with-you")
    private val index get() = File(dir, "index.json")
    private val lock = Mutex()
    private val mutable = MutableStateFlow<List<SharedCopy>>(emptyList())
    /** The kept copies, newest first. */
    val copies: StateFlow<List<SharedCopy>> = mutable.asStateFlow()
    @Volatile private var loaded = false

    private fun file(id: String): File {
        require(SharedLink.validId(id)) { "not a share id" }
        return File(dir, "$id.bin")
    }

    suspend fun load() = lock.withLock { loadLocked() }

    private suspend fun loadLocked() {
        if (loaded) return
        mutable.value = withContext(Dispatchers.IO) { SharedLinks.decode(runCatching { index.readText() }.getOrNull()) }
            .filter { file(it.id).isFile }
        loaded = true
    }

    /** Keeps [file] as [link]'s copy and lists it; answers its Library entry key. */
    suspend fun keep(link: SharedLink, revision: Long, file: SharedFile, now: Long = System.currentTimeMillis()): String = lock.withLock {
        loadLocked()
        val copy = SharedCopy(link.id, link.key, file.name, file.type, revision, now.toDouble(), file.bytes.size.toLong())
        val next = SharedLinks.keep(mutable.value, copy)
        withContext(Dispatchers.IO) {
            dir.mkdirs()
            write(file(link.id), file.bytes)
            write(index, SharedLinks.encode(next).toByteArray(Charsets.UTF_8))
        }
        mutable.value = next
        SharedLinks.entryKey(link.id)
    }

    /** Remove from Library: forgets the copy; the link opens it again. */
    suspend fun remove(id: String) = lock.withLock {
        loadLocked()
        val next = mutable.value.filter { it.id != id }
        withContext(Dispatchers.IO) {
            file(id).delete()
            dir.mkdirs()
            write(index, SharedLinks.encode(next).toByteArray(Charsets.UTF_8))
        }
        mutable.value = next
    }

    /** The copy's bytes on disk, or null when they are gone. */
    fun fileOrNull(id: String): File? = runCatching { file(id) }.getOrNull()?.takeIf { it.isFile }

    /** Written whole, then renamed: a crash mid-write leaves the last good copy. */
    private fun write(target: File, bytes: ByteArray) {
        val tmp = File(target.parentFile, target.name + ".tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(target)) {
            tmp.delete()
            throw IOException("Couldn't save ${target.name}")
        }
    }
}
