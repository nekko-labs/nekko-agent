package com.nekko.android.passkeys

import android.content.Context
import android.os.Build
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialNoCreateOptionException
import androidx.credentials.exceptions.CreateCredentialProviderConfigurationException
import androidx.credentials.exceptions.CreateCredentialUnsupportedException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import androidx.credentials.exceptions.domerrors.NotAllowedError
import androidx.credentials.exceptions.domerrors.SecurityError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException
import com.nekko.protocol.CloudError
import com.nekko.protocol.CloudSync
import com.nekko.protocol.Passkey
import kotlinx.coroutines.CancellationException

/** What one passkey ceremony came to. A closed sheet is [Cancelled]: quiet, never an error. */
sealed class PasskeyResult<out T> {
    data class Ok<T>(val value: T) : PasskeyResult<T>()
    data object Cancelled : PasskeyResult<Nothing>()
    data class Failed(val why: Why, val message: String? = null) : PasskeyResult<Nothing>()

    enum class Why {
        /** No passkey for nekkoagent.com on this phone. */
        NO_PASSKEY,
        /** No provider: Google Play services missing or too old, or no screen lock. */
        UNSUPPORTED,
        /** The system refused the relying party: the app is not (yet) associated with nekkoagent.com. */
        NOT_ASSOCIATED,
        /** The answer could not be read. */
        UNREADABLE,
        /** Nekko Cloud refused or could not be reached; [Failed.message] is its own wording. */
        CLOUD,
        OTHER,
    }
}

/** The platform's side of a passkey ceremony, behind an interface so the flow is testable on the JVM. */
interface PasskeyCeremony {
    /** Makes a passkey from the server's creation options; Ok carries Credential Manager's registrationResponseJson. */
    suspend fun create(requestJson: String): PasskeyResult<String>
    /** Signs with a passkey the person picks; Ok carries authenticationResponseJson. */
    suspend fun get(requestJson: String): PasskeyResult<String>
}

/** Credential Manager (`androidx.credentials`) for the account's passkeys. [activity] must be an Activity context. */
class CredentialManagerPasskeys(private val activity: Context) : PasskeyCeremony {
    private val manager by lazy { CredentialManager.create(activity) }

    override suspend fun create(requestJson: String): PasskeyResult<String> = try {
        val r = manager.createCredential(activity, CreatePublicKeyCredentialRequest(requestJson = requestJson))
        (r as? CreatePublicKeyCredentialResponse)?.let { PasskeyResult.Ok(it.registrationResponseJson) } ?: PasskeyResult.Failed(PasskeyResult.Why.UNREADABLE)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        PasskeyErrors.forCreate(e)
    }

    override suspend fun get(requestJson: String): PasskeyResult<String> = try {
        val r = manager.getCredential(activity, GetCredentialRequest(listOf(GetPublicKeyCredentialOption(requestJson = requestJson))))
        (r.credential as? PublicKeyCredential)?.let { PasskeyResult.Ok(it.authenticationResponseJson) } ?: PasskeyResult.Failed(PasskeyResult.Why.UNREADABLE)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        PasskeyErrors.forGet(e)
    }
}

/** Credential Manager's exceptions in plain categories. */
object PasskeyErrors {
    fun forCreate(e: Exception): PasskeyResult<Nothing> = when (e) {
        is CreateCredentialCancellationException -> PasskeyResult.Cancelled
        is CreatePublicKeyCredentialDomException -> when (e.domError) {
            is SecurityError -> PasskeyResult.Failed(PasskeyResult.Why.NOT_ASSOCIATED)
            // WebAuthn's catch-all for "the person or the platform said no", timeouts included.
            is NotAllowedError -> PasskeyResult.Cancelled
            else -> PasskeyResult.Failed(PasskeyResult.Why.OTHER)
        }
        is CreateCredentialNoCreateOptionException, is CreateCredentialUnsupportedException, is CreateCredentialProviderConfigurationException ->
            PasskeyResult.Failed(PasskeyResult.Why.UNSUPPORTED)
        is CreateCredentialException -> PasskeyResult.Failed(PasskeyResult.Why.OTHER)
        else -> PasskeyResult.Failed(PasskeyResult.Why.OTHER)
    }

    fun forGet(e: Exception): PasskeyResult<Nothing> = when (e) {
        is GetCredentialCancellationException -> PasskeyResult.Cancelled
        is NoCredentialException -> PasskeyResult.Failed(PasskeyResult.Why.NO_PASSKEY)
        is GetPublicKeyCredentialDomException -> when (e.domError) {
            is SecurityError -> PasskeyResult.Failed(PasskeyResult.Why.NOT_ASSOCIATED)
            is NotAllowedError -> PasskeyResult.Cancelled
            else -> PasskeyResult.Failed(PasskeyResult.Why.OTHER)
        }
        is GetCredentialUnsupportedException, is GetCredentialProviderConfigurationException -> PasskeyResult.Failed(PasskeyResult.Why.UNSUPPORTED)
        is GetCredentialException -> PasskeyResult.Failed(PasskeyResult.Why.OTHER)
        else -> PasskeyResult.Failed(PasskeyResult.Why.OTHER)
    }
}

/** Whether this phone can make passkeys at all: Credential Manager is built in from Android 14, and Google Play services serves it from Android 9. */
object PasskeySupport {
    fun available(sdk: Int, hasPlayServices: Boolean): Boolean = sdk >= 34 || (sdk >= 28 && hasPlayServices)

    fun available(context: Context): Boolean = available(Build.VERSION.SDK_INT, runCatching {
        context.packageManager.getPackageInfo("com.google.android.gms", 0)
    }.isSuccess)
}

/**
 * The flows around a passkey: add one to the signed-in account, and sign in with one. The cloud calls and the
 * platform ceremony are each behind an interface, so this is the whole mapping the JVM tests cover.
 */
class PasskeyAccount(private val cloud: CloudSync, private val ceremony: PasskeyCeremony) {
    /** Registers a passkey named [name] for the signed-in account. */
    suspend fun add(name: String): PasskeyResult<Passkey> = cloudCall {
        val challenge = cloud.passkeyRegistrationChallenge()
        when (val made = ceremony.create(challenge.options)) {
            is PasskeyResult.Ok -> PasskeyResult.Ok(cloud.passkeyFinishRegistration(challenge, made.value, name))
            is PasskeyResult.Cancelled -> PasskeyResult.Cancelled
            is PasskeyResult.Failed -> made
        }
    }

    /** Signs in with a passkey; on Ok this phone holds the same token a completed email code gives. */
    suspend fun signIn(): PasskeyResult<Unit> = cloudCall {
        val challenge = cloud.passkeySignInChallenge()
        when (val got = ceremony.get(challenge.options)) {
            is PasskeyResult.Ok -> { cloud.passkeyFinishSignIn(challenge, got.value); PasskeyResult.Ok(Unit) }
            is PasskeyResult.Cancelled -> PasskeyResult.Cancelled
            is PasskeyResult.Failed -> got
        }
    }

    private suspend fun <T> cloudCall(block: suspend () -> PasskeyResult<T>): PasskeyResult<T> = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: CloudError) {
        PasskeyResult.Failed(PasskeyResult.Why.CLOUD, e.message)
    }
}
