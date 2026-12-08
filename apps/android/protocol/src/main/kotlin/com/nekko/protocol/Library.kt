package com.nekko.protocol

import java.security.MessageDigest
import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

// Library on the phone (#4388, spec/phone/phone-library.md): the `library` records the computers seal,
// read here with the same rules as `crates/nekko-cloud/src/library.rs`.

/** One Library file the phone knows of: what a row shows. The bytes and the thumbnail live in files, never here. */
data class LibraryEntry(
    /** Names the file's own files on disk: a digest of the record's local id, so no path from a record reaches the disk. */
    val key: String,
    val deviceId: String,
    val device: String,
    /** The file's path on its computer. */
    val path: String,
    val title: String,
    val kind: String,
    val chat: String,
    /** Epoch ms of the file's last change on its computer. */
    val modifiedAt: Double,
    val size: Long,
    /** Over 8 MB on its computer: only the thumbnail came. */
    val thumbOnly: Boolean,
    val hasThumb: Boolean,
) {
    /** What a row calls it: the title, else the file's name. */
    val name: String get() = title.ifBlank { path.substringAfterLast('/').substringAfterLast('\\') }
}

/** An opened Library record, validated. File bytes and the thumbnail are decoded here and written by the caller. */
sealed interface LibraryRecord {
    class File(val entry: LibraryEntry, val data: ByteArray?, val thumb: ByteArray?) : LibraryRecord
    data class Deleted(val deviceId: String, val path: String) : LibraryRecord
}

/** Where the phone keeps Library files (app-private, never backed up); the app implements it off the main thread. */
interface LibraryFiles {
    /** Save [data] (null: none, drop any copy) and [thumb] (null: none) for [key]. */
    suspend fun put(key: String, data: ByteArray?, thumb: ByteArray?)
    suspend fun remove(key: String)
    /** Everything: files, thumbnails and the index. */
    suspend fun clear()
    suspend fun loadIndex(): String?
    suspend fun saveIndex(text: String)
}

object LibraryRecords {
    const val COLLECTION = "library"
    /** The largest file synced (the computer's `MAX_FILE_BYTES`). */
    const val MAX_FILE_BYTES = 8_000_000
    /** A thumbnail's data URL, in characters (the computer's `MAX_THUMB`). */
    const val MAX_THUMB_CHARS = 300_000
    const val MAX_PATH = 4096
    const val MAX_TEXT = 300
    val KINDS = listOf("doc", "web", "design", "diagram", "data", "office", "image")

    /** The record's local id, as the computer makes it: its device id and the file's path there. */
    fun localId(deviceId: String, path: String) = "$deviceId\n$path"

    fun key(deviceId: String, path: String): String =
        MessageDigest.getInstance("SHA-256").digest(localId(deviceId, path).toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

    /** An absolute path on its computer: POSIX, or a Windows drive. A relative one is refused. */
    fun isAbsolute(path: String) = path.startsWith("/") || (path.length >= 3 && path[1] == ':' && (path[2] == '\\' || path[2] == '/'))

    /** A PNG or WebP data URL within the cap, else null; an oversized one is dropped, never cut. */
    fun thumbBytes(url: String): ByteArray? {
        if (url.length > MAX_THUMB_CHARS) return null
        val body = listOf("data:image/png;base64,", "data:image/webp;base64,").firstNotNullOfOrNull { p -> url.takeIf { it.startsWith(p) }?.substring(p.length) } ?: return null
        if (body.isEmpty() || !body.all { it.isLetterOrDigit() && it.code < 128 || it == '+' || it == '/' || it == '=' }) return null
        return runCatching { Base64.getDecoder().decode(body) }.getOrNull()
    }

    /** Opens a record's plaintext, or null for anything the phone must ignore. The caller checks the object id. */
    fun parse(bytes: ByteArray): LibraryRecord? {
        val v = runCatching { Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)) as? JsonObject }.getOrNull() ?: return null
        if (v.long("v") != 1L) return null
        if (v.bool("deleted") == true) {
            val d = v.str("deviceId")?.takeIf { it.isNotEmpty() } ?: return null
            val p = v.str("path")?.takeIf { it.length <= MAX_PATH && isAbsolute(it) && '\u0000' !in it } ?: return null
            return LibraryRecord.Deleted(d, p)
        }
        val f = v["file"] as? JsonObject ?: return null
        val kind = f.str("kind")?.takeIf { it in KINDS } ?: return null
        val deviceId = f.str("deviceId")?.takeIf { it.isNotEmpty() } ?: return null
        val path = f.str("path")?.takeIf { it.length <= MAX_PATH && isAbsolute(it) && '\u0000' !in it } ?: return null
        val thumb = v.str("thumb")?.let(::thumbBytes)
        val dataText = v["data"]
        val data: ByteArray?
        val size: Long
        if (dataText == null) {
            // Over 8 MB on its computer: a thumbnail and nothing else. Without one there is nothing to show.
            if (thumb == null) return null
            data = null
            size = f.long("size")?.coerceAtLeast(0) ?: 0
        } else {
            val text = (dataText as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
            // Check the length before decoding: a base64 string is a third longer than its bytes.
            if (text.length > MAX_FILE_BYTES / 3 * 4 + 8) return null
            data = runCatching { SyncCrypto.fromBase64url(text) }.getOrNull() ?: return null
            if (data.size > MAX_FILE_BYTES) return null
            size = data.size.toLong()
        }
        val text = { k: String -> f.str(k).orEmpty().take(MAX_TEXT) }
        val entry = LibraryEntry(
            key = key(deviceId, path), deviceId = deviceId, device = text("device"), path = path, title = text("title"), kind = kind,
            chat = text("chat"), modifiedAt = f.dbl("modifiedAt") ?: 0.0, size = size, thumbOnly = data == null, hasThumb = thumb != null,
        )
        return LibraryRecord.File(entry, data, thumb)
    }

    fun encodeIndex(entries: Collection<LibraryEntry>): String = buildJsonArray {
        entries.forEach { e ->
            add(buildJsonObject {
                put("key", e.key); put("deviceId", e.deviceId); put("device", e.device); put("path", e.path); put("title", e.title)
                put("kind", e.kind); put("chat", e.chat); put("modifiedAt", e.modifiedAt); put("size", e.size)
                put("thumbOnly", e.thumbOnly); put("hasThumb", e.hasThumb)
            })
        }
    }.toString()

    fun decodeIndex(text: String?): List<LibraryEntry> {
        val list = text?.let { runCatching { Json.parseToJsonElement(it) as? JsonArray }.getOrNull() } ?: return emptyList()
        return list.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            val deviceId = o.str("deviceId") ?: return@mapNotNull null
            val path = o.str("path") ?: return@mapNotNull null
            val kind = o.str("kind")?.takeIf { it in KINDS } ?: return@mapNotNull null
            LibraryEntry(
                key(deviceId, path), deviceId, o.str("device").orEmpty(), path, o.str("title").orEmpty(), kind, o.str("chat").orEmpty(),
                o.dbl("modifiedAt") ?: 0.0, o.long("size") ?: 0, o.bool("thumbOnly") ?: false, o.bool("hasThumb") ?: false,
            )
        }
    }

    private fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun JsonObject.long(k: String): Long? = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
    private fun JsonObject.dbl(k: String): Double? = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
    private fun JsonObject.bool(k: String): Boolean? = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
}

/** What the Library page shows, as a pure function of where sync stands (spec/phone/phone-library.md). */
sealed interface LibraryPage {
    /** The first sync is running and nothing has been read yet. */
    data object Loading : LibraryPage
    /** Sync is reading. [empty] says nothing has synced yet. */
    data class Entries(val empty: Boolean) : LibraryPage
    /** The last sync failed and there is nothing to show. */
    data object Failed : LibraryPage
    /** Library has nothing to read from: [state] says why and [action] what the first way's button does. */
    data class Needs(val state: LibraryNeed, val action: LibraryAction) : LibraryPage
}

enum class LibraryNeed { SIGNED_OUT, NEEDS_JOIN, AWAITING_APPROVAL, NOT_SET_UP, NO_PLAN, NOT_SWITCHED_ON }

enum class LibraryAction {
    /** Opens the app's Nekko Cloud sign-in. */
    SIGN_IN,
    /** Opens the app's Nekko Cloud sync page, which already says what to do. */
    OPEN_SYNC,
    /** The neutral "Manage billing" link the Account screen uses: no price, no offer. */
    MANAGE_BILLING,
}

object LibraryGate {
    fun page(signedIn: Boolean, phase: CloudSync.Phase, canSync: Boolean, featureOn: Boolean, hasEntries: Boolean, synced: Boolean): LibraryPage {
        if (!signedIn || phase == CloudSync.Phase.SIGNED_OUT) return LibraryPage.Needs(LibraryNeed.SIGNED_OUT, LibraryAction.SIGN_IN)
        if (!canSync || phase == CloudSync.Phase.NEEDS_PLAN) return LibraryPage.Needs(LibraryNeed.NO_PLAN, LibraryAction.MANAGE_BILLING)
        when (phase) {
            CloudSync.Phase.NOT_SET_UP -> return LibraryPage.Needs(LibraryNeed.NOT_SET_UP, LibraryAction.OPEN_SYNC)
            CloudSync.Phase.NEEDS_JOIN -> return LibraryPage.Needs(LibraryNeed.NEEDS_JOIN, LibraryAction.OPEN_SYNC)
            CloudSync.Phase.AWAITING_APPROVAL -> return LibraryPage.Needs(LibraryNeed.AWAITING_APPROVAL, LibraryAction.OPEN_SYNC)
            else -> {}
        }
        // Joined and able to sync, but Library is not switched on for this account: the phone keeps and reads nothing.
        if (!featureOn) return LibraryPage.Needs(LibraryNeed.NOT_SWITCHED_ON, LibraryAction.MANAGE_BILLING)
        if (hasEntries) return LibraryPage.Entries(empty = false)
        return when {
            phase == CloudSync.Phase.ERROR && !synced -> LibraryPage.Failed
            !synced -> LibraryPage.Loading
            else -> LibraryPage.Entries(empty = true)
        }
    }

    /** Kinds worth offering as filters: those the list holds, and none for a single kind. */
    fun kinds(entries: List<LibraryEntry>): List<String> =
        LibraryRecords.KINDS.filter { k -> entries.any { it.kind == k } }.let { if (it.size > 1) it else emptyList() }

    // ---- Design version grouping ----

    /** `-v2`, `_v3`, `.v4` or ` v5` at the end of a file's stem: the same rule the desktop applies in artifactsIndex.ts. */
    private val VERSION_SUFFIX = Regex("""^(.+?)[-_. ]v(\d{1,3})$""", RegexOption.IGNORE_CASE)

    /**
     * Which design [path] is a version of, and which version.
     * A file without the suffix is version 1; `checkout-v2.html` is version 2 of `checkout.html`.
     * Returns the normalised base path (lowercase) and the version number.
     */
    fun designVersion(path: String): Pair<String, Int> {
        val slash = path.lastIndexOf('/')
        val file = path.substring(slash + 1)
        val dot = file.lastIndexOf('.')
        val stem = if (dot > 0) file.substring(0, dot) else file
        val ext = if (dot > 0) file.substring(dot) else ""
        val m = VERSION_SUFFIX.matchEntire(stem) ?: return path.lowercase() to 1
        val base = path.substring(0, slash + 1) + m.groupValues[1] + ext
        return base.lowercase() to m.groupValues[2].toInt()
    }

    /**
     * A design's versions from the same computer collapse to one row, the newest, with the version
     * suffix stripped from its title. Matches the desktop's groupDesignVersions in artifactsIndex.ts.
     * Designs on different computers are separate (they are on different disks and have separate records).
     */
    fun groupDesigns(entries: List<LibraryEntry>): List<LibraryEntry> {
        // Key: device id paired with the normalised base design path.
        val byDesign = mutableMapOf<Pair<String, String>, MutableList<LibraryEntry>>()
        for (e in entries) {
            if (e.kind != "design") continue
            val (base) = designVersion(e.path)
            byDesign.getOrPut(e.deviceId to base) { mutableListOf() }.add(e)
        }
        val seen = mutableSetOf<Pair<String, String>>()
        val out = mutableListOf<LibraryEntry>()
        for (e in entries) {
            if (e.kind != "design") { out.add(e); continue }
            val (base) = designVersion(e.path)
            val key = e.deviceId to base
            val group = byDesign[key]!!
            if (group.size == 1) { out.add(e); continue }
            if (!seen.add(key)) continue  // already emitted the representative
            val newest = group.maxByOrNull { designVersion(it.path).second }!!
            val cleanTitle = newest.title.replace(Regex("""[-_. ]v\d{1,3}$""", RegexOption.IGNORE_CASE), "")
            out.add(newest.copy(title = cleanTitle))
        }
        return out
    }

    /** The list after design grouping, the kind filter and the search (title, chat and computer), newest change first. */
    fun filter(entries: List<LibraryEntry>, kind: String?, query: String): List<LibraryEntry> {
        val q = query.trim().lowercase()
        return groupDesigns(entries).filter { e ->
            (kind == null || e.kind == kind) &&
                (q.isEmpty() || e.name.lowercase().contains(q) || e.chat.lowercase().contains(q) || e.device.lowercase().contains(q))
        }.sortedByDescending { it.modifiedAt }
    }

    // ---- Viewer routing ----

    /** How a file opens. */
    enum class Viewer { IMAGE, MARKDOWN, WEB, DIAGRAM, TEXT, TABLE, OFFICE, THUMB_ONLY }

    /**
     * Which viewer opens [e].
     *
     * Binary formats that share a kind with text ones go to [Viewer.OFFICE] (the system's open-with):
     * - `pdf` is kind `doc` on the desktop but its bytes are not text.
     * - `svg` is kind `image` but Android's BitmapFactory cannot decode it.
     * - `excalidraw` and `drawio` are kind `diagram` but are not Mermaid source.
     */
    fun viewer(e: LibraryEntry): Viewer {
        if (e.thumbOnly) return Viewer.THUMB_ONLY
        val ext = e.path.substringAfterLast('.', "").lowercase()
        return when (e.kind) {
            "image" -> if (ext == "svg") Viewer.OFFICE else Viewer.IMAGE
            "doc" -> when (ext) {
                "md", "markdown", "txt", "" -> Viewer.MARKDOWN
                else -> Viewer.OFFICE  // pdf and any other binary under the doc kind
            }
            "web", "design" -> Viewer.WEB
            "diagram" -> when (ext) {
                "mmd", "mermaid", "" -> Viewer.DIAGRAM
                else -> Viewer.OFFICE  // excalidraw, drawio: not Mermaid; open with the system
            }
            "data" -> if (ext == "csv") Viewer.TABLE else Viewer.TEXT  // json, tsv: readable as text
            else -> Viewer.OFFICE
        }
    }
}
