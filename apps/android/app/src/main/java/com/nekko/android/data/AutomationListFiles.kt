package com.nekko.android.data

import android.content.Context
import com.nekko.android.beyond.AutomationListCache
import com.nekko.protocol.BackgroundIO
import com.nekko.protocol.CoalescedWriter
import com.nekko.protocol.SavedAutomations
import kotlinx.serialization.json.Json
import java.io.File

/**
 * The last automations list read from each paired computer (see [SavedAutomations]), as small JSON files in the
 * app's no-backup directory like the saved chat lists: private to the app, never in a backup, and removed
 * with the computer when it is forgotten.
 */
class AutomationListFiles(context: Context, private val io: BackgroundIO? = null) : AutomationListCache {
    private val dir = File(context.noBackupFilesDir, "automation-lists")
    private val writer = CoalescedWriter<SavedAutomations>(io) { id, list -> write(id, list) }

    override fun load(computerId: String): SavedAutomations? =
        writer.pending(computerId) ?: runCatching { SavedAutomations.from(Json.parseToJsonElement(file(computerId).readText())) }.getOrNull()

    override fun save(computerId: String, list: SavedAutomations) = writer.submit(computerId, list)

    override fun remove(computerId: String) {
        writer.cancel(computerId)
        if (io == null) file(computerId).delete() else io.run { file(computerId).delete() }
    }

    private fun write(computerId: String, list: SavedAutomations) {
        runCatching {
            dir.mkdirs()
            val tmp = File(dir, "${name(computerId)}.tmp")
            tmp.writeText(list.json().toString())
            tmp.renameTo(file(computerId))
        }
    }

    private fun file(computerId: String) = File(dir, "${name(computerId)}.json")
    private fun name(computerId: String) = computerId.filter { it.isLetterOrDigit() || it == '-' }.ifEmpty { "computer" }
}
