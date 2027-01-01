package com.nekko.android.data

import com.nekko.protocol.SharedBlob
import com.nekko.protocol.SharedFile
import com.nekko.protocol.SharedLink
import com.nekko.protocol.SharedLinkError
import com.nekko.protocol.SharedLinks
import com.nekko.protocol.SharedOpening
import com.nekko.protocol.SharedProblem
import com.nekko.protocol.SharedStage
import com.nekko.protocol.ShareSeal
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Opens a Nekko Cloud share link on this phone (#4729): what Library's loader card shows ([opening]) while the file
 * downloads, unlocks and is kept, then the kept copy's entry key for Library to open. Only the newest link counts: a
 * second one replaces the first. [fetch] runs where the app's Nekko Cloud calls run (one caller at a time).
 */
class SharedLinkOpener(
    private val scope: CoroutineScope,
    private val fetch: suspend (SharedLink) -> SharedBlob,
    /** Keeps the unlocked copy ([SharedCopyStore.keep]) and answers its Library entry key. */
    private val keep: suspend (SharedLink, Long, SharedFile, String) -> String,
    /** The Library entry that opens instead of fetching: this phone's own shared file, or a copy with an edit not sent yet, which a fetch would write over. */
    private val here: suspend (SharedLink) -> String? = { null },
    private val pace: Long = SharedLinks.STAGE_MS,
) {
    private val mutable = MutableStateFlow<SharedOpening?>(null)
    val opening: StateFlow<SharedOpening?> = mutable.asStateFlow()
    private var job: Job? = null

    /** Opens [link]. After joining (#5711) it is opened again: with the file as [given], when joining handed it over. */
    fun open(link: SharedLink, given: SharedBlob? = null) {
        job?.cancel()
        mutable.value = SharedOpening(link)
        job = scope.launch {
            val deps = object : SharedLinks.Deps {
                override suspend fun fetch(id: String) = given ?: this@SharedLinkOpener.fetch(link)
                // AES-GCM over up to 10 MB: off the main thread.
                override suspend fun unlock(blob: String, key: String): SharedFile = withContext(Dispatchers.Default) { ShareSeal.open(blob, key) }
                override suspend fun keep(link: SharedLink, revision: Long, file: SharedFile, role: String) = this@SharedLinkOpener.keep(link, revision, file, role)
                override suspend fun step(stage: SharedStage, name: String?) {
                    mutable.value = mutable.value?.copy(stage = stage, name = name ?: mutable.value?.name)
                    delay(pace)
                }
            }
            mutable.value = try {
                val key = (if (given == null) here(link) else null) ?: SharedLinks.open(link, deps)
                mutable.value?.copy(opened = key)
            } catch (e: CancellationException) {
                throw e
            } catch (e: SharedLinkError) {
                mutable.value?.copy(problem = e.problem, detail = e.message, access = e.access)
            } catch (e: Exception) {
                // The copy could not be kept (a full disk): the card says so in its own words.
                mutable.value?.copy(problem = SharedProblem.UNAVAILABLE, detail = null)
            }
        }
    }

    /** The card closes: after the file opened, or Close on a problem. */
    fun dismiss() {
        job?.cancel()
        job = null
        mutable.value = null
    }
}
