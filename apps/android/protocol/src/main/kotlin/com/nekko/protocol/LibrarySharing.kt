package com.nekko.protocol

import java.io.File
import java.net.URLEncoder
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

// Sharing a Library file from the phone (#5711): the same shares the desktop makes (shareService.ts) and the iPhone's
// LibrarySharing.swift, rule for rule. The file is sealed here with a fresh key, Nekko Cloud gets only the sealed
// bytes, and the key travels in the link after `#`. [CloudShares] makes and changes the shares, [ShareSheet] is what
// the Share sheet draws, and [SharedJoin] is the other side: someone joining a file from its link.

private fun JsonElement?.str(k: String): String? = ((this as? JsonObject)?.get(k) as? JsonPrimitive)?.takeIf { it.isString }?.content
private fun JsonElement?.long(k: String): Long? = ((this as? JsonObject)?.get(k) as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
private fun JsonElement?.list(k: String): List<JsonElement> = ((this as? JsonObject)?.get(k) as? JsonArray).orEmpty()

/** Who can open a share besides the people on it. */
enum class ShareAccess(val wire: String) {
    PEOPLE("people"), ORG("org"), LINK("link");

    companion object {
        fun of(wire: String?) = entries.firstOrNull { it.wire == wire } ?: PEOPLE
    }
}

/** Someone a share is addressed to. The phone adds people as viewers, and leaves a role made elsewhere as it is. */
data class SharePerson(val email: String, val name: String? = null, val role: String = "viewer", val opened: Boolean = false) {
    val displayName: String get() = name?.takeIf { it.isNotBlank() } ?: email
    /** The letter on their face. */
    val initial: String get() = displayName.take(1).uppercase()

    companion object {
        internal fun of(v: JsonElement): SharePerson? {
            val email = v.str("email")?.takeIf { it.isNotEmpty() } ?: return null
            val kept = ((v as JsonObject)["opened"] as? JsonPrimitive)?.booleanOrNull == true
            return SharePerson(email, v.str("name"), v.str("role") ?: "viewer", v.str("openedAt") != null || kept)
        }
    }
}

data class ShareOrg(val id: String, val name: String) {
    companion object {
        internal fun of(v: JsonElement?): ShareOrg? = v.str("id")?.let { ShareOrg(it, v.str("name").orEmpty()) }
    }
}

/** Someone to offer while the owner types: from their organizations, or shared with before. */
data class ShareSuggestion(val email: String, val name: String? = null)

/** What Nekko Cloud says about one of the account's shares. */
internal class ShareDetail(v: JsonObject) {
    val revision = v.long("revision") ?: 0
    val deleted = v.str("deletedAt") != null
    val access = ShareAccess.of(v.str("access"))
    val linkRole = v.str("linkRole") ?: "viewer"
    val org = ShareOrg.of(v["org"])
    val people = v.list("people").mapNotNull(SharePerson::of)
    /** How many of the newly added were emailed. */
    val emailed = (v.long("emailed") ?: 0).toInt()
}

/** What this phone remembers about a file it shared. */
data class ShareRecord(
    val id: String,
    val key: String,
    val revision: Long,
    /** The shared bytes' digest: nothing is sent while the file is the same. */
    val digest: String,
    /** Who is on it, as last heard, for the faces on its card. */
    val people: List<SharePerson> = emptyList(),
) {
    val link get() = SharedLink(id, key)
    override fun toString() = "ShareRecord($id, r$revision)"

    companion object {
        internal fun encode(all: Map<String, ShareRecord>): String? = if (all.isEmpty()) null else buildJsonObject {
            all.forEach { (entry, r) ->
                put(entry, buildJsonObject {
                    put("id", r.id); put("key", r.key); put("revision", r.revision); put("digest", r.digest)
                    put("people", buildJsonArray {
                        r.people.forEach { p -> add(buildJsonObject { put("email", p.email); put("name", p.name); put("role", p.role); put("opened", p.opened) }) }
                    })
                })
            }
        }.toString()

        internal fun decode(text: String?): Map<String, ShareRecord> {
            val all = text?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() } ?: return emptyMap()
            return all.mapNotNull { (entry, v) ->
                val id = v.str("id") ?: return@mapNotNull null
                val key = v.str("key") ?: return@mapNotNull null
                if (!SharedLink.valid(id, key)) return@mapNotNull null
                entry to ShareRecord(id, key, v.long("revision") ?: 0, v.str("digest").orEmpty(), v.list("people").mapNotNull(SharePerson::of))
            }.toMap()
        }
    }
}

/** Where sharing stands for the account (the desktop's `shareGate`). */
enum class ShareGate {
    SIGN_IN,
    /** A plan without sharing. The app says so with no price and no offer. */
    PLAN,
    /** The plan includes it, but Nekko Cloud has it switched off for this account. */
    UNAVAILABLE,
    READY;

    companion object {
        /** Matches the API's write check: Pro and Enterprise store shares, and the account's Library switch is on. */
        fun of(v: CloudSync.View): ShareGate {
            val account = v.account
            return when {
                !v.signedIn || account == null -> SIGN_IN
                account.plan != "pro" && account.plan != "team" -> PLAN
                !account.libraryCloud -> UNAVAILABLE
                else -> READY
            }
        }
    }
}

enum class ShareRefusal { KIND, TOO_LARGE, PICTURE_TOO_LARGE, MISSING }

/** Why a file can't be shared. */
class ShareRefused(val why: ShareRefusal) : Exception(why.name)

/** The file's type and size, by the desktop's rules: text up to 1 MB, pictures up to 8 MB, nothing else yet. */
object ShareableFile {
    private val TYPES = mapOf(
        "html" to "text/html", "htm" to "text/html", "md" to "text/markdown", "markdown" to "text/markdown", "txt" to "text/plain", "csv" to "text/csv",
        "json" to "application/json", "svg" to "image/svg+xml", "mmd" to "text/plain", "mermaid" to "text/plain", "css" to "text/css",
        "js" to "text/javascript", "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "gif" to "image/gif", "webp" to "image/webp",
    )
    const val MAX_TEXT = 1_000_000
    const val MAX_PICTURE = 8_000_000

    fun fileName(e: LibraryEntry) = e.path.substringAfterLast('/').substringAfterLast('\\').ifBlank { e.name }
    fun type(name: String): String? = if ('.' in name) TYPES[name.substringAfterLast('.').lowercase()] else null

    internal fun make(name: String, bytes: ByteArray): SharedFile {
        val type = type(name) ?: throw ShareRefused(ShareRefusal.KIND)
        if (type.startsWith("image/") && type != "image/svg+xml") {
            if (bytes.size > MAX_PICTURE) throw ShareRefused(ShareRefusal.PICTURE_TOO_LARGE)
        } else {
            if (bytes.size > MAX_TEXT) throw ShareRefused(ShareRefusal.TOO_LARGE)
            if (bytes.any { it == 0.toByte() }) throw ShareRefused(ShareRefusal.KIND)
        }
        return SharedFile(name, type, bytes)
    }
}

/** The Terms and Privacy policy versions Create account shows, `<terms>_<privacy>`, as on the share page (`TERMS_SHOWN` in `apps/website/share.js`; its test holds them equal). */
object ShareTerms {
    const val SHOWN = "2026-12-07_2026-12-10"
}

/** What opening an invite came to. */
sealed interface ShareJoin {
    /** The address is known now: fetch the file again. */
    data object Joined : ShareJoin
    /** No account yet: make one, or just open the file. */
    data class Choose(val email: String) : ShareJoin
    /** The sealed file itself. */
    data class File(val blob: SharedBlob) : ShareJoin
}

/** The account's shares made from this phone. [file] answers a Library entry's bytes on disk. Call it from [CloudSync]'s own thread. */
class CloudShares(internal val cloud: CloudSync, private val file: (LibraryEntry) -> File?) {
    private val refreshing = Mutex()

    internal fun record(e: LibraryEntry) = cloud.shareRecord(e.key)

    /** The bytes to share, read and checked off the main thread, with their digest. */
    private suspend fun read(e: LibraryEntry): Pair<SharedFile, String> = withContext(Dispatchers.IO) {
        val bytes = runCatching { file(e)?.readBytes() }.getOrNull() ?: throw ShareRefused(ShareRefusal.MISSING)
        ShareableFile.make(ShareableFile.fileName(e), bytes) to SyncCrypto.base64url(MessageDigest.getInstance("SHA-256").digest(bytes))
    }

    private suspend fun seal(file: SharedFile, key: ByteArray) = withContext(Dispatchers.Default) { ShareSeal.seal(file, key) }

    /** Shares a file for the first time, with the access chosen, and remembers it. */
    internal suspend fun create(e: LibraryEntry, access: ShareAccess, orgId: String?): ShareRecord {
        val (file, digest) = read(e)
        val raw = SyncCrypto.randomBytes(32)
        val blob = seal(file, raw)
        val v = cloud.shareCall("POST", "/v1/shares", buildJsonObject {
            put("blob", blob); put("access", access.wire); put("linkRole", "viewer")
            if (access == ShareAccess.ORG && orgId != null) put("orgId", orgId)
        })
        val id = v.str("id")?.takeIf(SharedLink::validId) ?: throw CloudError("Nekko Cloud didn't say where the file is.")
        return ShareRecord(id, SyncCrypto.base64url(raw), v.long("revision") ?: 1, digest).also { cloud.setShareRecord(e.key, it) }
    }

    /**
     * Brings the shared copy up to the file as this phone has it now, as a new version with the same link. Nothing is
     * sent when the file has not changed. One at a time, so two never send the same change.
     */
    internal suspend fun refresh(e: LibraryEntry): ShareRecord? = refreshing.withLock {
        val record = record(e) ?: return null
        val (file, digest) = read(e)
        if (digest == record.digest) return record
        val blob = seal(file, SyncCrypto.fromBase64url(record.key))
        suspend fun put(revision: Long) = cloud.shareCall("PUT", "/v1/shares/${record.id}", buildJsonObject { put("blob", blob); put("revision", revision) })
            .long("revision") ?: (revision + 1)
        val revision = try {
            put(record.revision)
        } catch (c: CloudError) {
            if (c.code != "conflict") throw c
            // A newer version is there: put this one on top of it, as the desktop does.
            put(detail(record.id).revision)
        }
        // The people may have changed meanwhile, and the share may have been stopped.
        val now = record(e)?.takeIf { it.id == record.id } ?: return null
        now.copy(revision = revision, digest = digest).also { cloud.setShareRecord(e.key, it) }
    }

    /**
     * Brings every file this phone shared up to date with what it last synced.
     * shortcut: reads every shared file each time Library opens, fine for dozens; compare dates if people share hundreds.
     */
    suspend fun refreshAll() {
        val v = cloud.view.value
        if (ShareGate.of(v) != ShareGate.READY) return
        for (e in v.library) if (e.key in v.shares) try {
            refresh(e)
        } catch (c: CancellationException) {
            throw c
        } catch (_: Exception) {
            // It waits for the next time; Share says what is wrong.
        }
    }

    internal suspend fun detail(id: String) = ShareDetail(cloud.shareCall("GET", "/v1/shares/$id"))

    internal suspend fun setAccess(id: String, access: ShareAccess, linkRole: String, orgId: String?) =
        ShareDetail(cloud.shareCall("PUT", "/v1/shares/$id/access", buildJsonObject {
            put("access", access.wire); put("linkRole", linkRole)
            if (access == ShareAccess.ORG && orgId != null) put("orgId", orgId)
        }))

    /** The whole people list. With [title], each newly added person is emailed the link. */
    internal suspend fun setPeople(record: ShareRecord, people: List<SharePerson>, title: String? = null) =
        ShareDetail(cloud.shareCall("PUT", "/v1/shares/${record.id}/people", buildJsonObject {
            put("people", buildJsonArray { people.forEach { p -> add(buildJsonObject { put("email", p.email); put("role", p.role) }) } })
            if (title != null) put("notify", buildJsonObject { put("link", record.link.web); put("title", emailTitle(title)) })
        }))

    internal suspend fun suggest(query: String): Pair<List<ShareSuggestion>, List<ShareOrg>> {
        val v = cloud.shareCall("GET", "/v1/shares/suggest?q=" + URLEncoder.encode(query.take(100), "UTF-8").replace("+", "%20"))
        return v.list("people").mapNotNull { p -> p.str("email")?.let { ShareSuggestion(it, p.str("name")) } } to v.list("orgs").mapNotNull(ShareOrg::of)
    }

    /** Who is on the file, for its card and its Share button. */
    internal suspend fun notePeople(e: LibraryEntry, people: List<SharePerson>) {
        val record = record(e) ?: return
        if (record.people != people) cloud.setShareRecord(e.key, record.copy(people = people))
    }

    /** Drops what this phone knows about a share that is gone, so the file can be shared again. */
    internal suspend fun forget(e: LibraryEntry) = cloud.setShareRecord(e.key, null)

    /** Stops the link at once. The answer turns it back on (Nekko Cloud keeps it 30 days). */
    internal suspend fun stop(e: LibraryEntry): suspend () -> Unit {
        val record = record(e) ?: return {}
        cloud.shareCall("DELETE", "/v1/shares/${record.id}")
        forget(e)
        return {
            cloud.shareCall("POST", "/v1/shares/${record.id}/restore")
            cloud.setShareRecord(e.key, record)
        }
    }

    companion object {
        /** Nekko Cloud takes a title of 120 UTF-16 units; never half a character. */
        internal fun emailTitle(title: String): String =
            title.take(120).let { if (it.isNotEmpty() && it.last().isHighSurrogate()) it.dropLast(1) else it }
    }
}

/** The Share sheet for one Library file: who is on it, who else can open it, and what went wrong. */
class ShareSheet(val entry: LibraryEntry, private val shares: CloudShares) {
    sealed interface Face {
        data object Loading : Face
        data object SignIn : Face
        data object Plan : Face
        data object Unavailable : Face
        /** This file can't be shared: another kind, or too large. */
        data class Refused(val why: ShareRefusal) : Face
        data object Main : Face
        data object Access : Face
        data object Stop : Face
    }

    /** Why the last thing didn't happen. */
    sealed interface Trouble {
        /** Nekko Cloud was never reached, so nothing went. */
        data object Offline : Trouble
        /** It didn't answer, so what happened isn't known. */
        data object NoAnswer : Trouble
        data object Full : Trouble
        /** The share was stopped somewhere else. */
        data object Stopped : Trouble
        /** Nekko Cloud's own words. */
        data class Said(val text: String) : Trouble
    }

    /** What Send did. */
    sealed interface Sent {
        data class Invited(val people: List<SharePerson>) : Sent
        /** They can open it, but this many emails did not go out. */
        data class Unsent(val count: Int) : Sent
        /** Everyone was already on it: the try before had got through after all. */
        data class Shared(val people: List<SharePerson>) : Sent
    }

    data class View(
        val face: Face = Face.Loading,
        val people: List<SharePerson> = emptyList(),
        /** Added here, not sent yet. They get access and their email together. */
        val fresh: Set<String> = emptySet(),
        val access: ShareAccess = ShareAccess.PEOPLE,
        val orgId: String? = null,
        val orgs: List<ShareOrg> = emptyList(),
        val busy: Boolean = false,
        val trouble: Trouble? = null,
        /** Send failed: its button says Try again. */
        val sendFailed: Boolean = false,
        val shared: Boolean = false,
        val email: String? = null,
    ) {
        val freshPeople get() = people.filter { it.email in fresh }
        val org get() = orgs.firstOrNull { it.id == orgId }
    }

    private val mutable = MutableStateFlow(View(shared = shares.record(entry) != null))
    val view: StateFlow<View> = mutable.asStateFlow()
    private val now get() = mutable.value
    private val cloud get() = shares.cloud
    private var linkRole = "viewer"
    /** The last Send got no answer, so it may have gone through. */
    private var unsure = false

    private fun set(change: (View) -> View) = mutable.update { change(it).copy(shared = shares.record(entry) != null, email = cloud.view.value.account?.email) }

    // ---- Opening it ----

    /** Opens the sheet: what the account may do, then who is on the file. Signing in calls it again, so it goes on with the same file. */
    suspend fun load() {
        set { it.copy(trouble = null) }
        // A plan or a switch may have changed since the account was last read.
        if (ShareGate.of(cloud.view.value) !in setOf(ShareGate.SIGN_IN, ShareGate.READY)) quietly { cloud.refresh() }
        val face = when (ShareGate.of(cloud.view.value)) {
            ShareGate.SIGN_IN -> Face.SignIn
            ShareGate.PLAN -> Face.Plan
            ShareGate.UNAVAILABLE -> Face.Unavailable
            ShareGate.READY -> if (ShareableFile.type(ShareableFile.fileName(entry)) == null) Face.Refused(ShareRefusal.KIND) else Face.Main
        }
        val record = shares.record(entry)
        set { it.copy(face = face, people = it.people.ifEmpty { record?.people.orEmpty() }) }
        if (face != Face.Main) return
        run {
            val orgs = shares.suggest("").second
            set { it.copy(orgs = orgs) }
            if (record == null) return@run
            val detail = shares.detail(record.id)
            if (detail.deleted) {
                shares.forget(entry)
                set { it.copy(people = it.freshPeople) }
                return@run
            }
            take(detail)
            // Opening Share brings the shared copy up to the file as it is now.
            shares.refresh(entry)
        }
    }

    private suspend fun quietly(work: suspend () -> Unit) {
        try { work() } catch (c: CancellationException) { throw c } catch (_: Exception) { }
    }

    private suspend fun take(d: ShareDetail) {
        linkRole = d.linkRole
        shares.notePeople(entry, d.people)
        set { v ->
            // The server's list, then the people still waiting for Send.
            val waiting = v.freshPeople.filter { p -> d.people.none { it.email == p.email } }
            v.copy(
                people = d.people + waiting, fresh = waiting.map { it.email }.toSet(), access = d.access, orgId = d.org?.id,
                orgs = if (d.org != null && v.orgs.none { it.id == d.org.id }) v.orgs + d.org else v.orgs,
            )
        }
    }

    /** One thing at a time; false when it failed, with why in [View.trouble] (or on another face). */
    private suspend fun run(work: suspend () -> Unit): Boolean {
        if (now.busy) return false
        set { it.copy(busy = true, trouble = null) }
        return try {
            work()
            true
        } catch (c: CancellationException) {
            throw c
        } catch (e: Exception) {
            failed(e)
            false
        } finally {
            set { it.copy(busy = false) }
        }
    }

    private suspend fun failed(e: Exception) {
        if (e is ShareRefused) return set { it.copy(face = Face.Refused(e.why)) }
        val c = e as? CloudError ?: return set { it.copy(trouble = Trouble.Offline) }
        when {
            c.status == 402 -> set { it.copy(face = Face.Plan) }
            c.status == 401 -> set { it.copy(face = Face.SignIn) }
            // A new share answers 404 while sharing is switched off; a share we made, when it is gone.
            c.status == 404 && shares.record(entry) == null -> set { it.copy(face = Face.Unavailable) }
            c.status == 404 || c.status == 410 -> gone()
            c.status == 413 -> set { it.copy(trouble = Trouble.Full) }
            c.code == CloudError.OFFLINE -> set { it.copy(trouble = Trouble.Offline) }
            // A gateway that gave up says nothing of what happened behind it.
            c.code == CloudError.NO_ANSWER || c.status in setOf(502, 504) -> set { it.copy(trouble = Trouble.NoAnswer) }
            else -> set { it.copy(trouble = Trouble.Said(c.message.orEmpty())) }
        }
    }

    /** The switch going off answers the same as a share that is gone. Only the share itself says which. */
    private suspend fun gone() {
        shares.record(entry)?.id?.let { id ->
            try {
                if (!shares.detail(id).deleted) return set { it.copy(face = Face.Unavailable) }
            } catch (again: CloudError) {
                if (again.status != 404) return set { it.copy(trouble = Trouble.Offline) }
            }
        }
        shares.forget(entry)
        set { it.copy(face = Face.Main, fresh = it.people.map(SharePerson::email).toSet(), access = ShareAccess.PEOPLE, orgId = null, trouble = Trouble.Stopped) }
    }

    // ---- People ----

    /** People to offer for what is typed so far: known ones first, or the address itself once it is whole. */
    suspend fun suggestions(text: String): List<ShareSuggestion> {
        val q = text.trim().lowercase()
        if (q.isEmpty()) return emptyList()
        val found = try {
            shares.suggest(q).first
        } catch (c: CancellationException) {
            throw c
        } catch (_: Exception) {
            emptyList()
        }.filter(::canAdd)
        val typed = ShareSuggestion(q)
        return if (isEmail(q) && canAdd(typed) && found.none { it.email == q }) found + typed else found
    }

    private fun canAdd(s: ShareSuggestion) = s.email != cloud.view.value.account?.email?.lowercase() && now.people.none { it.email == s.email }

    fun add(s: ShareSuggestion) {
        val address = s.email.trim().lowercase()
        if (!isEmail(address) || !canAdd(ShareSuggestion(address))) return
        set { it.copy(people = it.people + SharePerson(address, s.name), fresh = it.fresh + address) }
    }

    /** Takes someone off. For someone already on it, the answer puts them back. */
    suspend fun remove(person: SharePerson): (suspend () -> Boolean)? {
        val record = shares.record(entry)
        if (record == null || person.email in now.fresh) {
            set { v -> v.copy(people = v.people.filter { it.email != person.email }, fresh = v.fresh - person.email) }
            return null
        }
        val went = run { take(shares.setPeople(record, now.people.filter { it.email != person.email && it.email !in now.fresh })) }
        if (!went) return null
        return {
            run {
                val on = shares.detail(record.id).people
                take(shares.setPeople(record, on.filter { it.email != person.email } + person))
            }
        }
    }

    // ---- Who else can open it ----

    fun show(face: Face) = set { it.copy(face = face, trouble = null) }

    /** Chooses who can open it. A file already shared changes at once; a new one is made with it. */
    suspend fun setAccess(access: ShareAccess, orgId: String?) {
        val record = shares.record(entry) ?: return set { it.copy(access = access, orgId = orgId, face = Face.Main) }
        if (run { take(shares.setAccess(record.id, access, linkRole, orgId)) }) set { it.copy(face = Face.Main) }
    }

    // ---- Send, Copy link, Stop ----

    private suspend fun ensure() = shares.record(entry) ?: shares.create(entry, now.access, now.orgId)

    /** Gives the new people access and emails each the link. A failed Send keeps everyone where they are, and Try again sends the same invite. */
    suspend fun send(): Sent? {
        val who = now.freshPeople
        if (who.isEmpty() || now.busy) return null
        var sent: Sent? = null
        val went = run {
            val record = ensure()
            if (unsure) {
                val on = shares.detail(record.id).people.map { it.email }.toSet()
                if (who.all { it.email in on }) sent = Sent.Shared(who)
            }
            val detail = shares.setPeople(record, now.people, if (sent == null) entry.name else null)
            set { it.copy(fresh = emptySet()) }
            take(detail)
            if (sent == null) sent = if (detail.emailed >= who.size) Sent.Invited(who) else Sent.Unsent(who.size - detail.emailed)
        }
        // Still unsure after a retry that never got as far as asking.
        unsure = !went && (now.trouble == Trouble.NoAnswer || (unsure && now.trouble == Trouble.Offline))
        set { it.copy(sendFailed = !went) }
        return sent.takeIf { went }
    }

    /** The file's one link, sharing it first if it isn't. People added but not sent get access, and no email. */
    suspend fun link(): String? {
        var out: String? = null
        run {
            val had = shares.record(entry) != null
            val record = (if (had) shares.refresh(entry) else null) ?: ensure()
            if (now.people.isNotEmpty() && (!had || now.fresh.isNotEmpty())) {
                val detail = shares.setPeople(record, now.people)
                set { it.copy(fresh = emptySet()) }
                take(detail)
            }
            out = record.link.web
        }
        return out
    }

    /** Stops sharing. The answer turns it back on. */
    suspend fun stop(): (suspend () -> Boolean)? {
        var undo: (suspend () -> Unit)? = null
        if (!run { undo = shares.stop(entry) }) return null
        set { it.copy(people = emptyList(), fresh = emptySet(), access = ShareAccess.PEOPLE, orgId = null) }
        val back = undo ?: return null
        return { try { back(); true } catch (c: CancellationException) { throw c } catch (_: Exception) { false } }
    }

    companion object {
        private val EMAIL = Regex("""^[^\s@<>"]{1,64}@[^\s@<>"]+\.[^\s@<>"]{2,}$""")
        /** The whole of an address, as the desktop and Nekko Cloud check it. */
        fun isEmail(text: String) = text.length <= 254 && EMAIL.matches(text)
    }
}

/**
 * Joining a file from its link, inside the app: prove the invited address with an emailed code, then make an account
 * or just open the file (decision 0177). [joined] opens the link again, with the file when joining already handed it over.
 */
class SharedJoin(private val link: SharedLink, private val cloud: CloudSync, private val scope: CoroutineScope, private val joined: (SharedBlob?) -> Unit) {
    enum class Step {
        EMAIL, CODE,
        /** "You're invited": this address has no account yet. */
        CHOOSE,
        /** The address isn't one the file was shared with. */
        WRONG,
        GONE,
    }

    data class View(
        val step: Step = Step.EMAIL,
        val email: String = "",
        val code: String = "",
        val busy: Boolean = false,
        /** Nekko Cloud's own words, or empty when it could not be reached. */
        val error: String? = null,
    ) {
        val canSend get() = !busy && ShareSheet.isEmail(email.trim().lowercase())
    }

    private val mutable = MutableStateFlow(View())
    val view: StateFlow<View> = mutable.asStateFlow()
    /** Proves the address while they choose. Only ever in memory. */
    private var proof = ""

    fun email(text: String) = mutable.update { it.copy(email = text, error = null) }

    /** The code's digits as they are typed; the sixth sends it. */
    fun code(text: String) {
        val digits = text.filter { it in '0'..'9' }.take(6)
        if (mutable.value.busy || digits == mutable.value.code) return
        mutable.update { it.copy(code = digits, error = null) }
        if (digits.length == 6) run {
            proof = cloud.provenEmail(address, digits)
            settle(cloud.joinShare(link.id, proof))
        }
    }

    fun useAnother() {
        proof = ""
        mutable.update { it.copy(step = Step.EMAIL, code = "", error = null) }
    }

    fun sendCode() {
        if (mutable.value.canSend) run {
            cloud.sendCode(address)
            mutable.update { it.copy(step = Step.CODE, code = "") }
        }
    }

    /** Create account and open, or Just open the file. */
    fun choose(account: Boolean) = run { settle(cloud.joinShare(link.id, proof, if (account) "account" else "guest")) }

    private val address get() = mutable.value.email.trim().lowercase()

    private fun settle(join: ShareJoin) {
        if (join is ShareJoin.Choose) return mutable.update { it.copy(step = Step.CHOOSE) }
        proof = ""
        joined((join as? ShareJoin.File)?.blob)
    }

    private fun run(work: suspend () -> Unit) {
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true, error = null) }
        scope.launch {
            try {
                work()
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                val c = e as? CloudError
                when (c?.code) {
                    "no-access" -> mutable.update { it.copy(step = Step.WRONG) }
                    "not-found", "no-longer-shared" -> mutable.update { it.copy(step = Step.GONE) }
                    "invalid-session" -> { useAnother(); mutable.update { it.copy(error = c.message) } }
                    null, CloudError.OFFLINE, CloudError.NO_ANSWER -> mutable.update { it.copy(error = "") }
                    else -> mutable.update { it.copy(error = c.message) }
                }
            } finally {
                mutable.update { it.copy(busy = false, code = if (it.step == Step.CODE && it.error != null) "" else it.code) }
            }
        }
    }
}
