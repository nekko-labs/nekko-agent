package com.nekko.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.security.MessageDigest

/**
 * A fleet CI runner alert (decision 0064): a Mac in the organization went offline mid-job,
 * or one of its runners went into Error. The paired computer sends it as the sealed
 * `runners:fleetAlert` event; [id] is the same on every Mac in the organization.
 */
data class RunnerAlert(val id: String, val title: String, val body: String) {
    /** sha256("nekko-runner:" + id), as the computer's `runner_tag` computes it: one notification however many Macs send it. */
    val tag: String get() = tag(id)

    companion object {
        const val EVENT = "runners:fleetAlert"

        fun from(payload: JsonElement?): RunnerAlert? {
            val o = payload as? JsonObject ?: return null
            fun str(k: String) = (o[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val id = str("id")?.takeIf { it.isNotEmpty() } ?: return null
            return RunnerAlert(id, str("title").orEmpty(), str("body").orEmpty())
        }

        fun tag(id: String): String =
            MessageDigest.getInstance("SHA-256").digest("nekko-runner:$id".toByteArray()).take(16).joinToString("") { "%02x".format(it) }
    }
}
