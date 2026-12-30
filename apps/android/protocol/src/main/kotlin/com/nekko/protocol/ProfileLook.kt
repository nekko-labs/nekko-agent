package com.nekko.protocol

import java.util.Base64
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/**
 * The profile's name, colour and icon, as its account keeps them (spec/platform/profiles.md, "One profile
 * everywhere"): the same on every device. The phone shows it; it is chosen on a computer. The iPhone's `ProfileLook`.
 */
data class ProfileLook(
    val name: String,
    /** `0xRRGGBB`: what the cat wears. */
    val color: Int,
    val icon: Icon,
) {
    sealed interface Icon {
        /** A cat's id in `profile_cats.json`, an older icon's id included. */
        data class Cat(val id: String) : Icon

        /** A picture the person uploaded. */
        class Picture(val bytes: ByteArray) : Icon {
            override fun equals(other: Any?) = other is Picture && bytes.contentEquals(other.bytes)
            override fun hashCode() = bytes.contentHashCode()
        }
    }

    companion object {
        /** The desktop's group colours (`--zone-tint-0` to `-5`), which a look names by number. */
        private val TINTS = listOf(0x2FAE86, 0xE0952A, 0xE2704A, 0x4B98E0, 0xD25F93, 0x79A83A)
        private val HEX = Regex("#[0-9a-fA-F]{6}")
        private const val BASE64 = ";base64,"

        /** What every account starts with, until someone chooses. */
        val FIRST = ProfileLook("Personal", TINTS[0], Icon.Cat("mochi"))

        /** A look as Nekko Cloud sends it. What this version can't read falls back to [FIRST]'s part. */
        fun from(v: JsonElement?): ProfileLook? {
            val o = v as? JsonObject ?: return null
            val name = o.str("name") ?: return null
            val color = o["color"] as? JsonPrimitive
            val icon = o["icon"] as? JsonObject
            return ProfileLook(
                name,
                color?.takeIf { !it.isString }?.intOrNull?.let(TINTS::getOrNull)
                    ?: color?.contentOrNull?.takeIf(HEX::matches)?.drop(1)?.toInt(16) ?: FIRST.color,
                icon?.str("dataUrl")?.let(::picture) ?: icon?.str("id")?.let(Icon::Cat) ?: FIRST.icon,
            )
        }

        private fun picture(url: String): Icon? {
            if (!url.startsWith("data:image/") || BASE64 !in url) return null
            return runCatching { Icon.Picture(Base64.getDecoder().decode(url.substringAfter(BASE64))) }.getOrNull()
        }

        private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    }
}
