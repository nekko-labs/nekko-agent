package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

/**
 * The lists voice keeps on the computer (`voice.words`, `voice.ignoredWords`, `voice.commands`;
 * packages/shared/src/voice.ts), their limits, and a chat's pair of languages. Fields this phone
 * does not know ride along in `extra` and are written back untouched.
 */
object VoiceLimits {
    const val WORDS = 200
    const val IGNORED = 500
    const val COMMANDS = 100
    const val WORD = 64
    const val HEARD = 8
    const val SAY = 60
    const val TEXT = 4000
}

/** A name to spell the user's way, and how it tends to be misheard. */
data class VoiceWord(val text: String, val heard: List<String> = emptyList(), val extra: JsonObject = JsonObject(emptyMap())) {
    fun toJson(): JsonObject = JsonObject(buildMap {
        putAll(extra)
        put("text", JsonPrimitive(text))
        if (heard.isNotEmpty()) put("heard", JsonArray(heard.map(::JsonPrimitive)))
    })

    companion object {
        fun list(e: JsonElement?): List<VoiceWord> = (e as? JsonArray).orEmpty().mapNotNull { item ->
            val o = item as? JsonObject ?: return@mapNotNull null
            val text = o.str("text")?.trim()?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val heard = o["heard"].arr().orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.trim()?.takeIf { s -> s.isNotEmpty() } }
            VoiceWord(text, heard, JsonObject(o - "text" - "heard"))
        }
    }
}

/** "Nekko, [say]" sends [text]. */
data class VoiceCommand(val id: String, val say: String, val text: String, val extra: JsonObject = JsonObject(emptyMap())) {
    fun toJson(): JsonObject = JsonObject(extra + mapOf("id" to JsonPrimitive(id), "say" to JsonPrimitive(say), "text" to JsonPrimitive(text)))

    companion object {
        fun list(e: JsonElement?): List<VoiceCommand> = (e as? JsonArray).orEmpty().mapNotNull { item ->
            val o = item as? JsonObject ?: return@mapNotNull null
            VoiceCommand(o.str("id") ?: return@mapNotNull null, o.str("say") ?: return@mapNotNull null, o.str("text") ?: return@mapNotNull null, JsonObject(o - "id" - "say" - "text"))
        }
    }
}

/** A name picked up from the user's projects or chats (`voice:words`); [chats] is how many it is in. */
data class LearnedWord(val text: String, val from: String, val chats: Int? = null) {
    companion object {
        fun list(e: JsonElement?): List<LearnedWord> = ((e as? JsonObject)?.get("learned") as? JsonArray).orEmpty().mapNotNull { item ->
            val o = item as? JsonObject ?: return@mapNotNull null
            LearnedWord(o.str("text") ?: return@mapNotNull null, o.str("from") ?: "chats", (o["chats"] as? JsonPrimitive)?.intOrNull)
        }
    }
}

/** The three lists as one value, so a phone with no computer keeps a copy. */
data class VoiceLists(
    val words: List<VoiceWord> = emptyList(),
    val ignored: List<String> = emptyList(),
    val commands: List<VoiceCommand> = emptyList(),
) {
    fun toJson(): JsonObject = buildJsonObject {
        put("words", JsonArray(words.map { it.toJson() }))
        put("ignoredWords", JsonArray(ignored.map(::JsonPrimitive)))
        put("commands", JsonArray(commands.map { it.toJson() }))
    }

    /** The `settings:update` patch that sets only [key]'s list: the rest of `voice` is left as it is. */
    fun patch(key: Key): JsonObject = buildJsonObject {
        put("voice", buildJsonObject {
            when (key) {
                Key.WORDS -> put("words", JsonArray(words.map { it.toJson() }))
                Key.IGNORED -> put("ignoredWords", JsonArray(ignored.map(::JsonPrimitive)))
                Key.COMMANDS -> put("commands", JsonArray(commands.map { it.toJson() }))
            }
        })
    }

    enum class Key { WORDS, IGNORED, COMMANDS }

    companion object {
        fun from(voice: JsonElement?): VoiceLists {
            val o = voice as? JsonObject ?: return VoiceLists()
            return VoiceLists(
                VoiceWord.list(o["words"]),
                o["ignoredWords"].arr().orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content },
                VoiceCommand.list(o["commands"]),
            )
        }

        fun parse(text: String?): VoiceLists = runCatching { from(kotlinx.serialization.json.Json.parseToJsonElement(text ?: return VoiceLists())) }.getOrDefault(VoiceLists())
    }
}

/** The two languages of a live translation (`Session.interpret`): two different codes of [LANGUAGES]. */
data class Interpret(val a: String, val b: String) {
    fun toJson(): JsonObject = buildJsonObject { put("a", a); put("b", b) }
    fun other(code: String): String = if (code == a) b else a
    operator fun contains(code: String) = code == a || code == b

    companion object {
        /** The languages translation runs between, as Whisper codes (`INTERPRET_LANGUAGES`). */
        val LANGUAGES = listOf("en", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "tr", "ar", "hi", "zh", "ja", "ko")

        fun from(e: JsonElement?): Interpret? {
            val o = e as? JsonObject ?: return null
            if (o.size != 2) return null
            val (a, b) = (o.str("a") ?: return null) to (o.str("b") ?: return null)
            return if (a != b && a in LANGUAGES && b in LANGUAGES) Interpret(a, b) else null
        }

        /** The `session:setOptions` patch that turns translation on, or off for null. */
        fun patch(pair: Interpret?): JsonObject = buildJsonObject { put("interpret", pair?.toJson() ?: JsonNull) }
    }
}
