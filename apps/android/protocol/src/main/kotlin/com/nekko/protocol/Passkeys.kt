package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** One passkey of the account, as GET /v1/account/passkeys lists it (names and dates only, never a key). */
data class Passkey(val id: String, val name: String, val createdAt: String?, val lastUsedAt: String?, val synced: Boolean)

/** The account's passkeys, and whether to offer one now or remind on the account page (the server decides both). */
data class PasskeyState(val passkeys: List<Passkey>, val max: Int, val offer: Boolean, val reminder: Boolean)

/** A one-time challenge from the server: [options] is the WebAuthn request JSON Credential Manager takes as is. */
class PasskeyChallenge(val challengeId: String, val options: String) {
    override fun toString() = "PasskeyChallenge(..)"
}

/**
 * The mapping between Nekko Cloud's passkey routes (apps/nekko-agent-api/src/passkeys.ts, decision 0176) and
 * Credential Manager. Pure, so the JVM tests cover it: the server's `options` become the request JSON, and the
 * credential's response JSON becomes the body the server verifies (the same shape the web page sends).
 */
object Passkeys {
    private val json = Json { ignoreUnknownKeys = true }

    /** Reads `{challengeId, options}` from a challenge route; the options must be usable for [kind] or it throws. */
    fun challenge(v: JsonObject, kind: Kind): PasskeyChallenge {
        val id = (v["challengeId"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val options = v["options"] as? JsonObject
        val ok = id != null && options != null && options.str("challenge") != null && when (kind) {
            // Registration needs the relying party, the user and the algorithms; sign-in needs the relying party id.
            Kind.CREATE -> (options["rp"] as? JsonObject)?.str("id") != null && options["user"] is JsonObject && options["pubKeyCredParams"] is JsonArray
            Kind.GET -> options.str("rpId") != null
        }
        if (!ok) throw CloudError("Nekko Cloud sent a passkey request this app can't read.")
        return PasskeyChallenge(id!!, options.toString())
    }

    enum class Kind { CREATE, GET }

    /**
     * Credential Manager's answer as the server's `response` object. It must have the credential id and a
     * `response` object (what the server also checks first); `type` is "public-key" and the extension results
     * are present, as the browser's JSON is. Null when it is not a WebAuthn answer.
     */
    fun answer(responseJson: String): JsonObject? {
        val o = runCatching { json.parseToJsonElement(responseJson) as? JsonObject }.getOrNull() ?: return null
        val id = o.str("id") ?: return null
        val inner = o["response"] as? JsonObject ?: return null
        if (inner.str("clientDataJSON") == null) return null
        return buildJsonObject {
            for ((k, v) in o) put(k, v)
            put("id", id)
            if (o.str("rawId") == null) put("rawId", id)
            put("type", "public-key")
            if (o["clientExtensionResults"] !is JsonObject) put("clientExtensionResults", JsonObject(emptyMap()))
        }
    }

    /** The body of POST /v1/account/passkeys. */
    fun registrationBody(challengeId: String, responseJson: String, name: String): JsonObject {
        val response = answer(responseJson)?.takeIf { (it["response"] as JsonObject).str("attestationObject") != null }
            ?: throw CloudError("That passkey couldn't be read. Try again.")
        return buildJsonObject { put("challengeId", challengeId); put("response", response); put("name", name.trim().take(60)) }
    }

    /** The body of POST /v1/auth/passkey/verify. */
    fun signInBody(challengeId: String, responseJson: String, label: String): JsonObject {
        val inner = answer(responseJson)?.get("response") as? JsonObject
        val response = answer(responseJson)?.takeIf {
            inner?.str("authenticatorData") != null && inner.str("signature") != null
        } ?: throw CloudError("That passkey couldn't be read. Try again.")
        return buildJsonObject { put("challengeId", challengeId); put("response", response); put("label", label.trim().take(60)) }
    }

    fun state(v: JsonObject): PasskeyState = PasskeyState(
        passkeys = (v["passkeys"] as? JsonArray).orEmpty().mapNotNull(::passkey),
        max = (v["max"] as? JsonPrimitive)?.longOrNull?.toInt() ?: 10,
        offer = v.bool("offer"),
        reminder = v.bool("reminder"),
    )

    fun passkey(e: JsonElement): Passkey? {
        val o = e as? JsonObject ?: return null
        return Passkey(o.str("id") ?: return null, o.str("name") ?: "Passkey", o.str("createdAt"), o.str("lastUsedAt"), o.bool("synced"))
    }

    private fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun JsonObject.bool(k: String): Boolean = (this[k] as? JsonPrimitive)?.booleanOrNull ?: false
}
