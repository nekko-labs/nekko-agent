package com.nekko.protocol

import java.net.URI
import java.net.URLDecoder
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

// A Nekko Cloud share link opened on the phone (#4729, spec/phone/phone-library.md "Opening a shared link"):
// the same link, format and words as the desktop (apps/desktop/src/renderer/sharedLinkOpen.ts, shareCrypto.ts).

/** The share a `nekko-agent://library/shared?id=<id>&k=<key>` link names. The key never leaves the phone. */
data class SharedLink(
    val id: String,
    val key: String,
    /** The page's single-use ticket (`&ticket=`), when the file was already opened in the browser. */
    val ticket: String? = null,
) {
    /** The link's page on the web; the key stays in the #fragment, which no browser sends to a server. */
    val web: String get() = "$SHARE_SITE$id#k=$key"

    override fun toString() = "SharedLink($id)"

    companion object {
        const val SHARE_SITE = "https://nekkoagent.com/s/"
        private val ID = Regex("^[A-Za-z0-9_-]{22}$")
        private val KEY = Regex("^[A-Za-z0-9_-]{43}$")

        fun validId(id: String) = ID.matches(id)
        internal fun valid(id: String, key: String) = ID.matches(id) && KEY.matches(key)

        /** Checked as the link's page checks it: a 22-character id and a 43-character key. Anything else is null. */
        fun parse(url: String): SharedLink? {
            val u = runCatching { URI(url) }.getOrNull() ?: return null
            if (u.scheme?.lowercase() != "nekko-agent" || u.host != "library") return null
            if ((u.rawPath ?: "").trimEnd('/') != "/shared") return null
            val params = (u.rawQuery ?: "").split('&').mapNotNull { p ->
                val i = p.indexOf('=')
                if (i <= 0) null else p.substring(0, i) to runCatching { URLDecoder.decode(p.substring(i + 1), "UTF-8") }.getOrNull()
            }
            // The first of a repeated name, as URLSearchParams.get answers on the desktop.
            val id = params.firstOrNull { it.first == "id" }?.second ?: return null
            val key = params.firstOrNull { it.first == "k" }?.second ?: return null
            return if (ID.matches(id) && KEY.matches(key)) SharedLink(id, key, params.firstOrNull { it.first == "ticket" }?.second?.takeIf(KEY::matches)) else null
        }
    }
}

/** An unlocked shared file: its name and type from the sealed header, and its bytes. */
class SharedFile(val name: String, val type: String, val bytes: ByteArray)

/**
 * Share format v1 (#4485; apps/desktop/src/renderer/shareCrypto.ts, pinned by scripts/fixtures/share-v1-vector.json):
 * `0x01 | nonce (12) | AES-256-GCM(plaintext) with its 16-byte tag`, the plaintext being
 * `header length (4, big-endian) | header JSON {"n": name, "t": type} | file bytes`.
 */
object ShareSeal {
    private const val VERSION: Byte = 1
    private const val NONCE = 12
    private const val TAG = 16
    /** The sealed limit Nekko Cloud keeps for a link share, with room: a larger blob is refused before decoding. */
    const val MAX_BLOB_CHARS = 14_500_000

    class Refused(message: String) : Exception(message)

    /** Opens a sealed share with the key from its link. Throws [Refused] on a wrong key, a changed byte or an unknown version. */
    fun open(blob: String, key: String): SharedFile {
        if (blob.length > MAX_BLOB_CHARS) throw Refused("too large")
        val bytes = decode(blob)
        val raw = decode(key)
        if (raw.size != 32) throw Refused("bad key")
        if (bytes.size < 1 + NONCE + TAG || bytes[0] != VERSION) throw Refused("Not a share this version can open")
        val plain = try {
            Cipher.getInstance("AES/GCM/NoPadding").run {
                init(Cipher.DECRYPT_MODE, SecretKeySpec(raw, "AES"), GCMParameterSpec(TAG * 8, bytes, 1, NONCE))
                doFinal(bytes, 1 + NONCE, bytes.size - 1 - NONCE)
            }
        } catch (e: Exception) {
            // AES-GCM refuses a changed byte or the wrong key, so a file that opens is the one that was shared.
            throw Refused("does not open")
        }
        if (plain.size < 4) throw Refused("no header")
        val len = ((plain[0].toLong() and 0xFF) shl 24) or ((plain[1].toLong() and 0xFF) shl 16) or
            ((plain[2].toLong() and 0xFF) shl 8) or (plain[3].toLong() and 0xFF)
        if (len > plain.size - 4) throw Refused("header too long")
        val header = runCatching { Json.parseToJsonElement(String(plain, 4, len.toInt(), Charsets.UTF_8)) as? JsonObject }.getOrNull()
            ?: throw Refused("bad header")
        val name = (header["n"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw Refused("no name")
        val type = (header["t"] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
        return SharedFile(name, type, plain.copyOfRange(4 + len.toInt(), plain.size))
    }

    /**
     * Seals [file] as the desktop does. A new share gets a new [key]; a new version of one keeps its key. The nonce is
     * fresh every time (only the pinned vector's test gives one).
     */
    fun seal(file: SharedFile, key: ByteArray, nonce: ByteArray = SyncCrypto.randomBytes(NONCE)): String {
        require(key.size == 32 && nonce.size == NONCE)
        val header = buildJsonObject { put("n", file.name); put("t", file.type) }.toString().toByteArray(Charsets.UTF_8)
        val sealed = Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG * 8, nonce))
            doFinal(java.nio.ByteBuffer.allocate(4 + header.size + file.bytes.size).putInt(header.size).put(header).put(file.bytes).array())
        }
        return SyncCrypto.base64url(byteArrayOf(VERSION) + nonce + sealed)
    }

    private fun decode(text: String): ByteArray {
        if (!text.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '-' || it == '_' }) throw Refused("malformed")
        return runCatching { java.util.Base64.getUrlDecoder().decode(text) }.getOrElse { throw Refused("malformed") }
    }
}

/** What Nekko Cloud answered for `GET /v1/s/<id>`: the sealed bytes and the version they are. */
data class SharedBlob(val id: String, val revision: Long, val blob: String, val access: String, val role: String) {
    override fun toString() = "SharedBlob($id, r$revision, ${blob.length} chars)"
}

enum class SharedStage { DOWNLOAD, UNLOCK, OPEN }

/** Why a shared file did not open, in the loader's words (the desktop's `SharedProblem`, less its desktop-only cases). */
enum class SharedProblem {
    /** A share for certain people, and this phone is signed out (or signed in as no one it admits): 401. */
    SIGN_IN,
    /** Signed in as someone the share does not admit: 403. */
    DENIED,
    /** Stopped, deleted or never there: 410, 404. */
    GONE,
    /** The link's key does not open the bytes, or they changed. */
    DAMAGED,
    /** Nekko Cloud could not be reached or failed; its own words go with it. */
    UNAVAILABLE,
}

class SharedLinkError(val problem: SharedProblem, message: String = problem.name, /** Who a refused share is for: `people`, `org` or `link`. */ val access: String? = null) : Exception(message)

/** What the loader card shows while a link opens, and once it can't. */
data class SharedOpening(
    val link: SharedLink,
    /** The file's name once it is unlocked. */
    val name: String? = null,
    val stage: SharedStage = SharedStage.DOWNLOAD,
    val problem: SharedProblem? = null,
    /** Nekko Cloud's own words, for a problem that has none of ours. */
    val detail: String? = null,
    /** Who a refused share is for: `people`, `org` or `link`. */
    val access: String? = null,
    /** The kept copy, once it opened: Library opens it and the card fades. */
    val opened: String? = null,
)

/** One copy of a shared file kept on this phone, one per share, the newest replacing the last. */
data class SharedCopy(
    /** The share's id (22 URL-safe characters): the only name the copy has on disk. */
    val id: String,
    /** The link's key, kept beside the unlocked bytes it opens, for View on the web. */
    val key: String,
    val name: String,
    val type: String,
    /** Nekko Cloud's `revision` the copy is. */
    val revision: Long,
    /** When it was kept, epoch ms. */
    val keptAt: Double,
    val size: Long,
    /** What the account that opened it may do (#5727); empty on a copy kept before Can edit, which is read-only. */
    val role: String = "",
    /** Digest of the bytes Nekko Cloud has at [revision]. A copy whose bytes differ holds an edit not sent yet. */
    val sent: String = "",
    /** The Library entry this is the shared version of, when this phone shared the file; null for a file someone shared with you. */
    val own: String? = null,
) {
    val link get() = SharedLink(id, key)
    override fun toString() = "SharedCopy($id, r$revision)"
}

object SharedLinks {
    /** Each stage shows at least this long, so the card reads instead of flashing. */
    const val STAGE_MS = 300L
    /** What a row says where a chat's name would be. */
    const val SHARED_WITH_YOU = "Shared with you"
    private const val ENTRY_PREFIX = "shared:"
    const val MAX_NAME = 300

    /** Nekko Cloud's refusal, as the person opening the link should read it. */
    fun problemOf(e: CloudError): SharedProblem = when {
        e.code == "sign-in" || e.status == 401 -> SharedProblem.SIGN_IN
        e.code == "no-access" || e.status == 403 -> SharedProblem.DENIED
        e.code in setOf("not-found", "no-longer-shared") || e.status == 404 || e.status == 410 -> SharedProblem.GONE
        else -> SharedProblem.UNAVAILABLE
    }

    interface Deps {
        /** The sealed file from Nekko Cloud, as the signed-in account or with no account. */
        suspend fun fetch(id: String): SharedBlob
        /** Unlocks [blob] with the link's key (off the main thread in the app). */
        suspend fun unlock(blob: String, key: String): SharedFile
        /** Keeps the unlocked copy and answers its Library entry key. */
        suspend fun keep(link: SharedLink, revision: Long, file: SharedFile, role: String): String
        /** The card moves to [stage]; it waits at least [STAGE_MS] in the app. */
        suspend fun step(stage: SharedStage, name: String?)
    }

    /** Downloads, unlocks and keeps a shared file; answers its Library entry key. Throws a [SharedLinkError] that says why it can't. */
    suspend fun open(link: SharedLink, deps: Deps): String {
        deps.step(SharedStage.DOWNLOAD, null)
        val sealed = try {
            deps.fetch(link.id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: CloudError) {
            throw SharedLinkError(problemOf(e), e.message ?: "", e.access)
        } catch (e: Exception) {
            throw SharedLinkError(SharedProblem.UNAVAILABLE, "Couldn't reach Nekko Cloud. Check your connection.")
        }
        deps.step(SharedStage.UNLOCK, null)
        val file = try {
            deps.unlock(sealed.blob, link.key)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            throw SharedLinkError(SharedProblem.DAMAGED)
        }
        val name = displayName(file.name)
        deps.step(SharedStage.OPEN, name)
        return deps.keep(link, sealed.revision, SharedFile(name, file.type, file.bytes), sealed.role)
    }

    /** The header's name as a row shows it: no folders, no control characters, capped; "file" when nothing is left. */
    fun displayName(name: String): String =
        name.substringAfterLast('/').substringAfterLast('\\').filter { it >= ' ' && it != '\u007f' }.trim().take(MAX_NAME).ifBlank { "file" }

    // ---- Listing the kept copies in Library ----

    private val KIND_BY_EXT = mapOf(
        "md" to "doc", "markdown" to "doc", "txt" to "doc", "pdf" to "doc",
        "html" to "web", "htm" to "web",
        "svg" to "image", "png" to "image", "jpg" to "image", "jpeg" to "image", "gif" to "image", "webp" to "image",
        "mmd" to "diagram", "mermaid" to "diagram", "excalidraw" to "diagram", "drawio" to "diagram",
        "csv" to "data", "json" to "data", "tsv" to "data",
        "doc" to "office", "docx" to "office", "xls" to "office", "xlsx" to "office", "ppt" to "office", "pptx" to "office",
    )
    /** A file whose own name says it is a design (the desktop's `DESIGN_NAME`, artifactsIndex.ts). */
    private val DESIGN_NAME = Regex("""(?:^|[-_. ])(?:designs?|mock-?ups?|mocks?|prototypes?|wireframes?|concepts?|canvas(?:es)?|artboards?)(?=[-_. ]|$)""", RegexOption.IGNORE_CASE)

    /** Library's kind for a shared file, by its name as the desktop's `artifactKind` decides; anything else opens with the system. */
    fun kindOf(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        val kind = KIND_BY_EXT[ext] ?: return "office"
        return if (kind == "web" && DESIGN_NAME.containsMatchIn(name.substringBeforeLast('.'))) "design" else kind
    }

    fun isShared(e: LibraryEntry) = e.key.startsWith(ENTRY_PREFIX)
    fun entryKey(id: String) = ENTRY_PREFIX + id
    fun idOf(e: LibraryEntry): String? = e.key.takeIf { it.startsWith(ENTRY_PREFIX) }?.removePrefix(ENTRY_PREFIX)

    /** A kept copy as one of Library's rows: under its kind, "Shared with you" where a chat's name would be. */
    fun entry(c: SharedCopy) = LibraryEntry(
        key = entryKey(c.id), deviceId = "", device = "", path = "/shared-with-you/${c.id}/${c.name}", title = c.name,
        kind = kindOf(c.name), chat = SHARED_WITH_YOU, modifiedAt = c.keptAt, size = c.size, thumbOnly = false, hasThumb = false,
    )

    /** The kept copies' index with [copy] in place of any older copy of the same share, newest first. */
    fun keep(copies: List<SharedCopy>, copy: SharedCopy): List<SharedCopy> =
        (listOf(copy) + copies.filter { it.id != copy.id }).sortedByDescending { it.keptAt }

    fun encode(copies: List<SharedCopy>): String = buildJsonArray {
        copies.forEach { c ->
            add(buildJsonObject {
                put("id", c.id); put("key", c.key); put("name", c.name); put("type", c.type)
                put("revision", c.revision); put("keptAt", c.keptAt); put("size", c.size)
                if (c.role.isNotEmpty()) put("role", c.role)
                if (c.sent.isNotEmpty()) put("sent", c.sent)
                if (c.own != null) put("own", c.own)
            })
        }
    }.toString()

    /** The index as saved; an entry whose id or key is not a link's is dropped, so no other name reaches the disk. */
    fun decode(text: String?): List<SharedCopy> {
        val list = text?.let { runCatching { Json.parseToJsonElement(it) as? JsonArray }.getOrNull() } ?: return emptyList()
        return list.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            fun str(k: String) = (o[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            fun num(k: String) = (o[k] as? JsonPrimitive)?.takeIf { !it.isString }
            val id = str("id") ?: return@mapNotNull null
            val key = str("key") ?: return@mapNotNull null
            if (SharedLink.parse("nekko-agent://library/shared?id=$id&k=$key") == null) return@mapNotNull null
            SharedCopy(id, key, displayName(str("name").orEmpty()), str("type").orEmpty(), num("revision")?.longOrNull ?: 0,
                num("keptAt")?.doubleOrNull ?: 0.0, num("size")?.longOrNull ?: 0, str("role").orEmpty(), str("sent").orEmpty(), str("own"))
        }.distinctBy { it.id }.sortedByDescending { it.keptAt }
    }
}
