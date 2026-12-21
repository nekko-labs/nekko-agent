package com.nekko.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

/** The three modes whose Configurations panel keeps saved configurations (`MediaConfigMode`). */
enum class MediaMode(val wire: String) {
    VOICE("voice"), PHOTO("photo"), VIDEO("video");

    companion object {
        fun of(s: String?) = entries.firstOrNull { it.wire == s }

        /** The panel a chat of this type shows; null for an ordinary chat. */
        fun ofChatType(chatType: String?): MediaMode? = when (chatType) {
            "voice" -> VOICE
            "image" -> PHOTO
            "video" -> VIDEO
            else -> null
        }
    }
}

/**
 * A named set of a mode's settings saved on the computer (`AppSettings.mediaConfigurations`). A phone
 * lists, applies, saves, stars and deletes them. Applying goes through
 * `mediaConfigurations:apply`, so the computer writes the chat's settings (fractions included).
 */
data class MediaConfiguration(val id: String, val name: String, val mode: MediaMode, val params: JsonObject) {
    /** What the folded chip and the list say after the name: the model and shape, or the voice and task. */
    val modelId: String? get() = (params["modelId"] as? JsonPrimitive)?.contentOrNull
    val width: Double? get() = (params["width"] as? JsonPrimitive)?.doubleOrNull
    val height: Double? get() = (params["height"] as? JsonPrimitive)?.doubleOrNull

    companion object {
        const val MAX_PER_MODE = 24

        fun list(e: JsonElement?): List<MediaConfiguration> {
            val seen = HashSet<String>()
            return e.arr()?.mapNotNull { v ->
                val o = v.obj() ?: return@mapNotNull null
                val id = o.str("id")?.takeIf { it.isNotBlank() && it.length <= 128 } ?: return@mapNotNull null
                val mode = MediaMode.of(o.str("mode")) ?: return@mapNotNull null
                if (!seen.add(id)) return@mapNotNull null
                MediaConfiguration(id, o.str("name")?.trim()?.takeIf { it.isNotEmpty() }?.take(40) ?: id, mode, o["params"].obj() ?: JsonObject(emptyMap()))
            }.orEmpty()
        }

        fun defaults(e: JsonElement?): Map<MediaMode, String> {
            val o = e.obj() ?: return emptyMap()
            return MediaMode.entries.mapNotNull { m -> o.str(m.wire)?.let { m to it } }.toMap()
        }

        fun forMode(all: List<MediaConfiguration>, mode: MediaMode): List<MediaConfiguration> = all.filter { it.mode == mode }.take(MAX_PER_MODE)

        fun nameOk(name: String) = name.isNotBlank() && name.length <= 40 && name.none { it.code <= 31 || it.code in listOf(127, 133, 8232, 8233) }
        fun idOk(id: String) = id.length <= 64 && Regex("[a-z0-9][a-z0-9-]*").matches(id)
        fun saveArgs(chatId: String, mode: MediaMode, name: String): List<JsonElement> {
            require(Regex("[A-Za-z0-9_-]{1,128}").matches(chatId) && nameOk(name))
            return listOf(JsonPrimitive(chatId), JsonPrimitive(mode.wire), JsonPrimitive(name))
        }
        fun setDefaultArgs(mode: MediaMode, id: String?): List<JsonElement> {
            require(id == null || idOk(id))
            return listOf(JsonPrimitive(mode.wire), id?.let(::JsonPrimitive) ?: JsonNull)
        }
        fun deleteArgs(id: String): List<JsonElement> {
            require(idOk(id))
            return listOf(JsonPrimitive(id))
        }

        /** The `mediaConfigurations:apply` arguments. */
        fun applyArgs(chatId: String, configId: String): List<JsonElement> = listOf(JsonPrimitive(chatId), JsonPrimitive(configId))
    }
}

/** Photo's and Video's shapes (the desktop's five), drawn as boxes at their own proportions. */
data class ImageShape(val key: String, val width: Int, val height: Int) {
    val size: String get() = "${width}x$height"

    companion object {
        val ALL = listOf(
            ImageShape("square", 1024, 1024), ImageShape("wide", 1024, 576), ImageShape("tall", 576, 1024),
            ImageShape("landscape", 1024, 768), ImageShape("portrait", 768, 1024),
        )

        fun of(width: Double, height: Double): ImageShape? = ALL.firstOrNull { it.width.toDouble() == width && it.height.toDouble() == height }
    }
}
