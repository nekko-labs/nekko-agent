package com.nekko.android.data

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.nekko.protocol.CloudFiles
import com.nekko.protocol.CloudHTTP
import com.nekko.protocol.CloudSecrets
import com.nekko.protocol.P256
import com.nekko.protocol.SyncAgreementKey
import com.nekko.protocol.SyncCrypto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.TimeUnit
import javax.crypto.KeyAgreement
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Nekko Cloud's API (the iPhone's default `NekkoCloudURL`). */
const val NEKKO_CLOUD_API = "https://nekko-agent-api.fly.dev"

/** The app's sealed store as [CloudSecrets] (every slot is named `cloud.*`). */
fun SecureStore.asCloudSecrets(): CloudSecrets = object : CloudSecrets {
    override suspend fun get(key: String) = this@asCloudSecrets.get(key)
    override suspend fun set(key: String, value: String?) = this@asCloudSecrets.set(key, value)
}

/**
 * HTTPS for Nekko Cloud and Supabase Auth. A failed connect is thrown as itself ([java.net.ConnectException],
 * [java.net.UnknownHostException]) so [com.nekko.protocol.CloudSync] can retry it; nothing is logged.
 */
class DirectCloudHTTP : CloudHTTP {
    private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .connectTimeout(20, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).callTimeout(2, TimeUnit.MINUTES).build()

    override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> =
        suspendCancellableCoroutine { cont ->
            val request = Request.Builder().url(url).apply {
                headers.forEach { (k, v) -> header(k, v) }
                method(method, body?.toRequestBody("application/json".toMediaType()))
            }.build()
            require(request.url.isHttps) { "Nekko Cloud needs HTTPS." }
            val call = client.newCall(request)
            cont.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (cont.isActive) cont.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) {
                    val answer = runCatching { response.use { it.code to (it.body?.string() ?: "") } }
                    if (cont.isActive) answer.fold({ cont.resume(it) }, { cont.resumeWithException(it) })
                }
            })
        }
}

/** The synced chats, decrypted, in the app's no-backup folder (never in Auto Backup or a device transfer). */
class CloudFileStore(context: Context) : CloudFiles {
    private val file = File(context.noBackupFilesDir, "cloud-chats.json")

    override suspend fun load(): String? = withContext(Dispatchers.IO) { runCatching { file.readText() }.getOrNull() }

    override suspend fun save(text: String) = withContext(Dispatchers.IO) {
        // Written whole, then renamed: a crash mid-write leaves the last good copy.
        val tmp = File(file.parentFile, "cloud-chats.tmp")
        tmp.writeText(text)
        if (!tmp.renameTo(file)) tmp.delete()
        Unit
    }

    override suspend fun remove() = withContext(Dispatchers.IO) { file.delete(); Unit }
}

/**
 * This phone's sync agreement key (#2835): an Android Keystore P-256 key from Android 12, where the Keystore
 * does ECDH, so it never leaves the secure hardware; below that a software key sealed in [store].
 */
class CloudDeviceKey(private val store: SecureStore) {
    private val mutex = Mutex()
    private var key: SyncAgreementKey? = null

    suspend fun get(): SyncAgreementKey = mutex.withLock {
        key ?: withContext(Dispatchers.IO) { if (Build.VERSION.SDK_INT >= 31) keystore() else software() }.also { key = it }
    }

    private fun keystore(): SyncAgreementKey {
        val ks = KeyStore.getInstance(PROVIDER).apply { load(null) }
        val entry = (ks.getEntry(ALIAS, null) as? KeyStore.PrivateKeyEntry) ?: run {
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_AGREE_KEY)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setUserAuthenticationRequired(false)
                .build()
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER).apply { initialize(spec) }.generateKeyPair()
            ks.getEntry(ALIAS, null) as KeyStore.PrivateKeyEntry
        }
        val private = entry.privateKey as PrivateKey
        val public = P256.x963(entry.certificate.publicKey as ECPublicKey)
        return object : SyncAgreementKey {
            override val publicKeyX963 = public
            override fun sharedSecret(peer: ECPublicKey): ByteArray =
                KeyAgreement.getInstance("ECDH", PROVIDER).run { init(private); doPhase(peer, true); generateSecret() }
            override fun toString() = "KeystoreSyncKey(..)"
        }
    }

    private suspend fun software(): SyncAgreementKey {
        store.get(SOFTWARE_SLOT)?.let { raw ->
            runCatching { return SyncCrypto.SoftwareKey.fromRaw(SyncCrypto.fromBase64url(raw)) }
        }
        return SyncCrypto.SoftwareKey.generate().also { store.set(SOFTWARE_SLOT, SyncCrypto.base64url(it.rawRepresentation)) }
    }

    companion object {
        const val ALIAS = "nekko.syncKey"
        private const val PROVIDER = "AndroidKeyStore"
        private const val SOFTWARE_SLOT = "cloud.deviceKey"
    }
}
