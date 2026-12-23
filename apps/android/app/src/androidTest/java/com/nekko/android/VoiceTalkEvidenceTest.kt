package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.ui.settings.DictationWordsSection
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.android.voice.*
import com.nekko.protocol.*
import org.junit.Rule
import org.junit.Test
import java.io.File

/** The voice screens that need no microphone, drawn with made-up words, in light and dark. */
class VoiceTalkEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private var dark by androidx.compose.runtime.mutableStateOf(false)
    private var body by androidx.compose.runtime.mutableStateOf<@androidx.compose.runtime.Composable () -> Unit>({})
    private var started = false

    private fun both(name: String, content: @androidx.compose.runtime.Composable () -> Unit) {
        if (!started) {
            started = true
            compose.setContent { NekkoTheme(dark = dark) { Column(Modifier.fillMaxSize().background(Nekko.palette.paper).padding(top = 48.dp)) { body() } } }
        }
        body = content
        for (d in listOf(false, true)) {
            dark = d
            shot("$name-${if (d) "dark" else "light"}")
        }
    }

    @Test fun firstUseSheet() {
        both("sheet-this-phone") { VoiceFirstUseContent("Studio Mac", true, PhoneSpeech.READY, "en-US", Engine.PHONE, {}, null, null, {}, {}) }
        both("sheet-download") { VoiceFirstUseContent("Studio Mac", false, PhoneSpeech.DOWNLOAD, "ja-JP", Engine.PHONE, {}, 40, null, {}, {}) }
    }

    @Test fun talkBar() {
        val pair = Interpret("en", "ja")
        both("talk-phases") {
            Column(Modifier.padding(16.dp)) {
                TalkBar(VoiceConversation.State(VoiceConversation.Phase.LISTENING, true, level = .6f, live = "Summarize what changed", overlaps = true), null, null, {}, {}, {})
                Spacer(Modifier.height(16.dp))
                TalkBar(VoiceConversation.State(VoiceConversation.Phase.WAITING, true, heard = "Summarize what changed in trailmix since yesterday", overlaps = true), null, null, {}, {}, {})
                Spacer(Modifier.height(16.dp))
                TalkBar(VoiceConversation.State(VoiceConversation.Phase.SPEAKING, true, reply = "Three commits landed on trailmix, mostly the tidewater importer.", said = 32, overlaps = true), null, null, {}, {}, {})
                Spacer(Modifier.height(16.dp))
                TalkBar(VoiceConversation.State(VoiceConversation.Phase.LISTENING, true, level = .3f), pair, null, {}, {}, {})
                Spacer(Modifier.height(16.dp))
                InterpretChip(pair, {})
            }
        }
        both("translate-sheet") { TranslateContent(null, "en", {}, {}) }
    }

    @Test fun words() {
        val prefs = PhonePrefs(object : PrefStore {
            private val m = HashMap<String, String>()
            override fun getString(name: String) = m[name]
            override fun putString(name: String, value: String?) { if (value == null) m.remove(name) else m[name] = value }
        })
        val vocab = VoiceVocabulary(prefs, { PcSettings() }, { true }, { }, { null })
        val lists = VoiceLists(
            words = listOf(VoiceWord("trailmix", listOf("trail mix")), VoiceWord("Kalaris", listOf("kala ris", "colaris"))),
            commands = listOf(VoiceCommand("1", "standup", "Summarize what changed since yesterday")),
        )
        both("settings-words") { Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) { DictationWordsSection(vocab, lists, true) } }
    }

    private fun shot(name: String) {
        compose.waitForIdle(); Thread.sleep(400); compose.waitForIdle()
        val inst = InstrumentationRegistry.getInstrumentation()
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("No native window screenshot")
        val dir = File(inst.targetContext.getExternalFilesDir(null), "voice-shots").apply { mkdirs() }
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}
