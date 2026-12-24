package com.nekko.android.data

import android.content.Context
import com.nekko.protocol.KeptCopy
import com.nekko.protocol.SharedCopies
import com.nekko.protocol.SharedCopy
import com.nekko.protocol.SharedEdits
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
class SharedCopyStore(context: Context) : SharedCopies {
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

    /** For a file this phone shared: the synced file its shared version was last brought together with. */
    private fun base(id: String) = File(dir, "${file(id).name}.base")

    suspend fun load() = lock.withLock { loadLocked() }

    private suspend fun loadLocked() {
        if (loaded) return
        mutable.value = withContext(Dispatchers.IO) { SharedLinks.decode(runCatching { index.readText() }.getOrNull()) }
            .filter { file(it.id).isFile }
        loaded = true
    }

    /** Keeps [file] as [link]'s copy and lists it; answers its Library entry key. */
    suspend fun keep(link: SharedLink, revision: Long, file: SharedFile, now: Long = System.currentTimeMillis(), role: String = ""): String {
        put(KeptCopy(SharedCopy(link.id, link.key, file.name, file.type, revision, now.toDouble(), file.bytes.size.toLong(), role, SharedEdits.digestOf(file.bytes)), file.bytes))
        return SharedLinks.entryKey(link.id)
    }

    override suspend fun all(): List<SharedCopy> = lock.withLock { loadLocked(); mutable.value }

    override suspend fun read(id: String): KeptCopy? = lock.withLock { readLocked(id) }

    private suspend fun readLocked(id: String): KeptCopy? {
        loadLocked()
        val copy = mutable.value.firstOrNull { it.id == id } ?: return null
        return withContext(Dispatchers.IO) {
            val bytes = runCatching { file(id).readBytes() }.getOrNull() ?: return@withContext null
            KeptCopy(copy, bytes, if (copy.own == null) null else runCatching { base(id).readBytes() }.getOrNull())
        }
    }

    override suspend fun change(id: String, step: (KeptCopy) -> KeptCopy?): Boolean = lock.withLock {
        val was = readLocked(id) ?: return false
        val now = step(was) ?: return false
        save(now, was)
        true
    }

    override suspend fun put(kept: KeptCopy) = lock.withLock {
        loadLocked()
        save(kept, null)
    }

    /** The bytes first: cut short after them, a copy reads as an edit not sent yet, and nothing is lost. */
    private suspend fun save(now: KeptCopy, was: KeptCopy?) {
        val id = now.copy.id
        val next = SharedLinks.keep(mutable.value, now.copy)
        withContext(Dispatchers.IO) {
            dir.mkdirs()
            if (was == null || !was.bytes.contentEquals(now.bytes)) write(file(id), now.bytes)
            val base = now.base
            if (base == null) base(id).delete() else if (was?.base == null || !was.base.contentEquals(base)) write(base(id), base)
            write(index, SharedLinks.encode(next).toByteArray(Charsets.UTF_8))
        }
        mutable.value = next
    }

    /**
     * The account's keys left this phone: the shared versions of its own files leave too. Files people shared with you
     * stay. Signing out alone keeps both, hidden, as they may hold the only copy of what someone wrote.
     */
    suspend fun removeOwn() = all().filter { it.own != null }.forEach { remove(it.id) }

    /** Remove from Library: forgets the copy; the link opens it again. */
    override suspend fun remove(id: String) = lock.withLock {
        loadLocked()
        val next = mutable.value.filter { it.id != id }
        withContext(Dispatchers.IO) {
            file(id).delete()
            base(id).delete()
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
