package com.nekko.protocol

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * JVM unit tests for the account management API client (#4284).
 * Uses an in-memory FakeManagementCloud that handles only the endpoints added by task H:
 * /v1/account/profile, /v1/account/sessions, /v1/account/export,
 * /v1/account/closure, /v1/account/closure/cancel, DELETE /v1/account.
 */
class AccountManagementTest {

    // ---- Test infrastructure ----

    private class MemSecrets : CloudSecrets {
        val store = mutableMapOf<String, String>()
        override suspend fun get(key: String) = store[key]
        override suspend fun set(key: String, value: String?) {
            if (value == null) store.remove(key) else store[key] = value
        }
    }

    private class FakeManagementCloud : CloudHTTP {
        // Mutable server-side state under test.
        var displayName: String? = "Ada"
        var marketing = true
        var productUpdates = false
        var sessions = listOf(
            session("s1", label = "MacBook Pro", isCurrent = true, hasSyncDevice = true),
            session("s2", label = "iPhone 15", isCurrent = false, hasSyncDevice = false),
            session("s3", label = "iPad", isCurrent = false, hasSyncDevice = false),
        )
        var exportBody = """{"id":"acct-1","email":"ada@example.com"}"""
        var closingDeleteAt: String? = null
        /** If true, DELETE /v1/account returns 500. */
        var deleteAccountFails = false

        fun session(id: String, label: String, isCurrent: Boolean, hasSyncDevice: Boolean) = buildJsonObject {
            put("id", id); put("label", label); put("purpose", "session")
            put("createdAt", "2025-01-01T00:00:00Z"); put("lastUsedAt", "2025-06-01T00:00:00Z")
            put("isCurrent", isCurrent); put("hasSyncDevice", hasSyncDevice)
        }

        private fun accountJson(closing: String? = null) = buildJsonObject {
            put("id", "acct-1"); put("email", "ada@example.com"); put("plan", "pro"); put("canSync", true)
            if (closing != null) {
                put("closing", buildJsonObject { put("deleteAt", closing) })
            }
        }

        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
            val path = try { java.net.URI(url).path } catch (_: Exception) { url }
            val b by lazy { body?.let { Json.parseToJsonElement(it) as? JsonObject } ?: JsonObject(emptyMap()) }
            fun str(k: String) = (b[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

            return when {
                method == "GET" && path == "/v1/auth/config" ->
                    200 to buildJsonObject { put("supabaseUrl", "https://sb.example"); put("supabaseAnonKey", "anon") }.toString()
                method == "POST" && path == "/auth/v1/otp" -> 200 to "{}"
                method == "POST" && path == "/auth/v1/verify" ->
                    200 to buildJsonObject { put("access_token", "supabase-jwt") }.toString()
                method == "POST" && path == "/v1/auth/session" ->
                    201 to buildJsonObject { put("token", "nk_test"); put("account", accountJson(closingDeleteAt)) }.toString()
                method == "GET" && path == "/v1/auth/me" ->
                    200 to buildJsonObject { put("account", accountJson(closingDeleteAt)) }.toString()

                method == "GET" && path == "/v1/account/profile" ->
                    200 to buildJsonObject {
                        put("displayName", displayName?.let { JsonPrimitive(it) } ?: JsonNull)
                        put("marketing", marketing); put("productUpdates", productUpdates)
                    }.toString()
                method == "PUT" && path == "/v1/account/profile" -> {
                    if (b.containsKey("displayName")) displayName = str("displayName")
                    if (b.containsKey("marketing")) marketing = (b["marketing"] as? JsonPrimitive)?.booleanOrNull ?: marketing
                    if (b.containsKey("productUpdates")) productUpdates = (b["productUpdates"] as? JsonPrimitive)?.booleanOrNull ?: productUpdates
                    204 to buildJsonObject {}.toString()
                }

                method == "GET" && path == "/v1/account/sessions" ->
                    200 to buildJsonObject { put("sessions", buildJsonArray { sessions.forEach { add(it) } }) }.toString()
                method == "DELETE" && path.startsWith("/v1/account/sessions/") && !path.endsWith("/revoke-others") -> {
                    val id = path.substringAfterLast('/')
                    sessions = sessions.filter { (it["id"] as? JsonPrimitive)?.contentOrNull != id }
                    204 to "{}"
                }
                method == "POST" && path == "/v1/account/sessions/revoke-others" -> {
                    val before = sessions.size
                    sessions = sessions.filter { (it["isCurrent"] as? JsonPrimitive)?.booleanOrNull == true }
                    val revoked = before - sessions.size
                    200 to buildJsonObject { put("revoked", revoked) }.toString()
                }

                method == "GET" && path == "/v1/account/export" ->
                    200 to exportBody

                method == "POST" && path == "/v1/account/closure" -> {
                    closingDeleteAt = "2026-01-14T00:00:00Z"
                    // The server also invalidates the token; signOut() is called by closeAccount().
                    200 to buildJsonObject { put("deleteAt", closingDeleteAt!!) }.toString()
                }
                method == "POST" && path == "/v1/account/closure/cancel" -> {
                    closingDeleteAt = null
                    204 to "{}"
                }

                method == "DELETE" && path == "/v1/account" -> {
                    if (deleteAccountFails) return 500 to buildJsonObject { put("error", "internal" )}.toString()
                    204 to "{}"
                }

                method == "DELETE" && path == "/v1/auth/session" -> 204 to "{}"

                else -> 404 to buildJsonObject { put("error", "not-found") }.toString()
            }
        }
    }

    /** Create a CloudSync with the given fake HTTP and return it already signed in. */
    private fun signedInCloud(fake: FakeManagementCloud): CloudSync {
        val secrets = MemSecrets()
        val cloud = CloudSync(
            api = "https://cloud.example",
            http = fake,
            secrets = secrets,
            files = null,
            deviceLabel = "Test device",
            retryWaits = emptyList(),
            key = { SyncCrypto.SoftwareKey.generate() },
        )
        // Prime the secrets with a token so load() sees a signed-in state.
        // We also write a minimal serialized State so the account is restored.
        val stateJson = """{"account":{"id":"acct-1","email":"ada@example.com","plan":"pro","canSync":true},"keysAccount":"acct-1"}"""
        runBlocking {
            secrets.set(CloudSync.TOKEN, "nk_test")
            secrets.set(CloudSync.STATE, stateJson)
            cloud.load()
        }
        return cloud
    }

    // ---- accountProfile() ----

    @Test fun profileLoadsFields() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        val profile = cloud.accountProfile()

        assertEquals("Ada", profile.displayName)
        assertTrue(profile.marketing)
        assertFalse(profile.productUpdates)
    }

    @Test fun profileNullDisplayName() = runBlocking {
        val fake = FakeManagementCloud().also { it.displayName = null }
        val cloud = signedInCloud(fake)

        val profile = cloud.accountProfile()

        assertNull(profile.displayName)
    }

    // ---- updateProfile() ----

    @Test fun updateProfileMarketing() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        cloud.updateProfile(marketing = false)

        assertFalse(fake.marketing)
    }

    @Test fun updateProfileProductUpdates() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        cloud.updateProfile(productUpdates = true)

        assertTrue(fake.productUpdates)
    }

    @Test fun updateProfileDisplayName() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        cloud.updateProfile(displayName = "Ada Lovelace")

        assertEquals("Ada Lovelace", fake.displayName)
    }

    // ---- accountSessions() ----

    @Test fun sessionsListsAll() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        val sessions = cloud.accountSessions()

        assertEquals(3, sessions.size)
    }

    @Test fun sessionsMarksCurrent() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        val sessions = cloud.accountSessions()
        val current = sessions.filter { it.isCurrent }
        val others = sessions.filter { !it.isCurrent }

        assertEquals(1, current.size)
        assertEquals("s1", current.first().id)
        assertEquals(2, others.size)
    }

    @Test fun sessionsCarriesFields() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        val s = cloud.accountSessions().first { it.id == "s2" }

        assertEquals("iPhone 15", s.label)
        assertFalse(s.isCurrent)
        assertFalse(s.hasSyncDevice)
        assertNotNull(s.lastUsedAt)
    }

    // ---- revokeSession() ----

    @Test fun revokeSessionRemovesItFromServer() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        cloud.revokeSession("s2")

        val remaining = cloud.accountSessions()
        assertTrue(remaining.none { it.id == "s2" })
        assertEquals(2, remaining.size)
    }

    // ---- revokeOtherSessions() ----

    @Test fun revokeOtherSessionsReturnsCount() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        val n = cloud.revokeOtherSessions()

        assertEquals(2, n)
        // Only the current session remains server-side.
        assertEquals(1, fake.sessions.size)
        assertEquals(1, cloud.accountSessions().size)
    }

    // ---- exportDataBytes() ----

    @Test fun exportDataReturnsBody() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        val bytes = cloud.exportDataBytes()

        assertEquals(fake.exportBody, bytes.toString(Charsets.UTF_8))
    }

    @Test fun exportDataThrowsOnRateLimit() = runBlocking<Unit> {
        val fake = object : FakeManagementCloud() {
            override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
                val path = try { java.net.URI(url).path } catch (_: Exception) { url }
                if (method == "GET" && path == "/v1/account/export") return 429 to buildJsonObject { put("error", "rate-limited") }.toString()
                return super.send(method, url, headers, body)
            }
        }
        val cloud = signedInCloud(fake)

        try {
            cloud.exportDataBytes()
            fail("Expected CloudError for 429")
        } catch (e: CloudError) {
            assertEquals(429, e.status)
        }
    }

    // ---- closeAccount() ----

    @Test fun closeAccountReturnsDeleteAt() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        val deleteAt = cloud.closeAccount()

        assertEquals("2026-01-14T00:00:00Z", deleteAt)
    }

    @Test fun closeAccountSignsOutLocally() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        cloud.closeAccount()

        // After closeAccount the view should not have an account (signed out locally).
        assertNull(cloud.view.value.account)
    }

    // ---- cancelClosure() ----

    @Test fun cancelClosureClearsClosingOnServer() = runBlocking {
        val fake = FakeManagementCloud().also { it.closingDeleteAt = "2026-01-14T00:00:00Z" }
        val cloud = signedInCloud(fake)

        cloud.cancelClosure()

        assertNull(fake.closingDeleteAt)
    }

    // ---- deleteAccount() ----

    @Test fun deleteAccountClearsLocalCredentials() = runBlocking {
        val fake = FakeManagementCloud()
        val cloud = signedInCloud(fake)

        cloud.deleteAccount()

        // Local token and account must be gone.
        assertNull(cloud.view.value.account)
    }

    @Test fun deleteAccountSucceedsEvenIfServerFails() = runBlocking {
        val fake = FakeManagementCloud().also { it.deleteAccountFails = true }
        val cloud = signedInCloud(fake)

        // Should not throw: best-effort server call.
        cloud.deleteAccount()

        assertNull(cloud.view.value.account)
    }

    // ---- account() companion parse ----

    @Test fun accountParsingExtractsClosing() {
        val json = Json { ignoreUnknownKeys = true }
        val element = json.parseToJsonElement("""
            {"id":"a1","email":"ada@example.com","plan":"pro","canSync":true,
             "closing":{"deleteAt":"2026-01-14T12:00:00Z"}}
        """.trimIndent())

        val account = CloudSync.account(element)

        assertEquals("2026-01-14T12:00:00Z", account.closing)
    }

    @Test fun accountParsingNoClosingIsNull() {
        val json = Json { ignoreUnknownKeys = true }
        val element = json.parseToJsonElement("""{"id":"a1","email":"ada@example.com","plan":"pro","canSync":true}""")

        val account = CloudSync.account(element)

        assertNull(account.closing)
    }

    @Test fun accountParsingExtractsDisplayName() {
        val json = Json { ignoreUnknownKeys = true }
        val element = json.parseToJsonElement("""{"id":"a1","email":"ada@example.com","plan":"pro","canSync":true,"displayName":"Ada Lovelace"}""")

        val account = CloudSync.account(element)

        assertEquals("Ada Lovelace", account.displayName)
    }

    @Test fun accountParsingNullDisplayName() {
        val json = Json { ignoreUnknownKeys = true }
        val element = json.parseToJsonElement("""{"id":"a1","email":"ada@example.com","plan":"pro","canSync":true}""")

        val account = CloudSync.account(element)

        assertNull(account.displayName)
    }
}
