package com.nekko.protocol

import java.net.ConnectException
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.net.UnknownHostException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** The phone's secrets for Nekko Cloud (the app's Keystore-sealed store; never backed up). */
interface CloudSecrets {
    suspend fun get(key: String): String?
    suspend fun set(key: String, value: String?)
}

/** Where the decrypted synced chats are kept to read offline (app storage, never backed up). */
interface CloudFiles {
    suspend fun load(): String?
    suspend fun save(text: String)
    suspend fun remove()
}

/** HTTP for Nekko Cloud and Supabase Auth, so tests answer without a network. Returns (status, body). */
fun interface CloudHTTP {
    suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String>
}

/** A Nekko Cloud refusal in our own words: [message] is what the screen shows. */
class CloudError(
    message: String,
    val status: Int = 0,
    val code: String = "",
    /** Who a refused share is for (`people`, `org` or `link`), when the answer says. */
    val access: String? = null,
) : Exception(message) {
    companion object {
        /** [code] when Nekko Cloud was never reached: nothing was sent. */
        const val OFFLINE = "offline"
        /** [code] when the request may have arrived but no answer came back, so what happened isn't known. */
        const val NO_ANSWER = "no-answer"
    }
}

/** Profile data from GET /v1/account/profile (#4282). */
data class AccountProfile(
    val displayName: String?,
    val marketing: Boolean,
    val productUpdates: Boolean,
)

/** One active sign-in session from GET /v1/account/sessions (#4282). */
data class CloudSession(
    val id: String,
    val label: String?,
    val purpose: String?,
    val createdAt: String,
    val lastUsedAt: String?,
    val isCurrent: Boolean,
    val hasSyncDevice: Boolean,
)

/**
 * Nekko Cloud on the phone (#2835, the iPhone's `CloudSync`): sign in (Supabase Auth proves who you are, the
 * device token comes from Nekko Cloud), join the account's end-to-end encrypted sync with the recovery key or
 * by being approved on a computer, approve a new computer from here (with the join code it shows), and read the
 * synced chats without the computer online. The phone reads sync; it doesn't write chats (they live on the
 * computer that runs them) and never starts a key epoch. It takes a new epoch only from a device its current
 * account record trusts, and only records under the epoch it holds.
 *
 * The crypto is [SyncCrypto] (held to `crates/nekko-sync`'s vectors); the flows match `crates/nekko-cloud`.
 * Call [load] once, then call one operation at a time from one coroutine (the screen's), as the iPhone's
 * main-actor model does.
 */
class CloudSync(
    api: String,
    private val http: CloudHTTP,
    private val secrets: CloudSecrets,
    private val files: CloudFiles?,
    private val deviceLabel: String,
    /** How long to wait before each retry of a brief Nekko Cloud stall, in milliseconds (tests pass tiny waits). */
    private val retryWaits: List<Long> = listOf(500, 2_000),
    /** Where Library files are kept (#4388); null where nothing reads them (most tests). */
    private val library: LibraryFiles? = null,
    /** This phone's agreement key, made on first use (a Keystore key from API 31). */
    private val key: suspend () -> SyncAgreementKey,
) {
    enum class Phase(val wire: String) {
        SIGNED_OUT("signed-out"),
        NEEDS_PLAN("needs-plan"),
        /** Signed in on Pro or Enterprise, but no computer has turned sync on yet. */
        NOT_SET_UP("off"),
        NEEDS_JOIN("needs-join"),
        AWAITING_APPROVAL("awaiting-approval"),
        SYNCING("syncing"),
        IDLE("idle"),
        ERROR("error"),
    }

    @Serializable
    data class Account(val id: String, val email: String, val plan: String, val canSync: Boolean,
        val displayName: String? = null,
        /** Non-null while in the 14-day grace period: ISO-8601 timestamp when the account will be deleted. */
        val closing: String? = null,
        /** The account's `library-cloud` feature (`features` from /v1/auth/me): Library files sync for it. */
        val libraryCloud: Boolean = false,
        /** `library-multiplayer`: files this account shares can be edited together (#5722). Off for everyone until it is switched on. */
        val writingTogether: Boolean = false,
    )

    data class Device(
        val id: String,
        val label: String,
        val fingerprint: String,
        val revoked: Boolean,
        val trusted: Boolean,
        val thisDevice: Boolean,
        /** It asked to join: approve it with the code its screen shows. */
        val askedToJoin: Boolean,
    )

    data class Message(val role: String, val text: String)
    data class Chat(val id: String, val title: String, val updatedAt: Double, val messages: List<Message>, val chatGroup: String? = null, val pinned: Boolean = false)

    /** What the screens show. */
    data class View(
        val account: Account? = null,
        /** The profile's name, colour and icon while signed in, the same as on the person's computers. */
        val look: ProfileLook? = null,
        val signedIn: Boolean = false,
        val phase: Phase = Phase.SIGNED_OUT,
        val devices: List<Device> = emptyList(),
        val chats: List<Chat> = emptyList(),
        val syncing: Boolean = false,
        val error: String? = null,
        val lastSyncAt: Long? = null,
        /** The account already syncs (a key epoch exists on the server). */
        val accountSyncs: Boolean = false,
        /** This phone asked to join and is waiting for a computer to approve it. */
        val waitingForApproval: Boolean = false,
        /** While waiting: the one-time code to type on the computer that approves this phone. */
        val joinCode: String? = null,
        /** The account's computers that publish how to reach them (decision 0128); none while signed out. */
        val reach: List<Reach> = emptyList(),
        val chatGroupNames: Map<String, String> = emptyMap(),
        /** The Library files read from the account's computers, newest change first; none unless Library is on for the account. */
        val library: List<LibraryEntry> = emptyList(),
        /** A sync has finished since this phone started or signed in (the Library page's first load is over). */
        val synced: Boolean = false,
        /** The files this phone shared (#5711), by Library entry key. */
        val shares: Map<String, ShareRecord> = emptyMap(),
    ) {
        fun groupName(chat: Chat): String? = chat.chatGroup?.takeIf { it.isNotBlank() }?.let {
            if (CHAT_GROUP_ID.matches(it)) chatGroupNames[it] else it // Legacy chats stored a name directly.
        }
    }

    /** What survives a relaunch, none of it secret (kept in the sealed store all the same). */
    @Serializable
    internal data class State(
        val account: Account? = null,
        /** The account this phone's keys and chats belong to; kept across sign-out, so signing in to another account forgets them. */
        val keysAccount: String? = null,
        val deviceId: String? = null,
        val keyId: Long? = null,
        val recoveryPublic: String? = null,
        val accountRecord: String? = null,
        val cursor: Long = 0,
        val revisions: Map<String, Long> = emptyMap(),
        val chatGroupsBackfilled: Boolean = false,
        /** The one-time pull from the start for the `library` collection, for phones that had already passed those records (#4388). */
        val libraryBackfilled: Boolean = false,
        val chatGroupNames: Map<String, String> = emptyMap(),
        val waiting: Boolean = false,
        /** Other devices' pin decisions: deviceId → JSON of { chatId: { pinned: Bool, at: Double } }. Applied after each pull (decision 0139). */
        val devicePins: Map<String, String> = emptyMap(),
    )

    private val api = api.trimEnd('/')
    private val apiHost = runCatching { URI(this.api).host }.getOrNull()
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private var state = State()
    private var hasToken = false
    /** The profile's look as last read, with the account and revision it was read at. */
    private var look: SavedLook? = null
    private var hasKeys = false
    private var chats: List<Chat> = emptyList()
    private var devices: List<Device> = emptyList()
    private var syncing = false
    private var error: String? = null
    private var lastSyncAt: Long? = null
    private var joinCode: String? = null
    /** Each computer's `reach` record as its plaintext, by account device id. It holds room secrets, so it has its own sealed slot, not [State]. */
    private var reachRecords: Map<String, String> = emptyMap()
    private var reachDirty = false
    /** The Library files' index (metadata only; bytes and thumbnails are files kept by [library]). */
    private var libraryEntries: Map<String, LibraryEntry> = emptyMap()
    private val previewKeys = mutableMapOf<String, String>()
    private var libraryDirty = false
    /** Each share's id and key, so Copy link gives the same link every time. Sealed in their own slot, and gone with the account's keys. */
    private var shareRecords: Map<String, ShareRecord> = emptyMap()
    private var synced = false
    /** The newest key epoch on the server. */
    private var remoteKeyId: Long? = null
    /** The device the current token is bound to, per the server. */
    private var boundDevice: String? = null
    /** The (token, key epoch) Nekko Cloud last accepted this phone's epoch proof for. */
    private var proven: Pair<String, Long>? = null
    private var supabase: Pair<String, String>? = null

    private val mutable = MutableStateFlow(View())
    val view: StateFlow<View> = mutable.asStateFlow()

    /** Read what was saved: the sign-in, the keys' epoch, the synced chats. */
    suspend fun load() {
        state = secrets.get(STATE)?.let { runCatching { json.decodeFromString(State.serializer(), it) }.getOrNull() } ?: State()
        hasToken = secrets.get(TOKEN) != null
        look = secrets.get(LOOK)?.let { runCatching { json.decodeFromString(SavedLook.serializer(), it) }.getOrNull() }
        hasKeys = state.keyId?.let { keyring(it) } != null
        joinCode = if (state.waiting) secrets.get(JOIN_CODE) else null
        chats = decodeChats(files?.load())
        libraryEntries = LibraryRecords.decodeIndex(library?.loadIndex()).associateBy { it.key }
        previewKeys.clear()
        libraryEntries.values.forEach { file -> file.objectId?.let { previewKeys[it] = file.key } }
        shareRecords = ShareRecord.decode(secrets.get(SHARES))
        reachRecords = secrets.get(REACH)?.let { runCatching { (json.parseToJsonElement(it) as JsonObject).mapValues { e -> (e.value as JsonPrimitive).content } }.getOrNull() } ?: emptyMap()
        publish()
    }

    private val signedIn get() = state.account != null && hasToken

    private fun phase(): Phase = when {
        !signedIn -> Phase.SIGNED_OUT
        state.account?.canSync != true -> Phase.NEEDS_PLAN
        syncing -> Phase.SYNCING
        hasKeys -> if (error == null) Phase.IDLE else Phase.ERROR
        state.waiting -> Phase.AWAITING_APPROVAL
        remoteKeyId != null -> Phase.NEEDS_JOIN
        else -> Phase.NOT_SET_UP
    }

    private fun publish() {
        mutable.value = View(
            account = state.account, look = if (signedIn) look?.look?.let(ProfileLook::from) ?: ProfileLook.FIRST else null, signedIn = signedIn, phase = phase(), devices = devices, chats = chats, syncing = syncing,
            chatGroupNames = if (signedIn) state.chatGroupNames else emptyMap(),
            error = error, lastSyncAt = lastSyncAt, accountSyncs = remoteKeyId != null, waitingForApproval = state.waiting, joinCode = joinCode,
            // Signing out takes the account's computers away; they come back from the kept records on the next sign-in.
            reach = if (signedIn && hasKeys) reachList() else emptyList(),
            library = if (signedIn && hasKeys && libraryOn()) libraryEntries.values.sortedByDescending { it.modifiedAt } else emptyList(),
            synced = synced,
            shares = if (signedIn) shareRecords else emptyMap(),
        )
    }

    /** Library is read and kept only when the account can sync and its `library-cloud` feature is on. */
    private fun libraryOn() = signedIn && state.account?.canSync == true && state.account?.libraryCloud == true

    /** Delete every Library file, thumbnail and the index from this phone. */
    private suspend fun clearLibrary() {
        libraryEntries = emptyMap()
        previewKeys.clear()
        libraryDirty = false
        library?.clear()
    }

    private fun reachList(): List<Reach> =
        reachRecords.values.mapNotNull { FleetLink.parseReach(it.toByteArray(Charsets.UTF_8)) }.filter { !it.deleted }.sortedBy { it.name.lowercase() }

    /**
     * What the account HELLO needs (decision 0128): null while signed out, not joined, or when this phone's id or the
     * account's ids can't be carried in a HELLO. Call it just before dialing; it reads the current epoch's keyring.
     */
    suspend fun accountIdentity(): AccountIdentity? {
        if (!signedIn) return null
        val accountId = state.account?.id ?: return null
        val deviceId = state.deviceId ?: return null
        val epoch = state.keyId?.takeIf { it in 1..0xFFFF_FFFFL && it <= Int.MAX_VALUE } ?: return null
        val kr = keyring(epoch) ?: return null
        return runCatching {
            // Fails on an id that may not travel in associated data; nothing is sent then.
            FleetLink.helloAad(accountId, epoch.toInt(), deviceId)
            AccountIdentity(AccountKeyring(kr.bytes), accountId, epoch.toInt(), deviceId)
        }.getOrNull()
    }

    /** A short code for this phone's key, to tell devices apart in the list. */
    suspend fun fingerprint(): String? = runCatching { SyncCrypto.fingerprint(key().publicKeyX963) }.getOrNull()

    // ---- Sign-in ----

    suspend fun sendCode(email: String) {
        val (url, anon) = supabaseConfig()
        request("POST", "$url/auth/v1/otp", buildJsonObject { put("email", email); put("create_user", true) }, headers = anonHeaders(anon))
    }

    suspend fun verifyCode(email: String, code: String) = finishSignIn(provenEmail(email, code))

    /**
     * Checks an emailed code and answers the short-lived access token that proves the address. It signs nobody in:
     * [verifyCode] trades it for a session, and joining a shared file sends it with the share ([joinShare]).
     */
    internal suspend fun provenEmail(email: String, code: String): String {
        val (url, anon) = supabaseConfig()
        val body = buildJsonObject { put("type", "email"); put("email", email); put("token", code) }
        val v = try {
            request("POST", "$url/auth/v1/verify", body, headers = anonHeaders(anon))
        } catch (e: CloudError) {
            if (e.status == 403 || e.status == 400) throw CloudError("That code didn't work. Check it, or send a new one.", e.status, e.code)
            throw e
        }
        return v.str("access_token")?.takeIf { it.isNotEmpty() } ?: throw CloudError("Supabase didn't return a session.")
    }

    /** The browser sign-in: open [OAuthStart.url], then pass the callback with [OAuthStart.verifier] to [finishOAuth]. */
    class OAuthStart(val url: String, val verifier: String) {
        override fun toString() = "OAuthStart($url, ..)"
    }

    suspend fun oauthStart(provider: String): OAuthStart {
        if (provider !in OAUTH_PROVIDERS) throw CloudError("That sign-in isn't offered.")
        val (url, _) = supabaseConfig()
        val verifier = SyncCrypto.base64url(SyncCrypto.randomBytes(32))
        val q = listOf(
            "provider" to provider, "redirect_to" to OAUTH_REDIRECT,
            "code_challenge" to SyncCrypto.pkceChallenge(verifier), "code_challenge_method" to "s256",
        ).joinToString("&") { (k, v) -> "$k=${URLEncoder.encode(v, "UTF-8")}" }
        return OAuthStart("$url/auth/v1/authorize?$q", verifier)
    }

    suspend fun finishOAuth(callback: String, verifier: String) {
        val code = runCatching { URI(callback).rawQuery }.getOrNull().orEmpty().split('&')
            .map { it.substringBefore('=') to URLDecoder.decode(it.substringAfter('=', ""), "UTF-8") }
            .firstOrNull { it.first == "code" }?.second?.takeIf { it.isNotEmpty() }
            // Not the callback's own text: only fixed wording is shown.
            ?: throw CloudError("Sign-in didn't finish. Try again.")
        val (url, anon) = supabaseConfig()
        val v = request("POST", "$url/auth/v1/token?grant_type=pkce", buildJsonObject { put("auth_code", code); put("code_verifier", verifier) }, headers = anonHeaders(anon))
        finishSignIn(v.str("access_token").orEmpty())
    }

    internal suspend fun finishSignIn(accessToken: String) {
        if (accessToken.isEmpty()) throw CloudError("Supabase didn't return a session.")
        val v = request("POST", path("/v1/auth/session"), buildJsonObject { put("accessToken", accessToken); put("label", deviceLabel) })
        adoptSession(v)
    }

    /** What a completed sign-in ends in, however it was proved (an emailed code, a provider or a passkey): the token and the account. */
    private suspend fun adoptSession(v: JsonObject) {
        val token = v.str("token") ?: throw CloudError("Nekko Cloud sent no token.")
        val a = account(v["account"])
        val old = state.keysAccount ?: state.account?.id
        if (old != null && old != a.id) {
            // Another account's keys and chats never mix with this one's.
            forgetKeys()
            state = State()
            devices = emptyList()
            remoteKeyId = null
        }
        if (look != null && look?.account != a.id) keepLook(null)
        secrets.set(TOKEN, token)
        hasToken = true
        state = state.copy(account = a, keysAccount = a.id)
        save()
        runCatching { refresh() }
        publish()
    }

    // ---- Passkeys (#4649, decision 0176) ----
    // The same routes the web page uses. A passkey sign-in is exactly a completed email code: a device token and the
    // account, never a sync device or key (the join step after it is unchanged).

    /** GET /v1/account/passkeys: the list, and whether to offer one now or remind on the account page. */
    suspend fun passkeyState(): PasskeyState = Passkeys.state(request("GET", path("/v1/account/passkeys"), token = token()))

    /** POST /v1/account/passkeys/options: a challenge to add a passkey to the signed-in account. */
    suspend fun passkeyRegistrationChallenge(): PasskeyChallenge =
        Passkeys.challenge(request("POST", path("/v1/account/passkeys/options"), JsonObject(emptyMap()), token = token()), Passkeys.Kind.CREATE)

    /** POST /v1/account/passkeys: stores the new passkey's public key. [responseJson] is Credential Manager's registrationResponseJson. */
    suspend fun passkeyFinishRegistration(challenge: PasskeyChallenge, responseJson: String, name: String): Passkey {
        val v = request("POST", path("/v1/account/passkeys"), Passkeys.registrationBody(challenge.challengeId, responseJson, name), token = token())
        return (v["passkey"]?.let(Passkeys::passkey)) ?: throw CloudError("Nekko Cloud sent no passkey.")
    }

    /** POST /v1/auth/passkey/options (public): a challenge to sign in; the person's device picks the account. */
    suspend fun passkeySignInChallenge(): PasskeyChallenge =
        Passkeys.challenge(request("POST", path("/v1/auth/passkey/options"), JsonObject(emptyMap())), Passkeys.Kind.GET)

    /** POST /v1/auth/passkey/verify (public): trades the signed answer for this phone's token, like a completed email code. */
    suspend fun passkeyFinishSignIn(challenge: PasskeyChallenge, responseJson: String) {
        adoptSession(request("POST", path("/v1/auth/passkey/verify"), Passkeys.signInBody(challenge.challengeId, responseJson, deviceLabel)))
    }

    /** DELETE /v1/account/passkeys/:id. The email code still works. */
    suspend fun removePasskey(id: String) { request("DELETE", path("/v1/account/passkeys/${URLEncoder.encode(id, "UTF-8")}"), token = token()) }

    /** PATCH /v1/account/passkeys/:id. */
    suspend fun renamePasskey(id: String, name: String) {
        request("PATCH", path("/v1/account/passkeys/${URLEncoder.encode(id, "UTF-8")}"), buildJsonObject { put("name", name.trim().take(60)) }, token = token())
    }

    /** POST /v1/account/passkeys/prompt: "offered" (the step was shown, so it never returns) or "later" (the reminder waits 30 days; the second time for good). */
    suspend fun passkeyPrompt(action: String) {
        require(action == "offered" || action == "later")
        request("POST", path("/v1/account/passkeys/prompt"), buildJsonObject { put("action", action) }, token = token())
    }

    suspend fun signOut() {
        val t = secrets.get(TOKEN)
        secrets.set(TOKEN, null)
        hasToken = false
        state = state.copy(keysAccount = state.keysAccount ?: state.account?.id, account = null, libraryBackfilled = false)
        devices = emptyList()
        boundDevice = null
        proven = null
        synced = false
        // Library files leave with the sign-in; the next sign-in reads them again.
        clearLibrary()
        keepLook(null)
        save()
        if (t != null) runCatching { request("DELETE", path("/v1/auth/session"), token = t) }
    }

    // ---- Account management (/v1/account/*) ----

    /** GET /v1/account/profile -- display name and email consent state. Needs #4282. */
    suspend fun accountProfile(): AccountProfile {
        val t = token()
        val v = request("GET", path("/v1/account/profile"), token = t)
        return AccountProfile(
            displayName = v.str("displayName"),
            marketing = v.bool("marketing") ?: false,
            productUpdates = v.bool("productUpdates") ?: false,
        )
    }

    /** Optional display-only first name; never infer one from the email address. */
    suspend fun greetingFirstName(): String? {
        val id = view.value.account?.id ?: return null
        if (!view.value.signedIn) return null
        val t = token()
        val profile = accountProfile()
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        if (view.value.account?.id != id || secrets.get(TOKEN) != t) return null
        return profile.displayName?.trim()?.takeWhile { !it.isWhitespace() }?.ifEmpty { null }
    }

    /** PUT /v1/account/profile -- update display name or consent toggles. Needs #4282. */
    suspend fun updateProfile(displayName: String? = null, marketing: Boolean? = null, productUpdates: Boolean? = null) {
        val t = token()
        val body = buildJsonObject {
            if (displayName != null) put("displayName", displayName.trim().take(100))
            if (marketing != null) put("marketing", marketing)
            if (productUpdates != null) put("productUpdates", productUpdates)
        }
        request("PUT", path("/v1/account/profile"), body, token = t)
    }

    /** GET /v1/account/sessions -- list active sign-in tokens. Needs #4282. */
    suspend fun accountSessions(): List<CloudSession> {
        val t = token()
        val v = request("GET", path("/v1/account/sessions"), token = t)
        return v.arr("sessions").mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            CloudSession(
                id = o.str("id") ?: return@mapNotNull null,
                label = o.str("label"),
                purpose = o.str("purpose"),
                createdAt = o.str("createdAt") ?: "",
                lastUsedAt = o.str("lastUsedAt"),
                isCurrent = o.bool("isCurrent") ?: false,
                hasSyncDevice = o.bool("hasSyncDevice") ?: false,
            )
        }
    }

    /** DELETE /v1/account/sessions/:id -- revoke one other token. Needs #4282. */
    suspend fun revokeSession(sessionId: String) {
        val t = token()
        request("DELETE", path("/v1/account/sessions/$sessionId"), token = t)
    }

    /** POST /v1/account/sessions/revoke-others -- revoke every token except this one. Needs #4282. */
    suspend fun revokeOtherSessions(): Int {
        val t = token()
        val v = request("POST", path("/v1/account/sessions/revoke-others"), token = t)
        return v.long("revoked")?.toInt() ?: 0
    }

    /**
     * GET /v1/account/export -- GDPR data export. The server returns a JSON attachment; this method
     * reads the raw HTTP bytes through [http] and returns them. Needs #4282.
     * Rate-limited to 3 per hour by the server (429 -> CloudError).
     */
    suspend fun exportDataBytes(): ByteArray {
        val t = token()
        val (status, body) = http.send("GET", path("/v1/account/export"), mapOf("Authorization" to "Bearer $t"), null)
        if (status !in 200..299) {
            val code = runCatching { (json.parseToJsonElement(body) as? JsonObject)?.str("error") }.getOrNull() ?: ""
            if (status == 429) throw CloudError("Export is rate-limited. Try again in an hour.", status, code)
            throw CloudError("Export failed. Try again in a moment.", status, code)
        }
        return body.toByteArray(Charsets.UTF_8)
    }

    /**
     * POST /v1/account/closure -- cancels billing, revokes all tokens and starts a 14-day grace period.
     * Returns the ISO-8601 `deleteAt` timestamp.
     * Signs out locally: the server revoked all tokens, so no further API calls are possible without re-signing in.
     * Needs #4282.
     */
    suspend fun closeAccount(): String {
        val t = token()
        val v = request("POST", path("/v1/account/closure"), token = t)
        val deleteAt = v.str("deleteAt") ?: throw CloudError("Server sent no deletion date.")
        // Server revoked all tokens including ours. Clear local credentials.
        signOut()
        return deleteAt
    }

    /**
     * POST /v1/account/closure/cancel -- reopen the account during the grace period.
     * Accepts tokens that belong to a closing account (the server uses "*" authenticate).
     * Needs #4282.
     */
    suspend fun cancelClosure() {
        val t = token()
        request("POST", path("/v1/account/closure/cancel"), token = t)
        // Refresh to clear the closing state from the view.
        runCatching { refresh() }
        publish()
    }

    /**
     * DELETE /v1/account -- immediate hard-delete; sign out locally first so credentials are
     * cleared even if the server call fails. The server revokes all tokens, destroys cloud machines
     * and queues the Supabase user for deletion.
     */
    suspend fun deleteAccount() {
        val t = secrets.get(TOKEN)
        // Clear local credentials immediately: the account is gone regardless of the server answer.
        secrets.set(TOKEN, null)
        hasToken = false
        state = State()
        devices = emptyList()
        remoteKeyId = null
        boundDevice = null
        proven = null
        forgetKeys()
        keepLook(null)
        save()
        if (t != null) {
            try {
                http.send("DELETE", path("/v1/account"), mapOf("Authorization" to "Bearer $t"), null)
            } catch (_: Exception) { /* best effort; local credentials are already cleared */ }
        }
    }

    // ---- State from the server ----

    suspend fun refresh() {
        val t = token()
        val me = request("GET", path("/v1/auth/me"), token = t)
        state = state.copy(account = account(me["account"]))
        readLook((me["account"] as? JsonObject)?.get("lookRev")?.let { it as? JsonPrimitive }?.longOrNull, t)
        val remote = request("GET", path("/v1/sync/state"), token = t)
        // A number the server sends that doesn't fit is treated as missing, never trapped on.
        remoteKeyId = remote.epoch("currentKeyId")
        boundDevice = remote.str("device")
        val trusted = accountRecord(state.accountRecord)?.devices?.map { it.id }?.toSet().orEmpty()
        devices = remote.arr("devices").mapNotNull { d ->
            val o = d as? JsonObject ?: return@mapNotNull null
            val id = o.str("id") ?: return@mapNotNull null
            val pk = o.str("publicKey")?.let { runCatching { SyncCrypto.fromBase64url(it) }.getOrNull() } ?: ByteArray(0)
            Device(
                id = id, label = o.str("label") ?: "Device", fingerprint = SyncCrypto.fingerprint(pk),
                revoked = o["revokedAt"].present(), trusted = id in trusted, thisDevice = id == state.deviceId, askedToJoin = o["joinTag"].present(),
            )
        }
        save()
    }

    @Serializable
    private data class SavedLook(val account: String, val rev: Long, val look: JsonObject)

    private suspend fun keepLook(next: SavedLook?) {
        look = next
        secrets.set(LOOK, next?.let { json.encodeToString(SavedLook.serializer(), it) })
    }

    /**
     * Reads the profile's look when the account says it moved. A failure keeps the one shown; the next refresh
     * tries again. An older Nekko Cloud sends no [rev].
     */
    private suspend fun readLook(rev: Long?, token: String) {
        val id = state.account?.id ?: return
        if (rev == null || rev <= 0 || look?.let { it.account == id && it.rev == rev } == true) return
        val v = try {
            request("GET", path("/v1/account/profile"), token = token)
        } catch (_: CloudError) {
            return
        }
        val read = v["look"] as? JsonObject ?: return
        val got = (v["lookRev"] as? JsonPrimitive)?.longOrNull ?: return
        if (ProfileLook.from(read) == null || state.account?.id != id || secrets.get(TOKEN) != token) return
        keepLook(SavedLook(id, got, read))
    }

    // ---- Joining ----

    /** Register this phone with a join code and wait for a computer to approve it. The code ([View.joinCode]) is typed on that computer. */
    suspend fun requestJoin() {
        val t = token()
        refresh()
        val accountId = state.account?.id ?: throw CloudError("Sign in first.")
        val code = secrets.get(JOIN_CODE)?.let { runCatching { SyncCrypto.JoinCode.parse(it) }.getOrNull() }
            ?: SyncCrypto.JoinCode.generate().also { secrets.set(JOIN_CODE, it.text) }
        joinCode = code.text
        val device = key()
        ensureDevice(t, code.tag(accountId, device.publicKeyX963))
        state = state.copy(waiting = true)
        save()
        refresh()
    }

    /** Join with the recovery key: open the current epoch's recovery wrap, check that epoch's account record names this recovery key, then add this phone. */
    suspend fun restore(recoveryKey: String) {
        val t = token()
        val rk = try { SyncCrypto.RecoveryKey.parse(recoveryKey) } catch (_: SyncCrypto.Failure) {
            throw CloudError("That isn't a valid recovery key. Check it for typos.")
        }
        refresh()
        val accountId = state.account?.id ?: throw CloudError("Sign in first.")
        val current = remoteKeyId ?: throw CloudError("This account doesn't sync yet. Turn sync on on your computer first.")
        val (device, deviceId) = ensureDevice(t, null)
        val ring = request("GET", path("/v1/sync/keyrings/$current"), token = t)
        val keyring = try {
            SyncCrypto.openRecovery(rk, accountId, current, ring.str("recoveryWrap").orEmpty())
        } catch (_: SyncCrypto.Failure) {
            throw CloudError("That recovery key doesn't belong to this account.")
        }
        state = state.copy(recoveryPublic = SyncCrypto.base64url(SyncCrypto.recoveryAgreementKey(rk).publicKeyX963))
        // Never invent a record: without the account's own, the other devices would be dropped.
        val (record, oid, rev) = fetchAccount(t, keyring, accountId, current)
            ?: throw CloudError("Nekko Cloud didn't send this account's record. Try again in a moment.")
        val wrap = SyncCrypto.wrapKeyring(keyring, accountId, current, deviceId, device.publicKeyX963, deviceId, device)
        val proof = SyncCrypto.base64url(SyncCrypto.epochProof(keyring, current))
        try {
            request("PUT", path("/v1/sync/keyrings/$current/wraps/$deviceId"), buildJsonObject { put("wrap", wrap); put("proof", proof) }, token = t)
            proven = t to current
        } catch (e: CloudError) {
            if (e.code != "wrap-exists") throw e
        }
        holdEpoch(current, keyring, record, oid, rev)
        prove(t, current)
        state = state.copy(waiting = false)
        save()
        val me = TrustedDevice(deviceId, SyncCrypto.base64url(device.publicKeyX963), deviceLabel)
        updateAccount(t) { it.add(me) }
        sync()
    }

    /** On this phone, approve a computer that asked to join, with the join code its screen shows. */
    suspend fun approve(deviceId: String, code: String) {
        val t = token()
        val joinCode = try { SyncCrypto.JoinCode.parse(code) } catch (_: SyncCrypto.Failure) {
            throw CloudError("Type the 16-character code the computer shows.")
        }
        sync()
        val accountId = state.account?.id
        val current = state.keyId
        val kr = current?.let { keyring(it) }
        if (accountId == null || current == null || kr == null) throw CloudError("This phone doesn't sync yet.")
        val remote = request("GET", path("/v1/sync/state"), token = t)
        val d = remote.arr("devices").firstOrNull { (it as? JsonObject)?.str("id") == deviceId } as? JsonObject
        val pk = d?.str("publicKey")?.let { runCatching { SyncCrypto.fromBase64url(it) }.getOrNull() }
        if (d == null || pk == null) throw CloudError("That device isn't on this account.")
        if (d["revokedAt"].present()) throw CloudError("That device was removed.")
        val label = d.str("label") ?: "the computer"
        // The key Nekko Cloud shows must be the one the code was made for; a swapped key fails here.
        val tag = d.str("joinTag")?.let { runCatching { SyncCrypto.fromBase64url(it) }.getOrNull() } ?: ByteArray(0)
        if (!joinCode.verifies(accountId, pk, tag)) throw CloudError("That code doesn't match $label. Check the code on that computer and type it again.")
        val joining = TrustedDevice(deviceId, SyncCrypto.base64url(pk), d.str("label").orEmpty())
        updateAccount(t) { it.add(joining) }
        val wrap = SyncCrypto.wrapForJoin(kr, accountId, current, deviceId, pk, joinCode)
        prove(t, current)
        request("PUT", path("/v1/sync/keyrings/$current/wraps/$deviceId"), buildJsonObject { put("wrap", wrap) }, token = t)
        refresh()
        publish()
    }

    // ---- Sync (read) ----

    suspend fun sync() {
        val t = token()
        syncing = true
        publish()
        try {
            refresh()
            if (state.keyId != null && remoteKeyId == null) {
                // Everything synced was deleted (on a computer, or by the server).
                forgetKeys()
                resetSync()
                throw CloudError("Everything synced was deleted from Nekko Cloud.")
            }
            if (!hasKeys) {
                if (!finishJoin(t)) return // still waiting to be approved
            } else {
                // Signed in again since this phone registered: bind the new token to it.
                ensureDevice(t, null)
            }
            val remote = remoteKeyId ?: 0
            val mine = state.keyId ?: 0
            if (remote < mine) throw CloudError("Nekko Cloud reports an older sync key than this phone holds. Nothing was synced.")
            if (remote > mine && !adopt(t, remote)) return
            // Library switched off for the account: keep nothing, leave no trace.
            if (!libraryOn() && (libraryEntries.isNotEmpty() || state.libraryBackfilled)) {
                clearLibrary()
                state = state.copy(libraryBackfilled = false)
            }
            val backfillLibrary = libraryOn() && !state.libraryBackfilled
            if (!state.chatGroupsBackfilled || backfillLibrary) state = state.copy(cursor = 0)
            for (attempt in 0 until 3) {
                if (pull(t)) {
                    if (!state.chatGroupsBackfilled || backfillLibrary) {
                        state = state.copy(chatGroupsBackfilled = true, libraryBackfilled = state.libraryBackfilled || backfillLibrary)
                        save()
                    }
                    break
                }
                refresh()
                if (!adopt(t, remoteKeyId ?: 0)) return
            }
            error = null
            synced = true
            lastSyncAt = System.currentTimeMillis()
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            // Removed from sync on another device: its Library files go too.
            if (e is CloudError && e.message == REMOVED) clearLibrary()
            error = (e as? CloudError)?.message ?: "Couldn't sync. Try again."
            throw e
        } finally {
            syncing = false
            publish()
        }
    }

    /**
     * One sync for the background loop: nothing unless this phone is signed in and joined (it never starts a join or
     * a sign-in), and no error escapes: the screens read [View.error]. True when it synced.
     */
    suspend fun syncQuietly(): Boolean {
        if (!signedIn || !hasKeys || syncing || state.account?.canSync != true) return false
        return try {
            sync()
            true
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            false
        }
    }

    /** The keyring a computer wrapped to this phone with its join code, once approved. */
    private suspend fun finishJoin(t: String): Boolean {
        val accountId = state.account?.id ?: return false
        val deviceId = state.deviceId ?: return false
        val code = secrets.get(JOIN_CODE)?.let { runCatching { SyncCrypto.JoinCode.parse(it) }.getOrNull() } ?: return false
        val current = remoteKeyId ?: return false
        val device = key()
        val me = SyncCrypto.base64url(device.publicKeyX963)
        // The approval may predate a rotation: look back a few epochs, then catch up through the chain.
        for (k in current downTo maxOf(1, current - 4)) {
            val ring = request("GET", path("/v1/sync/keyrings/$k"), token = t)
            val w = ring.str("wrap") ?: continue
            val kr = runCatching { SyncCrypto.unwrapJoin(device, accountId, k, deviceId, code, w) }.getOrNull() ?: continue
            val found = fetchAccount(t, kr, accountId, k) ?: return false
            if (!found.first.lists(deviceId, me)) return false
            holdEpoch(k, kr, found.first, found.second, found.third)
            secrets.set(JOIN_CODE, null)
            joinCode = null
            state = state.copy(waiting = false)
            save()
            return if (k < current) adopt(t, current) else true
        }
        return false
    }

    /**
     * Move to a newer key epoch, one at a time: each keyring only from a wrap made by a device the record of the
     * epoch this phone holds trusts, and only once that epoch's own record lists this phone. False while the new
     * epoch's record isn't written yet.
     */
    private suspend fun adopt(t: String, target: Long): Boolean {
        val accountId = state.account?.id
        val deviceId = state.deviceId
        if (accountId == null || deviceId == null) throw CloudError("This phone has no sync keys.")
        val device = key()
        val me = SyncCrypto.base64url(device.publicKeyX963)
        while (true) {
            val mine = state.keyId ?: break
            if (mine >= target) break
            val next = mine + 1
            val trusted = accountRecord(state.accountRecord)?.takeIf { it.epoch == mine }
                ?: throw CloudError("This phone hasn't read the account record yet.")
            val ring = request("GET", path("/v1/sync/keyrings/$next"), token = t)
            val w = ring.str("wrap") ?: throw CloudError(REMOVED)
            val kr = trusted.devices.firstNotNullOfOrNull { d ->
                val pk = runCatching { SyncCrypto.fromBase64url(d.publicKey) }.getOrNull() ?: return@firstNotNullOfOrNull null
                runCatching { SyncCrypto.unwrapKeyring(device, accountId, next, deviceId, d.id, pk, w) }.getOrNull()
            } ?: throw CloudError("A new sync key came from a device this phone doesn't trust. It was refused.")
            val (record, oid, rev) = fetchAccount(t, kr, accountId, next) ?: return false
            if (!record.lists(deviceId, me)) throw CloudError(REMOVED)
            holdEpoch(next, kr, record, oid, rev)
        }
        return true
    }

    // Keep ordinary deltas and empty-cache restores to one HTTP request. On a replay with
    // offline pictures, resolve the entire page before committing even the first sequence.
    private suspend fun pullPage(t: String, replay: Boolean): JsonObject {
        val url = "/v1/sync/pull?since=${state.cursor}&limit=200"
        val skip = !libraryOn() || library == null
        val defer = skip || replay
        val page = request("GET", path(if (defer) "$url&previews=defer" else url), token = t)
        if (!defer || skip || page.bool("previewBatches") != true) return page
        val rows = page.arr("objects").filterIsInstance<JsonObject>()
        val markers = rows.filter { it.str("collection") == "library-preview" && it.str("blob") == null }
        val missing = markers.filter { row ->
            val id = row.str("objectId")
            val entry = previewKeys[id]?.let { libraryEntries[it] }
            entry == null || !entry.hasThumb || entry.previewRevision != row.long("revision") ||
                rows.any { it.str("collection") == "library" && it.str("objectId") == id && it.long("revision") != state.revisions[id] }
        }
        if (missing.isEmpty()) return page
        val filled = mutableMapOf<JsonObject, JsonObject>()
        for (chunk in missing.chunked(32)) {
            val body = buildJsonObject { put("objectIds", buildJsonArray { chunk.forEach { add(JsonPrimitive(it.str("objectId"))) } }) }
            val batch = request("POST", path("/v1/sync/previews"), body, token = t).arr("objects").filterIsInstance<JsonObject>()
            for (marker in chunk) {
                // A concurrent replacement or deletion can win between requests. Refetch
                // the normal page at the same cursor, never skip a missing offline still.
                val match = batch.firstOrNull { candidate ->
                    candidate.str("blob") != null && marker.all { (k, v) -> candidate[k] == v }
                } ?: return request("GET", path(url), token = t)
                filled[marker] = match
            }
        }
        return JsonObject(page + ("objects" to JsonArray(rows.map { filled[it] ?: it })))
    }

    /** Pull and apply everything new. False when it stopped at a record under a newer key epoch than this phone holds (it stays unread until then). */
    private suspend fun pull(t: String): Boolean {
        val accountId = state.account?.id ?: return true
        val byId = chats.associateBy { it.id }.toMutableMap()
        val replay = state.cursor == 0L && libraryEntries.values.any { it.hasThumb && it.previewRevision > 0 }
        try {
            while (true) {
                val page = pullPage(t, replay)
                if (state.account?.id != accountId) return false
                val objects = page.arr("objects")
                for (e in objects) {
                    val o = e as? JsonObject ?: continue
                    val kid = o.long("keyId")
                    if (kid != null && kid > (state.keyId ?: 0)) return false
                    apply(o, accountId, byId)
                    o.long("seq")?.let { state = state.copy(cursor = maxOf(state.cursor, it)) }
                }
                state = state.copy(cursor = maxOf(state.cursor, page.long("next") ?: state.cursor))
                if (page.bool("more") != true || objects.isEmpty()) return true
            }
        } finally {
            applyMergedPins(byId)
            chats = byId.values.sortedByDescending { it.updatedAt }
            if (reachDirty) {
                reachDirty = false
                secrets.set(REACH, JsonObject(reachRecords.mapValues { JsonPrimitive(it.value) }).toString())
            }
            files?.save(encodeChats(chats))
            if (libraryDirty) {
                libraryDirty = false
                library?.saveIndex(LibraryRecords.encodeIndex(libraryEntries.values))
            }
            save()
        }
    }

    /** Open one pulled object. Only records under the epoch this phone holds count; anything that doesn't open, or isn't newer than a revision seen (a rollback), is ignored. */
    private suspend fun apply(o: JsonObject, accountId: String, byId: MutableMap<String, Chat>) {
        val collection = o.str("collection") ?: return
        val oid = o.str("objectId") ?: return
        val rev = o.long("revision")?.takeIf { it >= 1 } ?: return
        val kid = o.epoch("keyId")?.takeIf { it == state.keyId } ?: return
        val blob = o.str("blob") ?: return
        // The preview and file share an opaque id, not a revision sequence.
        if (collection == "library-preview") {
            val files = library ?: return
            if (!libraryOn() || blob.length > 22_000) return
            val kr = keyring(kid) ?: return
            val parent = state.revisions[oid] ?: return
            // Upgrade previously indexed files once without downloading their originals.
            if (oid !in previewKeys) {
                for (entry in libraryEntries.values) {
                    if (entry.objectId != null) continue
                    val local = LibraryRecords.localId(entry.deviceId, entry.path)
                    previewKeys[SyncCrypto.objectId(kr, "library", local)] = entry.key
                }
            }
            val entry = libraryEntries[previewKeys[oid] ?: return] ?: return
            if (rev <= entry.previewRevision || entry.thumbOnly) return
            val plain = runCatching { SyncCrypto.openRecord(kr, accountId, kid, collection, oid, rev, blob) }.getOrNull() ?: return
            val v = runCatching { json.parseToJsonElement(plain.toString(Charsets.UTF_8)) as? JsonObject }.getOrNull() ?: return
            if (v.long("v") != 1L || v.long("fileRevision") != parent) return
            val url = v.str("thumb")?.takeIf { it.length <= 12_000 } ?: return
            val thumb = LibraryRecords.thumbBytes(url) ?: return
            files.putThumbnail(entry.key, thumb)
            libraryEntries = libraryEntries + (entry.key to entry.copy(hasThumb = true, previewRevision = rev, objectId = oid))
            libraryDirty = true
            return
        }
        val backfillChat = !state.chatGroupsBackfilled && collection == "chat"
        state.revisions[oid]?.let { if (it > rev || (it == rev && !backfillChat)) return }
        val kr = keyring(kid) ?: return
        when (collection) {
            "account" -> {
                val (record, _, _) = runCatching { openAccount(o, kr, accountId, kid) }.getOrNull() ?: return
                keepAccount(record, oid, rev)
                val me = state.deviceId
                if (me != null && !record.trusts(me)) throw CloudError(REMOVED)
                return
            }
            "chat" -> {
                val plain = runCatching { SyncCrypto.openRecord(kr, accountId, kid, collection, oid, rev, blob) }.getOrNull() ?: return
                val v = runCatching { json.parseToJsonElement(plain.toString(Charsets.UTF_8)) as? JsonObject }.getOrNull() ?: return
                val c = v["chat"] as? JsonObject
                if (v.bool("deleted") == true) {
                    byId.keys.firstOrNull { runCatching { SyncCrypto.objectId(kr, "chat", it) }.getOrNull() == oid }?.let { byId.remove(it) }
                } else if (c != null && c.str("id") != null &&
                    // The record must be the one filed under this chat's id: the server can't swap chats.
                    runCatching { SyncCrypto.objectId(kr, "chat", c.str("id")!!) }.getOrNull() == oid
                ) {
                    val chat = chat(c)
                    val had = byId[chat.id]
                    if (had == null || chat.updatedAt >= had.updatedAt) byId[chat.id] = chat
                } else {
                    return
                }
            }
            "chat-group" -> {
                val plain = runCatching { SyncCrypto.openRecord(kr, accountId, kid, collection, oid, rev, blob) }.getOrNull() ?: return
                val v = runCatching { json.parseToJsonElement(plain.toString(Charsets.UTF_8)) as? JsonObject }.getOrNull() ?: return
                val id = v.str("id")?.takeIf { CHAT_GROUP_ID.matches(it) } ?: return
                if (v.long("v") != 1L || runCatching { SyncCrypto.objectId(kr, collection, id) }.getOrNull() != oid) return
                val name = v.str("name")?.trim()?.takeIf { it.codePointCount(0, it.length) in 1..40 }
                state = state.copy(chatGroupNames = if (name == null || v.bool("deleted") == true) {
                    state.chatGroupNames - id
                } else state.chatGroupNames + (id to name))
            }
            "reach" -> {
                // A computer's own record (decision 0128): it must open, be in shape, and hash back to the object id it is filed under.
                val plain = runCatching { SyncCrypto.openRecord(kr, accountId, kid, collection, oid, rev, blob) }.getOrNull() ?: return
                val r = FleetLink.parseReach(plain) ?: return
                if (runCatching { SyncCrypto.objectId(kr, "reach", r.deviceId) }.getOrNull() != oid) return
                // Never our own id: this phone is not a computer to dial.
                if (r.deviceId == state.deviceId) return
                reachRecords = if (r.deleted) reachRecords - r.deviceId else reachRecords + (r.deviceId to plain.toString(Charsets.UTF_8))
                reachDirty = true
            }
            "pins" -> {
                // Per-device pins record (decision 0139): store other devices' pin decisions for LWW merge in pull.
                val plain = runCatching { SyncCrypto.openRecord(kr, accountId, kid, collection, oid, rev, blob) }.getOrNull() ?: return
                val v = runCatching { json.parseToJsonElement(plain.toString(Charsets.UTF_8)) as? JsonObject }.getOrNull() ?: return
                if (v.long("v") != 1L) return
                val deviceId = v.str("deviceId")?.takeIf { it.isNotEmpty() } ?: return
                if (runCatching { SyncCrypto.objectId(kr, "pins", "pins-$deviceId") }.getOrNull() != oid) return
                // Skip own device's pins record — built from summaries on the computer side.
                if (deviceId == state.deviceId) return
                val pinsVal = v["pins"] as? JsonObject ?: return
                state = state.copy(devicePins = state.devicePins + (deviceId to pinsVal.toString()))
            }
            "library" -> {
                // Only while Library is on for the account (#4388), and only where there is somewhere to keep it.
                val files = library
                if (files == null || !libraryOn()) return
                val plain = runCatching { SyncCrypto.openRecord(kr, accountId, kid, collection, oid, rev, blob) }.getOrNull() ?: return
                val rec = LibraryRecords.parse(plain) ?: return
                val local = when (rec) {
                    is LibraryRecord.File -> LibraryRecords.localId(rec.entry.deviceId, rec.entry.path)
                    is LibraryRecord.Deleted -> LibraryRecords.localId(rec.deviceId, rec.path)
                }
                // The record must be the one filed under this file's id: the server can't swap one file for another.
                if (runCatching { SyncCrypto.objectId(kr, "library", local) }.getOrNull() != oid) return
                try {
                    when (rec) {
                        is LibraryRecord.File -> {
                            // The bytes go to disk now and are not kept in memory.
                            files.put(rec.entry.key, rec.data, rec.thumb)
                            previewKeys[oid] = rec.entry.key
                            libraryEntries = libraryEntries + (rec.entry.key to rec.entry.copy(objectId = oid))
                        }
                        is LibraryRecord.Deleted -> {
                            val key = LibraryRecords.key(rec.deviceId, rec.path)
                            files.remove(key)
                            previewKeys.remove(oid)
                            libraryEntries = libraryEntries - key
                        }
                    }
                } catch (e: java.io.IOException) {
                    throw CloudError("Couldn't save a Library file on this phone.")
                }
                libraryDirty = true
            }
            else -> return
        }
        state = state.copy(revisions = state.revisions + (oid to rev))
    }

    /** Merge every device's pins record last-writer-wins (newest `at`; larger deviceId on a tie) and apply the
     *  winning `pinned` value to chats that exist in [byId] (decision 0139). */
    private fun applyMergedPins(byId: MutableMap<String, Chat>) {
        if (state.devicePins.isEmpty()) return
        data class PinWinner(val pinned: Boolean, val at: Double, val deviceId: String)
        val merged = mutableMapOf<String, PinWinner>()
        for ((deviceId, pinJson) in state.devicePins) {
            val entries = runCatching { json.parseToJsonElement(pinJson) as? JsonObject }.getOrNull() ?: continue
            for ((chatId, entry) in entries) {
                val e = entry as? JsonObject ?: continue
                val pinned = e.bool("pinned") ?: continue
                val at = (e["at"] as? JsonPrimitive)?.doubleOrNull ?: continue
                val cur = merged[chatId]
                if (cur == null || at > cur.at || (at == cur.at && deviceId > cur.deviceId)) {
                    merged[chatId] = PinWinner(pinned, at, deviceId)
                }
            }
        }
        for ((chatId, m) in merged) {
            val c = byId[chatId] ?: continue
            if (c.pinned != m.pinned) byId[chatId] = c.copy(pinned = m.pinned)
        }
    }

    // ---- The account record ----

    internal data class TrustedDevice(val id: String, val publicKey: String, val label: String)

    /** The sealed account record of one key epoch: the recovery key's public half and the trusted devices. */
    internal data class AccountRecord(val epoch: Long, val recoveryPublic: String, val devices: List<TrustedDevice>) {
        fun trusts(id: String) = devices.any { it.id == id }
        fun lists(id: String, publicKey: String) = devices.any { it.id == id && it.publicKey == publicKey }
        fun add(d: TrustedDevice) = copy(devices = devices.filterNot { it.id == d.id } + d)
    }

    /** Open an epoch's account record and check it: the right object, the epoch it claims, the pinned recovery key, and not older than one seen. */
    private fun openAccount(o: JsonObject, kr: SyncCrypto.Keyring, accountId: String, epoch: Long): Triple<AccountRecord, String, Long> {
        val bad = CloudError("Nekko Cloud sent an account record that doesn't check out.")
        val oid = SyncCrypto.objectId(kr, "account", accountLocalId(epoch))
        val rev = o.long("revision")?.takeIf { it >= 1 } ?: throw bad
        if (o.str("collection") != "account" || o.str("objectId") != oid || o.long("keyId") != epoch) throw bad
        val plain = runCatching { SyncCrypto.openRecord(kr, accountId, epoch, "account", oid, rev, o.str("blob").orEmpty()) }.getOrNull() ?: throw bad
        val record = accountRecord(plain.toString(Charsets.UTF_8))?.takeIf { it.epoch == epoch } ?: throw bad
        // The recovery key's public half never changes; a record naming another one is refused.
        state.recoveryPublic?.let { if (it != record.recoveryPublic) throw bad }
        state.revisions[oid]?.let { if (it > rev) throw CloudError("Nekko Cloud sent an older account record than this phone has seen.") }
        return Triple(record, oid, rev)
    }

    /** An epoch's account record, out of feed order. Null while it isn't written yet. */
    private suspend fun fetchAccount(t: String, kr: SyncCrypto.Keyring, accountId: String, epoch: Long): Triple<AccountRecord, String, Long>? {
        val oid = SyncCrypto.objectId(kr, "account", accountLocalId(epoch))
        return try {
            openAccount(request("GET", path("/v1/sync/objects/account/$oid"), token = t), kr, accountId, epoch)
        } catch (e: CloudError) {
            if (e.status == 404) null else throw e
        }
    }

    private suspend fun keepAccount(record: AccountRecord, oid: String, revision: Long) {
        state = state.copy(
            recoveryPublic = record.recoveryPublic,
            accountRecord = accountRecordJson(record),
            revisions = state.revisions + (oid to maxOf(state.revisions[oid] ?: 0, revision)),
        )
        save()
    }

    /** Hold a keyring as the current epoch and forget older ones: records under an older epoch are never accepted again. */
    private suspend fun holdEpoch(epoch: Long, kr: SyncCrypto.Keyring, record: AccountRecord, oid: String, revision: Long) {
        val old = state.keyId
        secrets.set(keyringSlot(epoch), SyncCrypto.base64url(kr.bytes))
        state = state.copy(keyId = epoch)
        hasKeys = true
        keepAccount(record, oid, revision)
        if (old != null && old < epoch) for (k in 1..old) secrets.set(keyringSlot(k), null)
    }

    /**
     * Change the current epoch's account record: apply [change] to the newest one and push it. Never builds one
     * from nothing (that would drop every other device), and never takes the server's word for an older revision.
     */
    private suspend fun updateAccount(t: String, change: (AccountRecord) -> AccountRecord) {
        val accountId = state.account?.id
        val k = state.keyId
        val kr = k?.let { keyring(it) }
        if (accountId == null || k == null || kr == null) throw CloudError("This phone doesn't sync yet.")
        val oid = SyncCrypto.objectId(kr, "account", accountLocalId(k))
        repeat(3) {
            val record = accountRecord(state.accountRecord)?.takeIf { it.epoch == k }?.let(change)
                ?: throw CloudError("This phone hasn't read the account record yet. Sync, then try again.")
            val seen = state.revisions[oid] ?: 0
            val revision = seen + 1
            val blob = SyncCrypto.sealRecord(kr, accountId, k, "account", oid, revision, accountRecordJson(record).toByteArray(Charsets.UTF_8))
            val obj = buildJsonObject { put("collection", "account"); put("objectId", oid); put("revision", revision); put("keyId", k); put("blob", blob) }
            prove(t, k)
            val res = request("POST", path("/v1/sync/push"), buildJsonObject { put("objects", buildJsonArray { add(obj) }) }, token = t)
            val r = res.arr("results").firstOrNull() as? JsonObject
            when (r?.str("status")) {
                "ok" -> {
                    keepAccount(record, oid, revision)
                    return
                }
                "conflict" -> {
                    if ((r.long("revision") ?: 0) < seen) throw CloudError("Nekko Cloud sent an older account record than this phone has seen.")
                    fetchAccount(t, kr, accountId, k)?.let { (rec, o, rev) -> keepAccount(rec, o, rev) }
                }
                else -> throw CloudError("Couldn't save the account's device list.")
            }
        }
        throw CloudError("Couldn't save the account's device list.")
    }

    // ---- Helpers ----

    /**
     * This phone's key and registered id. Registers (again) when this sign-in's token isn't bound to it yet, so
     * removing the phone always ends the token it uses.
     */
    private suspend fun ensureDevice(t: String, joinTag: ByteArray?): Pair<SyncAgreementKey, String> {
        val device = key()
        val known = state.deviceId
        if (known != null && boundDevice == known && joinTag == null) return device to known
        val body = buildJsonObject {
            put("publicKey", SyncCrypto.base64url(device.publicKeyX963))
            put("label", deviceLabel)
            if (joinTag != null) put("joinTag", SyncCrypto.base64url(joinTag))
        }
        val v = try {
            request("POST", path("/v1/sync/devices"), body, token = t)
        } catch (e: CloudError) {
            when (e.code) {
                "token-has-device" -> throw CloudError("This sign-in already belongs to another device. Sign out and in again.", e.status, e.code)
                "device-revoked" -> {
                    forgetKeys()
                    resetSync()
                    throw CloudError("This phone was removed from sync. Set sync up again to add it back.", e.status, e.code)
                }
                else -> throw e
            }
        }
        val id = v.str("deviceId") ?: throw CloudError("Nekko Cloud didn't register this phone.")
        if (known != null && known != id) throw CloudError("Nekko Cloud gave this phone a different id. Sign out and in again.")
        state = state.copy(deviceId = id)
        boundDevice = id
        save()
        return device to id
    }

    private suspend fun keyring(id: Long): SyncCrypto.Keyring? =
        secrets.get(keyringSlot(id))?.let { runCatching { SyncCrypto.Keyring(SyncCrypto.fromBase64url(it)) }.getOrNull() }

    /** Show Nekko Cloud this sign-in holds the epoch's keyring, once per (token, epoch). Changing keys, devices or data needs it. */
    private suspend fun prove(t: String, keyId: Long) {
        if (proven == t to keyId) return
        val kr = keyring(keyId) ?: throw CloudError("This phone has no sync keys.")
        request("POST", path("/v1/sync/keyrings/$keyId/proof"), buildJsonObject { put("proof", SyncCrypto.base64url(SyncCrypto.epochProof(kr, keyId))) }, token = t)
        proven = t to keyId
    }

    private suspend fun forgetKeys() {
        proven = null
        for (k in 1..maxOf(1, state.keyId ?: 1)) secrets.set(keyringSlot(k), null)
        hasKeys = false
        secrets.set(JOIN_CODE, null)
        joinCode = null
        secrets.set(SHARES, null)
        shareRecords = emptyMap()
        secrets.set(REACH, null)
        reachRecords = emptyMap()
        reachDirty = false
        chats = emptyList()
        files?.remove()
        synced = false
        clearLibrary()
        library?.forget()
    }

    /** Forget sync (keys already gone), keeping the sign-in. */
    private suspend fun resetSync() {
        state = State(account = state.account, keysAccount = state.account?.id)
        save()
    }

    /** Forget this phone's sync: keys, synced chats and sign-in (Settings → Forget everything). */
    suspend fun forgetAll() {
        forgetKeys()
        secrets.set(VISITOR, null)
        keepLook(null)
        secrets.set(TOKEN, null)
        hasToken = false
        state = State()
        devices = emptyList()
        remoteKeyId = null
        boundDevice = null
        save()
    }

    private suspend fun save() {
        secrets.set(STATE, json.encodeToString(State.serializer(), state))
        publish()
    }

    /**
     * `GET /v1/s/<id>`: a shared file's sealed bytes (#4729). Sent as the signed-in account, so a share for certain
     * people opens for someone it admits; signed out, with no Authorization header at all, so a share anyone with the
     * link may open opens and a restricted one answers 401 `sign-in`.
     *
     * With the share page's [ticket] it is the file already opened there; a ticket that is spent falls back to asking.
     * An address proven without an account ([joinShare], "Just open the file") left a visitor token: it is asked when
     * signed out, or when the account isn't one the share admits, and forgotten once it has run out.
     */
    suspend fun fetchShare(id: String, ticket: String? = null): SharedBlob {
        if (!SharedLink.validId(id)) throw CloudError("That isn't a share link.", 404, "not-found")
        val redeemed = ticket?.let {
            try {
                request("POST", path("/v1/s/$id/redeem"), buildJsonObject { put("ticket", it) })
            } catch (_: CloudError) {
                null
            }
        }
        return shared(id, redeemed ?: askForShare(id))
    }

    private suspend fun askForShare(id: String): JsonObject {
        val url = path("/v1/s/$id")
        val visitor = secrets.get(VISITOR)
        val t = if (signedIn) secrets.get(TOKEN) else null
        if (t != null) try {
            return request("GET", url, token = t)
        } catch (refused: CloudError) {
            if (visitor == null || refused.code !in setOf("no-access", "sign-in")) throw refused
            return asVisitor(url, visitor) ?: throw refused
        }
        if (visitor != null) try {
            return request("GET", url, token = visitor)
        } catch (e: CloudError) {
            if (e.status != 401) throw e
            secrets.set(VISITOR, null)
        }
        return request("GET", url)
    }

    /** The share as the visitor, or null when it doesn't admit them either. */
    private suspend fun asVisitor(url: String, visitor: String): JsonObject? = try {
        request("GET", url, token = visitor)
    } catch (e: CloudError) {
        if (e.status != 401 && e.status != 403) throw e
        if (e.status == 401) secrets.set(VISITOR, null)
        null
    }

    /**
     * Opens an invite with a proven address (`POST /v1/s/<id>/open`, decision 0177). An address with an account signs
     * this phone in to it. One without chooses an account (`as: "account"`, with the Terms shown) or just the file
     * (`"guest"`). A phone already signed in stays in the account it has: the join then only leaves a visitor token,
     * since another account's sign-in would forget this one's keys and chats.
     */
    internal suspend fun joinShare(id: String, accessToken: String, choice: String? = null): ShareJoin {
        fun body(remember: Boolean) = buildJsonObject {
            put("accessToken", accessToken)
            put("label", deviceLabel)
            if (remember) put("remember", true)
            if (choice != null) put("as", choice)
            if (choice == "account") put("terms", ShareTerms.SHOWN)
        }
        val url = path("/v1/s/$id/open")
        var v = request("POST", url, body(signedIn), retries = false)
        // Asked only of a page that remembers its visitor: this app has no use for the name, so it asks without.
        if (v.bool("profile") == true) v = request("POST", url, body(false), retries = false)
        if (v.bool("choose") == true) return ShareJoin.Choose(v.str("email").orEmpty())
        if (v.str("blob") != null) return ShareJoin.File(shared(id, v))
        val token = v.str("token") ?: throw CloudError("Nekko Cloud sent no file.")
        if (token.startsWith("visitor_")) secrets.set(VISITOR, token) else adoptSession(v)
        return ShareJoin.Joined
    }

    /** A call to the account's own shares ([CloudShares]). A change is sent once: sent twice, it could make two shares or lose who was emailed. */
    internal suspend fun shareCall(method: String, p: String, body: JsonObject? = null): JsonObject =
        request(method, path(p), body, token = token(), retries = method == "GET")

    /**
     * A ticket for a file's live room (`POST /v1/s/:id/live`, #5722). Nekko Cloud hands one out only while editing
     * together is on for the file's owner; [view] asks to watch. Someone let in without an account asks as they opened it.
     */
    internal suspend fun liveTicket(id: String, view: Boolean, resume: LiveResume?): LiveTicket {
        val t = (if (signedIn) secrets.get(TOKEN) else null) ?: secrets.get(VISITOR) ?: throw LiveRefused(401)
        val v = try {
            request("POST", path("/v1/s/$id/live"), buildJsonObject {
                if (view) put("view", true)
                if (resume != null) put("resume", buildJsonObject { put("epoch", resume.epoch); put("seq", resume.seq) })
            }, token = t, retries = false)
        } catch (e: CloudError) {
            throw if (e.status in 400..499) LiveRefused(e.status) else e
        }
        return LiveTicket(v.str("ticket") ?: throw LiveRefused(404), v.str("url") ?: throw LiveRefused(404), v.str("protocol") ?: throw LiveRefused(404))
    }

    internal fun shareRecord(key: String): ShareRecord? = shareRecords[key]

    internal suspend fun setShareRecord(key: String, record: ShareRecord?) {
        shareRecords = if (record == null) shareRecords - key else shareRecords + (key to record)
        secrets.set(SHARES, ShareRecord.encode(shareRecords))
        publish()
    }

    private fun shared(id: String, v: JsonObject): SharedBlob {
        val blob = v.str("blob")?.takeIf { it.isNotEmpty() && it.length <= ShareSeal.MAX_BLOB_CHARS }
            ?: throw CloudError("Nekko Cloud sent no file.")
        return SharedBlob(id, v.long("revision") ?: 0, blob, v.str("access").orEmpty(), v.str("role").orEmpty())
    }

    private suspend fun token(): String = secrets.get(TOKEN) ?: throw CloudError("Sign in to Nekko Cloud first.")

    private fun path(p: String) = api + p

    private fun anonHeaders(anon: String) = mapOf("apikey" to anon, "Authorization" to "Bearer $anon")

    private suspend fun supabaseConfig(): Pair<String, String> {
        supabase?.let { return it }
        val v = try {
            request("GET", path("/v1/auth/config"))
        } catch (e: CloudError) {
            if (e.code == "sign-in-not-configured") throw CloudError("Nekko Cloud sign-in isn't switched on yet.", e.status, e.code)
            throw e
        }
        val url = v.str("supabaseUrl")
        val anon = v.str("supabaseAnonKey")
        if (url == null || anon == null) throw CloudError("Nekko Cloud sent no sign-in settings.")
        return (url.trimEnd('/') to anon).also { supabase = it }
    }

    /**
     * One request. Only Nekko Cloud's own API is retried (a sign-in code sent twice would send two emails), and
     * only when nothing reached it (a failed connect) or it said it couldn't do the work right now (502–504),
     * as on the desktop (#3186). A 5xx never shows the server's own text, only ours.
     */
    private suspend fun request(method: String, url: String, body: JsonObject? = null, token: String? = null, headers: Map<String, String> = emptyMap(), retries: Boolean = true): JsonObject {
        val h = headers.toMutableMap()
        if (token != null) h["Authorization"] = "Bearer $token"
        if (body != null) h["Content-Type"] = "application/json"
        val waits = ArrayDeque(if (runCatching { URI(url).host }.getOrNull() == apiHost) retryWaits else emptyList())
        // Nothing arrived, so asking again is always safe.
        fun unsent(e: Exception) = e is ConnectException || e is UnknownHostException
        var status: Int
        var text: String
        while (true) {
            val answer = try {
                http.send(method, url, h, body?.toString())
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                if (unsent(e) && waits.isNotEmpty()) {
                    delay(waits.removeFirst())
                    continue
                }
                throw CloudError("Couldn't reach Nekko Cloud. Check your connection.", code = if (unsent(e)) CloudError.OFFLINE else CloudError.NO_ANSWER)
            }
            status = answer.first
            text = answer.second
            if (retries && status in 502..504 && waits.isNotEmpty()) {
                delay(waits.removeFirst())
                continue
            }
            break
        }
        val v = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: JsonObject(emptyMap())
        if (status !in 200..299) {
            val code = v.str("error") ?: v.str("error_code") ?: ""
            val busy = status in 502..504 || (status >= 500 && code in setOf("unavailable", "database-unavailable", "busy"))
            val message = when {
                code == "account-not-available" -> "Nekko Cloud is invite-only for now. This account isn't on the list yet."
                busy -> "Nekko Cloud is busy right now. Try again in a moment."
                status >= 500 -> "Nekko Cloud ran into a problem. Try again in a moment."
                else -> v.str("message") ?: v.str("msg") ?: when (status) {
                    402 -> "Sync needs a Pro or Enterprise plan."
                    401 -> "You're signed out of Nekko Cloud."
                    else -> "Nekko Cloud answered $status."
                }
            }
            throw CloudError(message, status, code, v.str("access"))
        }
        return v
    }

    companion object {
        val OAUTH_PROVIDERS = listOf("apple", "github", "google")
        /** Where the browser comes back to (the app's `nekko-agent` scheme; allowed in Supabase's redirect list). */
        const val OAUTH_REDIRECT = "nekko-agent://cloud-callback"
        const val REMOVED = "This phone was removed from sync on another device."

        internal const val TOKEN = "cloud.token"
        internal const val STATE = "cloud.state"
        internal const val JOIN_CODE = "cloud.joinCode"
        /** The account's computers' `reach` records: room secrets, sealed in their own slot. */
        internal const val REACH = "cloud.reach"
        internal const val SHARES = "cloud.shares"
        /** A proven address with no account: it opens files shared with that address for 30 days, and nothing else. */
        internal const val VISITOR = "cloud.visitor"
        /** The profile's look, with the account and revision it was read at. */
        internal const val LOOK = "cloud.look"
        internal fun keyringSlot(epoch: Long) = "cloud.keyring.$epoch"

        internal fun accountLocalId(epoch: Long) = "epoch-$epoch"

        internal fun accountRecord(text: String?): AccountRecord? {
            val v = text?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() } ?: return null
            if (v.long("v") != 2L) return null
            val e = v.epoch("epoch") ?: return null
            val rp = v.str("recoveryPublic") ?: return null
            val devices = v.arr("devices").mapNotNull { d ->
                val o = d as? JsonObject ?: return@mapNotNull null
                TrustedDevice(o.str("id") ?: return@mapNotNull null, o.str("publicKey") ?: return@mapNotNull null, o.str("label").orEmpty())
            }
            return AccountRecord(e, rp, devices)
        }

        internal fun accountRecordJson(r: AccountRecord): String = buildJsonObject {
            put("v", 2)
            put("epoch", r.epoch)
            put("recoveryPublic", r.recoveryPublic)
            put("devices", buildJsonArray { r.devices.forEach { d -> add(buildJsonObject { put("id", d.id); put("publicKey", d.publicKey); put("label", d.label) }) } })
        }.toString()

        internal fun account(v: JsonElement?): Account {
            val o = v as? JsonObject
            val closingObj = o?.get("closing") as? JsonObject
            val deleteAt = closingObj?.str("deleteAt")
            return Account(
                id = o?.str("id").orEmpty(),
                email = o?.str("email").orEmpty(),
                plan = o?.str("plan") ?: "free",
                canSync = o?.bool("canSync") ?: false,
                displayName = o?.str("displayName"),
                closing = deleteAt,
                libraryCloud = (o?.get("features") as? JsonObject)?.bool("library-cloud") ?: false,
                writingTogether = (o?.get("features") as? JsonObject)?.bool("library-multiplayer") ?: false,
            )
        }

        private val CHAT_GROUP_ID = Regex("g_[a-z0-9]{6,32}")

        internal fun chat(c: JsonObject): Chat {
            val messages = c.arr("messages").mapNotNull { m ->
                val o = m as? JsonObject ?: return@mapNotNull null
                val text = o.str("content") ?: o.str("text") ?: ""
                if (text.isEmpty()) null else Message(o.str("role") ?: "assistant", text)
            }
            return Chat(c.str("id").orEmpty(), c.str("title") ?: "Chat", (c["updatedAt"] as? JsonPrimitive)?.doubleOrNull ?: 0.0, messages, c.str("chatGroup"), c.bool("pinned") ?: false)
        }

        internal fun encodeChats(chats: List<Chat>): String = buildJsonArray {
            chats.forEach { c ->
                add(buildJsonObject {
                    put("id", c.id); put("title", c.title); put("updatedAt", c.updatedAt); put("pinned", c.pinned)
                    c.chatGroup?.let { put("chatGroup", it) }
                    put("messages", buildJsonArray { c.messages.forEach { m -> add(buildJsonObject { put("role", m.role); put("content", m.text) }) } })
                })
            }
        }.toString()

        internal fun decodeChats(text: String?): List<Chat> =
            (text?.let { runCatching { Json.parseToJsonElement(it) as? JsonArray }.getOrNull() } ?: JsonArray(emptyList())).mapNotNull { (it as? JsonObject)?.let(::chat) }

        private fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        private fun JsonObject.long(k: String): Long? = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
        private fun JsonObject.bool(k: String): Boolean? = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
        private fun JsonObject.arr(k: String): List<JsonElement> = (this[k] as? JsonArray).orEmpty()
        /** A key epoch: a whole number from 1 to 2³²−1, else missing (never trapped on). */
        private fun JsonObject.epoch(k: String): Long? = long(k)?.takeIf { it in 1..0xFFFF_FFFFL }
        private fun JsonElement?.present(): Boolean = this != null && this !is JsonNull
    }
}

/**
 * Keeps the account's `reach` records fresh while the app is open (decision 0128): one sync at [start] (launch), one
 * on [onForeground], and one every [intervalMs] after that. Each is [CloudSync.syncQuietly], so a phone that is
 * signed out or not joined does nothing.
 */
class AccountSyncLoop(
    private val scope: kotlinx.coroutines.CoroutineScope,
    private val cloud: CloudSync,
    private val intervalMs: Long = 3 * 60_000L,
) {
    private var job: kotlinx.coroutines.Job? = null
    private val turn = kotlinx.coroutines.sync.Mutex()

    /** Start the loop (at most one runs). */
    fun start() {
        if (job?.isActive == true) return
        job = scope.launch {
            while (true) {
                once()
                delay(intervalMs)
            }
        }
    }

    /** The app came to the foreground: read the account now. */
    fun onForeground() {
        scope.launch { once() }
    }

    fun stop() {
        job?.cancel()
        job = null
    }

    /** Syncs never overlap: a foreground that lands during one waits its turn. */
    private suspend fun once() = turn.withLock { cloud.syncQuietly() }
}
