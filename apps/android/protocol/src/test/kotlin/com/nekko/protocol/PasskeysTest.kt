package com.nekko.protocol

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Account passkeys (#4649, decision 0176): the request and response mapping between Nekko Cloud's routes
 * (apps/nekko-agent-api/src/passkeys.ts) and Credential Manager, and the cloud calls that carry it.
 */
class PasskeysTest {
    private val parse = Json { ignoreUnknownKeys = true }
    private fun obj(s: String) = parse.parseToJsonElement(s).jsonObject

    // What the server answers: SimpleWebAuthn's options inside {challengeId, options}.
    private val createOptions = """{"challengeId":"6f9619ff-8b86-4d11-b42d-00c04fc964ff","options":{"rp":{"name":"Nekko Agent","id":"nekkoagent.com"},"user":{"id":"AAECAw","name":"mika@example.com","displayName":"mika@example.com"},"challenge":"c2VydmVyLWNoYWxsZW5nZQ","pubKeyCredParams":[{"alg":-7,"type":"public-key"}],"timeout":60000,"attestation":"none","excludeCredentials":[],"authenticatorSelection":{"residentKey":"required","userVerification":"required","requireResidentKey":true}}}"""
    private val getOptions = """{"challengeId":"11111111-8b86-4d11-b42d-00c04fc964ff","options":{"challenge":"c2lnbi1pbg","rpId":"nekkoagent.com","timeout":60000,"userVerification":"required","allowCredentials":[]}}"""
    // What Credential Manager hands back: the same JSON a browser would build.
    private val registration = """{"id":"Y3JlZA","rawId":"Y3JlZA","type":"public-key","authenticatorAttachment":"platform","clientExtensionResults":{},"response":{"clientDataJSON":"eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0","attestationObject":"o2NmbXRkbm9uZQ","transports":["internal","hybrid"]}}"""
    private val assertion = """{"id":"Y3JlZA","rawId":"Y3JlZA","type":"public-key","authenticatorAttachment":"platform","response":{"clientDataJSON":"eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0","authenticatorData":"SZYN5YgOjGh0NBcPZHZgW4","signature":"MEUCIQ","userHandle":"AAECAw"}}"""

    @Test fun `the server's creation options pass to Credential Manager untouched, the challenge id stays here`() {
        val c = Passkeys.challenge(obj(createOptions), Passkeys.Kind.CREATE)
        assertEquals("6f9619ff-8b86-4d11-b42d-00c04fc964ff", c.challengeId)
        val sent = obj(c.options)
        assertEquals("nekkoagent.com", sent["rp"]!!.jsonObject["id"]!!.jsonPrimitive.content)
        assertEquals("c2VydmVyLWNoYWxsZW5nZQ", sent["challenge"]!!.jsonPrimitive.content)
        assertFalse("the challenge id is ours, not part of the WebAuthn request", "challengeId" in sent)
        assertEquals("required", sent["authenticatorSelection"]!!.jsonObject["residentKey"]!!.jsonPrimitive.content)
    }

    @Test fun `the server's sign-in options pass as they are, with no allowed credentials so the phone picks`() {
        val c = Passkeys.challenge(obj(getOptions), Passkeys.Kind.GET)
        val sent = obj(c.options)
        assertEquals("nekkoagent.com", sent["rpId"]!!.jsonPrimitive.content)
        assertEquals("required", sent["userVerification"]!!.jsonPrimitive.content)
    }

    @Test fun `options this app cannot use are refused in plain words`() {
        val bad = listOf(
            """{"options":{"challenge":"x","rpId":"nekkoagent.com"}}""", // no challenge id
            """{"challengeId":"a"}""", // no options
            """{"challengeId":"a","options":{"challenge":"x"}}""", // no rp id
        )
        for (b in bad) try { Passkeys.challenge(obj(b), Passkeys.Kind.GET); fail(b) } catch (e: CloudError) { assertTrue(e.message!!.contains("can't read")) }
        // Creation options also need the user and the algorithms.
        try { Passkeys.challenge(obj("""{"challengeId":"a","options":{"challenge":"x","rp":{"id":"nekkoagent.com"}}}"""), Passkeys.Kind.CREATE); fail() } catch (_: CloudError) {}
    }

    @Test fun `a registration answer becomes the body the server verifies`() {
        val body = Passkeys.registrationBody("cid", registration, "  Passkey on Android phone ")
        assertEquals("cid", body["challengeId"]!!.jsonPrimitive.content)
        assertEquals("Passkey on Android phone", body["name"]!!.jsonPrimitive.content)
        val r = body["response"]!!.jsonObject
        assertEquals("Y3JlZA", r["id"]!!.jsonPrimitive.content)
        assertEquals("public-key", r["type"]!!.jsonPrimitive.content)
        assertEquals("o2NmbXRkbm9uZQ", r["response"]!!.jsonObject["attestationObject"]!!.jsonPrimitive.content)
        assertEquals("internal", r["response"]!!.jsonObject["transports"]!!.toString().let { Regex("\"(internal)\"").find(it)!!.groupValues[1] })
    }

    @Test fun `a missing raw id and extension results are filled in as a browser's would be`() {
        val r = Passkeys.answer("""{"id":"abc","response":{"clientDataJSON":"x"}}""")!!
        assertEquals("abc", r["rawId"]!!.jsonPrimitive.content)
        assertEquals(JsonObject(emptyMap()), r["clientExtensionResults"])
        assertEquals("public-key", r["type"]!!.jsonPrimitive.content)
    }

    @Test fun `a sign-in answer becomes the body the server verifies, with this phone's label`() {
        val body = Passkeys.signInBody("cid", assertion, "Pixel 9")
        assertEquals("Pixel 9", body["label"]!!.jsonPrimitive.content)
        val r = body["response"]!!.jsonObject["response"]!!.jsonObject
        assertEquals("SZYN5YgOjGh0NBcPZHZgW4", r["authenticatorData"]!!.jsonPrimitive.content)
        assertEquals("MEUCIQ", r["signature"]!!.jsonPrimitive.content)
        assertEquals("AAECAw", r["userHandle"]!!.jsonPrimitive.content)
    }

    @Test fun `an answer that is not a WebAuthn answer is refused, and a sign-in is not taken for a registration`() {
        assertNull(Passkeys.answer("not json"))
        assertNull(Passkeys.answer("""{"id":"a"}"""))
        assertNull(Passkeys.answer("""{"id":"a","response":{}}"""))
        for (bad in listOf("{}", registration)) try { Passkeys.signInBody("c", bad, "x"); fail() } catch (_: CloudError) {}
        try { Passkeys.registrationBody("c", assertion, "x"); fail() } catch (_: CloudError) {}
    }

    @Test fun `the list, the cap and the two prompts read as the server writes them`() {
        val s = Passkeys.state(obj("""{"passkeys":[{"id":"p1","name":"Pixel","createdAt":"2026-12-01T10:00:00.000Z","lastUsedAt":null,"synced":true},{"name":"no id"}],"max":10,"offer":true,"reminder":false}"""))
        assertEquals(1, s.passkeys.size)
        assertEquals(Passkey("p1", "Pixel", "2026-12-01T10:00:00.000Z", null, true), s.passkeys[0])
        assertTrue(s.offer); assertFalse(s.reminder); assertEquals(10, s.max)
        assertEquals(PasskeyState(emptyList(), 10, false, false), Passkeys.state(obj("{}")))
    }

    // ---- the cloud calls, over an in-memory Nekko Cloud ----

    private class Secrets : CloudSecrets {
        val items = mutableMapOf<String, String>()
        override suspend fun get(key: String) = items[key]
        override suspend fun set(key: String, value: String?) { if (value == null) items.remove(key) else items[key] = value }
    }
    private class Call(val method: String, val path: String, val auth: String?, val body: String?)

    private fun cloud(calls: MutableList<Call>, answer: (Call) -> Pair<Int, String>, secrets: Secrets = Secrets()) =
        CloudSync("https://api.example", { m, url, h, b -> Call(m, url.removePrefix("https://api.example"), h["Authorization"], b).also { calls += it }.let(answer) }, secrets, null, "Pixel", listOf(1, 1)) { SyncCrypto.SoftwareKey.generate() }
            .also { runBlocking { it.load() } }

    @Test fun `adding a passkey asks for options, then stores the answer under this account`() = runBlocking {
        val calls = mutableListOf<Call>()
        val secrets = Secrets().apply { items[CloudSync.TOKEN] = "nk_token" }
        val c = cloud(calls, { call ->
            when (call.path) {
                "/v1/account/passkeys/options" -> 200 to createOptions
                "/v1/account/passkeys" -> 201 to """{"passkey":{"id":"p9","name":"Pixel","createdAt":"2026-12-10T00:00:00.000Z","lastUsedAt":null,"synced":false}}"""
                else -> 404 to "{}"
            }
        }, secrets)
        val ch = c.passkeyRegistrationChallenge()
        val saved = c.passkeyFinishRegistration(ch, registration, "Pixel")
        assertEquals("p9", saved.id)
        assertEquals(listOf("/v1/account/passkeys/options", "/v1/account/passkeys"), calls.map { it.path })
        assertTrue(calls.all { it.auth == "Bearer nk_token" })
        assertEquals("6f9619ff-8b86-4d11-b42d-00c04fc964ff", obj(calls[1].body!!)["challengeId"]!!.jsonPrimitive.content)
    }

    @Test fun `a passkey sign-in ends like a completed email code, a token and an account and no sync key`() = runBlocking {
        val calls = mutableListOf<Call>()
        val secrets = Secrets()
        val c = cloud(calls, { call ->
            when (call.path) {
                "/v1/auth/passkey/options" -> 200 to getOptions
                "/v1/auth/passkey/verify" -> 201 to """{"token":"nk_new","account":{"id":"acct-1","email":"mika@example.com","plan":"free","canSync":false}}"""
                else -> 404 to "{}"
            }
        }, secrets)
        assertEquals(CloudSync.Phase.SIGNED_OUT, c.view.value.phase)
        val ch = c.passkeySignInChallenge()
        c.passkeyFinishSignIn(ch, assertion)
        assertEquals("nk_new", secrets.items[CloudSync.TOKEN])
        assertEquals("mika@example.com", c.view.value.account?.email)
        assertNotNull(c.view.value.account)
        assertEquals("Pixel", obj(calls.first { it.path.endsWith("verify") }.body!!)["label"]!!.jsonPrimitive.content)
        // Public routes carry no token; and nothing touched the keyring.
        assertTrue(calls.filter { it.path.startsWith("/v1/auth/passkey") }.all { it.auth == null })
        assertTrue(secrets.items.keys.none { it.startsWith("cloud.keyring") })
    }

    @Test fun `a refused passkey sign-in keeps the server's own wording and leaves the phone signed out`() = runBlocking {
        val calls = mutableListOf<Call>()
        val c = cloud(calls, { call ->
            if (call.path.endsWith("options")) 200 to getOptions
            else 401 to """{"error":"passkey-refused","message":"That passkey didn't work. Use your email code instead."}"""
        })
        val ch = c.passkeySignInChallenge()
        try { c.passkeyFinishSignIn(ch, assertion); fail() } catch (e: CloudError) {
            assertEquals("passkey-refused", e.code)
            assertEquals("That passkey didn't work. Use your email code instead.", e.message)
        }
        assertEquals(CloudSync.Phase.SIGNED_OUT, c.view.value.phase)
    }

    @Test fun `list, rename, remove and the two prompts use the routes and need a signed-in token`() = runBlocking {
        val calls = mutableListOf<Call>()
        val secrets = Secrets().apply { items[CloudSync.TOKEN] = "nk_token" }
        val c = cloud(calls, { call -> if (call.method == "GET") 200 to """{"passkeys":[],"max":10,"offer":false,"reminder":true}""" else 204 to "" }, secrets)
        assertTrue(c.passkeyState().reminder)
        c.renamePasskey("p1", " Work phone ")
        c.removePasskey("p1")
        c.passkeyPrompt("later")
        c.passkeyPrompt("offered")
        assertEquals(
            listOf("GET /v1/account/passkeys", "PATCH /v1/account/passkeys/p1", "DELETE /v1/account/passkeys/p1", "POST /v1/account/passkeys/prompt", "POST /v1/account/passkeys/prompt"),
            calls.map { "${it.method} ${it.path}" },
        )
        assertEquals("Work phone", obj(calls[1].body!!)["name"]!!.jsonPrimitive.content)
        assertEquals("later", obj(calls[3].body!!)["action"]!!.jsonPrimitive.content)
        try { c.passkeyPrompt("never"); fail() } catch (_: IllegalArgumentException) {}
        val signedOut = cloud(mutableListOf(), { 200 to "{}" })
        try { signedOut.passkeyState(); fail() } catch (e: CloudError) { assertEquals("Sign in to Nekko Cloud first.", e.message) }
    }
}
