package com.nekko.android.voice

import com.nekko.android.data.Caller
import com.nekko.android.data.PhonePrefs
import com.nekko.protocol.Channels
import com.nekko.protocol.LearnedWord
import com.nekko.protocol.PcSettings
import com.nekko.protocol.VoiceCommand
import com.nekko.protocol.VoiceLimits
import com.nekko.protocol.VoiceLists
import com.nekko.protocol.VoiceWord
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.Locale

/**
 * The user's words, ignored names and commands, and the names picked up for them. The computer holds
 * the lists (`voice.words`, `voice.ignoredWords`, `voice.commands`), so every device uses the same
 * ones; this phone keeps a copy for when it has no computer, and each change made here goes to the
 * computer first, then into the copy. Without a paired computer the copy is the list.
 */
class VoiceVocabulary(
    private val prefs: PhonePrefs,
    private val computer: () -> PcSettings,
    private val online: () -> Boolean,
    private val update: suspend (JsonObject) -> Unit,
    private val caller: () -> Caller?,
) {
    /** What the recognizer is given and a transcript is corrected with. */
    data class Snapshot(val own: List<VoiceWord> = emptyList(), val learned: List<String> = emptyList()) {
        val hints: List<String> by lazy { VoiceWords.hints(own, learned).take(MAX_HINTS) }
        fun fix(text: String): String = VoiceWords.fix(text, own, learned)
        companion object { val EMPTY = Snapshot() }
    }

    private val learnedNames = MutableStateFlow(LearnedWord.list(runCatching { kotlinx.serialization.json.Json.parseToJsonElement(prefs.get(LEARNED)) }.getOrNull()))
    /** Names picked up from the user's projects and chats that are not yet kept or ignored. */
    val learned: StateFlow<List<LearnedWord>> = learnedNames.asStateFlow()

    /** The lists in force: the computer's once it has answered, else this phone's copy. */
    fun lists(): VoiceLists = effective(computer(), prefs.get(LOCAL))

    fun snapshot(): Snapshot {
        mirror()
        val lists = lists()
        val skip = (lists.words.map { key(it.text) } + lists.ignored.map(::key)).toSet()
        return Snapshot(lists.words, learnedNames.value.map { it.text }.filter { key(it) !in skip })
    }

    /** Whatever the computer holds, copied here for when there is none. Call when it answers. */
    fun mirror() { computer().takeIf { it.known }?.let { val json = it.voiceLists.toJson().toString(); if (prefs.get(LOCAL) != json) prefs.set(LOCAL, json) } }

    /** Asks the computer which names it picked up; a failure leaves the names we had. */
    suspend fun refreshLearned() {
        val c = caller()?.takeIf { online() } ?: return
        val names = runCatching { LearnedWord.list(c.call(Channels.VOICE_WORDS)) }.getOrNull() ?: return
        learnedNames.value = names
        prefs.set(LEARNED, JsonObject(mapOf("learned" to JsonArray(names.map { buildJsonObject { put("text", it.text); put("from", it.from); it.chats?.let { n -> put("chats", n) } } }))).toString())
    }

    private suspend fun change(key: VoiceLists.Key, edit: (VoiceLists) -> VoiceLists) {
        val before = lists()
        val after = edit(before)
        if (after == before) return
        if (computer().known) {
            check(online()) { "Connect to your computer to change your words." }
            update(after.patch(key))
        }
        prefs.set(LOCAL, after.toJson().toString())
    }

    /** Adds [text], or sets how it is misheard when it is listed already. */
    suspend fun addWord(text: String, heard: List<String> = emptyList()) {
        val word = text.trim()
        require(word.isNotEmpty() && word.codePointCount(0, word.length) <= VoiceLimits.WORD) { "A word is one to ${VoiceLimits.WORD} characters." }
        change(VoiceLists.Key.WORDS) { l ->
            check(l.words.any { key(it.text) == key(word) } || l.words.size < VoiceLimits.WORDS) { "You can list ${VoiceLimits.WORDS} words." }
            val old = l.words.firstOrNull { key(it.text) == key(word) }
            val next = VoiceWord(word, cleanHeard(heard, word), old?.extra ?: JsonObject(emptyMap()))
            l.copy(words = if (old == null) l.words + next else l.words.map { if (it === old) next else it })
        }
        learnedNames.value = learnedNames.value.filter { key(it.text) != key(word) }
    }

    suspend fun setHeard(text: String, heard: List<String>) {
        change(VoiceLists.Key.WORDS) { l -> l.copy(words = l.words.map { if (it.text == text) it.copy(heard = cleanHeard(heard, text)) else it }) }
    }

    suspend fun removeWord(text: String) = change(VoiceLists.Key.WORDS) { l -> l.copy(words = l.words.filter { it.text != text }) }

    /** Keep: the picked-up name moves to the user's list. */
    suspend fun keep(name: String) = addWord(name)

    /** Ignore: removed for good, never offered again. */
    suspend fun ignore(name: String) {
        change(VoiceLists.Key.IGNORED) { l -> if (l.ignored.any { key(it) == key(name) }) l else l.copy(ignored = (l.ignored + name).takeLast(VoiceLimits.IGNORED)) }
        learnedNames.value = learnedNames.value.filter { key(it.text) != key(name) }
    }

    suspend fun saveCommand(command: VoiceCommand) = change(VoiceLists.Key.COMMANDS) { l ->
        check(l.commands.any { it.id == command.id } || l.commands.size < VoiceLimits.COMMANDS) { "You have ${VoiceLimits.COMMANDS} voice commands. Remove one first." }
        l.copy(commands = if (l.commands.any { it.id == command.id }) l.commands.map { if (it.id == command.id) command else it } else l.commands + command)
    }

    suspend fun removeCommand(id: String) = change(VoiceLists.Key.COMMANDS) { l -> l.copy(commands = l.commands.filter { it.id != id }) }

    private fun cleanHeard(heard: List<String>, word: String) = heard.map { it.trim() }.filter { it.isNotEmpty() && it.codePointCount(0, it.length) <= VoiceLimits.WORD && !it.equals(word, ignoreCase = true) }.distinct().take(VoiceLimits.HEARD)

    companion object {
        /** The computer's lists once it has answered, else this phone's copy (stored as [LOCAL] says). */
        fun effective(pc: PcSettings, local: String): VoiceLists = if (pc.known) pc.voiceLists else VoiceLists.parse(local)

        fun of(repo: com.nekko.android.data.ComputersRepository, prefs: PhonePrefs) = VoiceVocabulary(
            prefs, { repo.state.value.pcSettings }, { repo.state.value.conn == com.nekko.protocol.RelayState.ONLINE },
            { repo.updatePcSettings(it) }, { repo.caller },
        )
        const val MAX_HINTS = 100
        val LOCAL = PhonePrefs.string("voice.lists.v1", default = "")
        val LEARNED = PhonePrefs.string("voice.learned.v1", default = "")

        /** Letters and digits only, lowercased: what two spellings of a name share. */
        fun key(s: String) = s.filter { it.isLetterOrDigit() }.lowercase(Locale.ROOT)

        /** "ship notes, ship note" as the list it names. */
        fun heardList(text: String) = text.split(',').map { it.trim() }.filter { it.isNotEmpty() }
    }
}
