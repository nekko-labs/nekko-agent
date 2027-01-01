package com.nekko.android.feedback

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import java.io.File

/**
 * After a crash, the next open offers to send it (`ui.settings.CrashOffer`): the
 * exception's type and where in the code, for the person to read, add to and send
 * themselves. Never its message, which can quote a chat. Nothing leaves the phone before Send.
 */
// shortcut: Kotlin and Java crashes only; add ApplicationExitInfo when native crashes or freezes matter.
object CrashReports {
    /** Leaves room to write under [Feedback.MAX_CHARS]. */
    internal const val MAX_CHARS = 3000
    private const val FRAMES = 12
    private const val CAUSES = 3

    /** The last crash, waiting for an answer. On disk until then: the next start may be one nobody sees. */
    val note = MutableStateFlow<String?>(null)
    private var file: File? = null

    /** First in the app's start, so a crash in the rest of it is kept too. */
    fun install(context: Context) {
        val kept = File(context.noBackupFilesDir, "crash.txt").also { file = it }
        note.value = runCatching { kept.readText() }.getOrNull()
        val system = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching { kept.writeText(write(error)) }
            system?.uncaughtException(thread, error)
        }
    }

    fun answered() {
        note.value = null
        file?.delete()
    }

    internal fun write(error: Throwable): String {
        val chain = generateSequence(error) { it.cause }.take(CAUSES).toList()
        val details = chain.flatMapIndexed { i, e ->
            listOf((if (i == 0) "" else "Caused by ") + e.javaClass.name) + e.stackTrace.take(FRAMES).map { "  at $it" }
        }
        return ("Right before it stopped, I: \n\nNekko Agent stopped unexpectedly.\n" + details.joinToString("\n")).take(MAX_CHARS)
    }
}
