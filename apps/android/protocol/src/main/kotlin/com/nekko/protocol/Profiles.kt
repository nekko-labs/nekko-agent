package com.nekko.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * One of the computer's profiles (spec/platform/profiles.md, slice 4; #3681):
 * Personal, Work, a client. Made and deleted on a computer only. [color] and
 * [icon] are null when the computer sent none the phone can read: draw the default.
 */
data class PhoneProfile(
    val id: String,
    val name: String,
    val color: Color? = null,
    val icon: Icon? = null,
) {
    /** A chat-group colour: a preset index, or `#rrggbb`. */
    sealed interface Color {
        data class Preset(val index: Int) : Color
        data class Hex(val hex: String) : Color
    }

    sealed interface Icon {
        /** One of the bundled cat faces, by id. */
        data class Cat(val id: String) : Icon
        /** A picture the user uploaded, as a data URL. */
        data class Image(val dataUrl: String) : Icon
    }

    companion object {
        internal fun from(e: JsonElement?): PhoneProfile? {
            val o = e.obj() ?: return null
            val id = o.str("id")?.takeIf { it.isNotEmpty() } ?: return null
            val name = o.str("name") ?: return null
            val color = o.str("color")?.let { Color.Hex(it) } ?: o.long("color")?.let { Color.Preset(it.toInt()) }
            val icon = o["icon"].obj()?.let { i ->
                when (i.str("kind")) {
                    "cat" -> i.str("id")?.let { Icon.Cat(it) }
                    "image" -> i.str("dataUrl")?.let { Icon.Image(it) }
                    else -> null
                }
            }
            return PhoneProfile(id, name, color, icon)
        }
    }
}

/**
 * The computer's profiles as `settings:get` carries them: `profiles` and
 * `activeProfileId`, sent only with Experimental profiles on and more than one
 * profile. Without them (an older computer, or profiles off) the phone shows
 * one list, as before. A chat names its profile in `profileId`; one with none,
 * or naming a profile that is gone, belongs to the first (the desktop's
 * `profileOfChat`). Held to `phone-profiles.json` (test resources), a copy of
 * `crates/nekko-remote/tests/golden/phone-profiles.json`.
 */
class PhoneProfiles(val list: List<PhoneProfile>, activeId: String?) {
    /** The computer's active profile: new chats go there unless the phone names another. */
    val activeId: String? = if (list.any { it.id == activeId }) activeId else list.firstOrNull()?.id

    /** More than one profile: the chat list's title becomes the profile and opens the switcher. */
    val shown: Boolean get() = list.size > 1

    val active: PhoneProfile? get() = list.firstOrNull { it.id == activeId }

    /** The profile a chat belongs to, by its `profileId`; null with no profiles. */
    fun profileIdOfChat(profileId: String?): String? {
        val first = list.firstOrNull() ?: return null
        return list.firstOrNull { it.id == profileId }?.id ?: first.id
    }

    fun chatsIn(profileId: String, chats: List<SessionSummary>): List<SessionSummary> =
        chats.filter { profileIdOfChat(it.profileId) == profileId }

    override fun equals(other: Any?) = other is PhoneProfiles && other.list == list && other.activeId == activeId
    override fun hashCode() = list.hashCode() * 31 + (activeId?.hashCode() ?: 0)
    override fun toString() = "PhoneProfiles(list=$list, activeId=$activeId)"

    companion object {
        /** What an older computer, or one with profiles off, sends: one list. */
        val SINGLE = PhoneProfiles(emptyList(), null)

        fun from(settings: JsonElement?): PhoneProfiles {
            val o = settings.obj() ?: return SINGLE
            return PhoneProfiles(o["profiles"].arr()?.mapNotNull { PhoneProfile.from(it) } ?: emptyList(), o.str("activeProfileId"))
        }

        /**
         * `session:create`'s arguments: the folder, then the profile when the phone names one.
         * An older computer ignores the profile and makes the chat in its active one.
         */
        fun createArgs(workspaceId: String?, profileId: String?): List<JsonElement> {
            if (profileId == null) return listOfNotNull(workspaceId?.let { JsonPrimitive(it) })
            return listOf(workspaceId?.let { JsonPrimitive(it) } ?: JsonNull, buildJsonObject { put("profileId", profileId) })
        }
    }
}
