package com.nekko.android

import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialNoCreateOptionException
import androidx.credentials.exceptions.CreateCredentialUnknownException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.NoCredentialException
import androidx.credentials.exceptions.domerrors.NotAllowedError
import androidx.credentials.exceptions.domerrors.SecurityError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException
import com.nekko.android.passkeys.PasskeyAccount
import com.nekko.android.passkeys.PasskeyCeremony
import com.nekko.android.passkeys.PasskeyErrors
import com.nekko.android.passkeys.PasskeyResult
import com.nekko.android.passkeys.PasskeySupport
import com.nekko.protocol.CloudSecrets
import com.nekko.protocol.CloudSync
import com.nekko.protocol.SyncCrypto
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Account passkeys on the phone (#4649): Credential Manager's errors in plain categories, and the add and sign-in flows. */
class PasskeyAccountTest {
    // ---- errors ----

    @Test fun `a closed sheet is quiet on both ceremonies`() {
        assertEquals(PasskeyResult.Cancelled, PasskeyErrors.forCreate(CreateCredentialCancellationException()))
        assertEquals(PasskeyResult.Cancelled, PasskeyErrors.forGet(GetCredentialCancellationException()))
        // WebAuthn's NotAllowedError is "the person or the platform said no", a timeout included.
        assertEquals(PasskeyResult.Cancelled, PasskeyErrors.forCreate(CreatePublicKeyCredentialDomException(NotAllowedError(), "x")))
        assertEquals(PasskeyResult.Cancelled, PasskeyErrors.forGet(GetPublicKeyCredentialDomException(NotAllowedError(), "x")))
    }

    @Test fun `no saved passkey, no provider and a refused relying party each say their own thing`() {
        assertEquals(PasskeyResult.Failed(PasskeyResult.Why.NO_PASSKEY), PasskeyErrors.forGet(NoCredentialException()))
        assertEquals(PasskeyResult.Failed(PasskeyResult.Why.UNSUPPORTED), PasskeyErrors.forGet(GetCredentialProviderConfigurationException()))
        assertEquals(PasskeyResult.Failed(PasskeyResult.Why.UNSUPPORTED), PasskeyErrors.forCreate(CreateCredentialNoCreateOptionException()))
        // Not associated with nekkoagent.com (no matching assetlinks.json): a SecurityError.
        assertEquals(PasskeyResult.Failed(PasskeyResult.Why.NOT_ASSOCIATED), PasskeyErrors.forCreate(CreatePublicKeyCredentialDomException(SecurityError(), "x")))
        assertEquals(PasskeyResult.Failed(PasskeyResult.Why.NOT_ASSOCIATED), PasskeyErrors.forGet(GetPublicKeyCredentialDomException(SecurityError(), "x")))
        assertEquals(PasskeyResult.Failed(PasskeyResult.Why.OTHER), PasskeyErrors.forCreate(CreateCredentialUnknownException()))
        assertEquals(PasskeyResult.Failed(PasskeyResult.Why.OTHER), PasskeyErrors.forGet(IllegalStateException("boom")))
    }

    @Test fun `passkeys are offered from Android 14, and from Android 9 with Google Play services`() {
        assertTrue(PasskeySupport.available(34, false))
        assertTrue(PasskeySupport.available(28, true))
        assertFalse(PasskeySupport.available(28, false))
        assertFalse(PasskeySupport.available(27, true))
    }

    // ---- the flows ----

    private class Secrets : CloudSecrets {
        val items = mutableMapOf<String, String>()
        override suspend fun get(key: String) = items[key]
        override suspend fun set(key: String, value: String?) { if (value == null) items.remove(key) else items[key] = value }
    }

    private val createOptions = """{"challengeId":"c-1","options":{"rp":{"id":"nekkoagent.com","name":"Nekko Agent"},"user":{"id":"AA","name":"m@example.com","displayName":"m@example.com"},"challenge":"Y2g","pubKeyCredParams":[{"alg":-7,"type":"public-key"}]}}"""
    private val getOptions = """{"challengeId":"c-2","options":{"challenge":"Y2g","rpId":"nekkoagent.com","userVerification":"required","allowCredentials":[]}}"""
    private val registration = """{"id":"a","rawId":"a","type":"public-key","response":{"clientDataJSON":"x","attestationObject":"y"}}"""
    private val assertion = """{"id":"a","rawId":"a","type":"public-key","response":{"clientDataJSON":"x","authenticatorData":"y","signature":"z"}}"""

    private class Fake(val create: PasskeyResult<String>, val get: PasskeyResult<String>) : PasskeyCeremony {
        val seen = mutableListOf<String>()
        override suspend fun create(requestJson: String) = create.also { seen += requestJson }
        override suspend fun get(requestJson: String) = get.also { seen += requestJson }
    }

    private fun cloud(paths: MutableList<String>, secrets: Secrets = Secrets().apply { items["cloud.token"] = "nk" }, failVerify: Boolean = false) =
        CloudSync("https://api.example", { _, url, _, _ ->
            val path = url.removePrefix("https://api.example")
            paths += path
            when {
                path == "/v1/account/passkeys/options" -> 200 to createOptions
                path == "/v1/account/passkeys" -> 201 to """{"passkey":{"id":"p1","name":"Pixel","createdAt":null,"lastUsedAt":null,"synced":false}}"""
                path == "/v1/auth/passkey/options" -> 200 to getOptions
                path == "/v1/auth/passkey/verify" && failVerify -> 401 to """{"error":"passkey-refused","message":"That passkey didn't work. Use your email code instead."}"""
                path == "/v1/auth/passkey/verify" -> 201 to """{"token":"nk_new","account":{"id":"a1","email":"m@example.com","plan":"free","canSync":false}}"""
                else -> 404 to "{}"
            }
        }, secrets, null, "Pixel", listOf(1, 1)) { SyncCrypto.SoftwareKey.generate() }.also { runBlocking { it.load() } }

    @Test fun `adding hands the server's options to the platform and the answer back to the server`() = runBlocking {
        val paths = mutableListOf<String>()
        val platform = Fake(PasskeyResult.Ok(registration), PasskeyResult.Cancelled)
        val r = PasskeyAccount(cloud(paths), platform).add("Passkey on Android phone")
        assertEquals("p1", (r as PasskeyResult.Ok).value.id)
        assertEquals(listOf("/v1/account/passkeys/options", "/v1/account/passkeys"), paths)
        assertTrue(platform.seen.single().contains("\"nekkoagent.com\""))
        assertFalse("the challenge id never reaches the platform", platform.seen.single().contains("c-1"))
    }

    @Test fun `a cancelled sheet stores nothing and is not an error`() = runBlocking {
        val paths = mutableListOf<String>()
        val r = PasskeyAccount(cloud(paths), Fake(PasskeyResult.Cancelled, PasskeyResult.Cancelled)).add("x")
        assertEquals(PasskeyResult.Cancelled, r)
        assertEquals(listOf("/v1/account/passkeys/options"), paths)
    }

    @Test fun `a platform failure is passed on, and signed-out adding says so in the cloud's words`() = runBlocking {
        val failed = PasskeyResult.Failed(PasskeyResult.Why.UNSUPPORTED)
        assertEquals(failed, PasskeyAccount(cloud(mutableListOf()), Fake(failed, failed)).add("x"))
        val r = PasskeyAccount(cloud(mutableListOf(), Secrets()), Fake(failed, failed)).add("x") as PasskeyResult.Failed
        assertEquals(PasskeyResult.Why.CLOUD, r.why)
        assertEquals("Sign in to Nekko Cloud first.", r.message)
    }

    @Test fun `signing in with a passkey leaves the phone signed in like an email code`() = runBlocking {
        val secrets = Secrets()
        val paths = mutableListOf<String>()
        val c = cloud(paths, secrets)
        val r = PasskeyAccount(c, Fake(PasskeyResult.Cancelled, PasskeyResult.Ok(assertion))).signIn()
        assertEquals(PasskeyResult.Ok(Unit), r)
        assertEquals("nk_new", secrets.items["cloud.token"])
        assertEquals("m@example.com", c.view.value.account?.email)
        assertEquals(listOf("/v1/auth/passkey/options", "/v1/auth/passkey/verify"), paths.take(2))
    }

    @Test fun `a refused or cancelled passkey sign-in leaves the phone signed out`() = runBlocking {
        val secrets = Secrets()
        val refused = PasskeyAccount(cloud(mutableListOf(), secrets, failVerify = true), Fake(PasskeyResult.Cancelled, PasskeyResult.Ok(assertion))).signIn() as PasskeyResult.Failed
        assertEquals("That passkey didn't work. Use your email code instead.", refused.message)
        assertEquals(PasskeyResult.Cancelled, PasskeyAccount(cloud(mutableListOf(), secrets), Fake(PasskeyResult.Cancelled, PasskeyResult.Cancelled)).signIn())
        assertEquals(PasskeyResult.Failed(PasskeyResult.Why.NO_PASSKEY), PasskeyAccount(cloud(mutableListOf(), secrets), Fake(PasskeyResult.Cancelled, PasskeyResult.Failed(PasskeyResult.Why.NO_PASSKEY))).signIn())
        assertTrue(secrets.items.isEmpty())
    }
}
