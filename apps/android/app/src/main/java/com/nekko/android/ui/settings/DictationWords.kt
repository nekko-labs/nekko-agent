package com.nekko.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.ui.components.SectionHeader
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.voice.VoiceVocabulary
import com.nekko.protocol.LearnedWord
import com.nekko.protocol.VoiceCommand
import com.nekko.protocol.VoiceLists
import com.nekko.protocol.VoiceWord
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Settings → Dictation → Words and Your commands (spec/phone/voice-words-commands-translate.md). The lists live
 * on the computer, so every device uses the same ones; a phone with no computer keeps its own copy.
 */
@Composable
fun DictationWordsSection(vocab: VoiceVocabulary, lists: VoiceLists, online: Boolean) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val learned by vocab.learned.collectAsStateWithLifecycle()
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(online) { vocab.refreshLearned() }
    fun act(block: suspend () -> Unit) { scope.launch { try { error = null; block() } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message } } }

    SectionHeader(stringResource(R.string.settings_words))
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.settings_words_help), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.padding(horizontal = 4.dp))
        if (lists.words.isEmpty()) Text(stringResource(R.string.settings_words_empty), style = MaterialTheme.typography.bodyMedium, color = p.inkFaint, modifier = Modifier.padding(horizontal = 4.dp, vertical = 8.dp).testTag("words.empty"))
        lists.words.forEach { word -> WordRow(word, onHeard = { act { vocab.setHeard(word.text, it) } }, onRemove = { act { vocab.removeWord(word.text) } }) }
        AddWord { text, heard -> act { vocab.addWord(text, heard) } }
        error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(horizontal = 4.dp).testTag("words.error")) }
        if (learned.isNotEmpty()) {
            Text(stringResource(R.string.settings_words_learned), style = MaterialTheme.typography.labelLarge, color = p.inkSoft, modifier = Modifier.padding(start = 4.dp, top = 16.dp))
            learned.forEach { l -> LearnedRow(l, onKeep = { act { vocab.keep(l.text) } }, onIgnore = { act { vocab.ignore(l.text) } }) }
            Text(stringResource(R.string.settings_words_learned_help), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp))
        }
    }

    SectionHeader(stringResource(R.string.settings_commands))
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.settings_commands_help), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.padding(horizontal = 4.dp))
        if (lists.commands.isEmpty()) Text(stringResource(R.string.settings_commands_empty), style = MaterialTheme.typography.bodyMedium, color = p.inkFaint, modifier = Modifier.padding(horizontal = 4.dp, vertical = 8.dp).testTag("commands.empty"))
        lists.commands.forEach { c -> CommandRow(c) { act { vocab.removeCommand(c.id) } } }
        AddCommand { say, text ->
            act {
                val phrase = com.nekko.android.voice.VoiceCommands.commandPhrase(say) ?: error(say.trim().let { s -> if (s.isEmpty()) "Say what you want to say." else "“$s” is taken or too long." })
                vocab.saveCommand(VoiceCommand(lists.commands.firstOrNull { it.say == phrase }?.id ?: java.util.UUID.randomUUID().toString(), phrase, text.trim()))
            }
        }
    }
}

@Composable
private fun WordRow(word: VoiceWord, onHeard: (List<String>) -> Unit, onRemove: () -> Unit) {
    val p = Nekko.palette
    var editing by remember { mutableStateOf(false) }
    var heard by remember(word) { mutableStateOf(word.heard.joinToString(", ")) }
    val remove = stringResource(R.string.settings_words_remove, word.text)
    Column(Modifier.fillMaxWidth().testTag("word.${word.text}")) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button) { editing = !editing }.padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(word.text, style = MaterialTheme.typography.bodyLarge, color = p.ink)
                if (word.heard.isNotEmpty()) Text(stringResource(R.string.settings_words_heard_as, word.heard.joinToString(", ") { "“$it”" }), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            IconButton(onClick = onRemove, modifier = Modifier.size(48.dp).semantics { contentDescription = remove }) { Icon(Icons.Outlined.Close, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp)) }
        }
        if (editing) Row(Modifier.fillMaxWidth().padding(start = 4.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(heard, { heard = it }, singleLine = true, label = { Text(stringResource(R.string.settings_words_heard)) }, placeholder = { Text(stringResource(R.string.settings_words_heard_hint)) }, modifier = Modifier.weight(1f).testTag("word.heard"))
            TextButton(onClick = { onHeard(VoiceVocabulary.heardList(heard)); editing = false }, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.settings_save)) }
        }
    }
}

@Composable
private fun AddWord(onAdd: (String, List<String>) -> Unit) {
    var text by remember { mutableStateOf("") }
    var heard by remember { mutableStateOf("") }
    Column(Modifier.fillMaxWidth().padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(text, { text = it }, singleLine = true, label = { Text(stringResource(R.string.settings_words_add)) }, modifier = Modifier.fillMaxWidth().testTag("words.add"))
        OutlinedTextField(heard, { heard = it }, singleLine = true, label = { Text(stringResource(R.string.settings_words_heard)) }, placeholder = { Text(stringResource(R.string.settings_words_heard_hint)) }, modifier = Modifier.fillMaxWidth().testTag("words.heard"))
        TextButton(onClick = { onAdd(text, VoiceVocabulary.heardList(heard)); text = ""; heard = "" }, enabled = text.isNotBlank(), modifier = Modifier.heightIn(min = 48.dp).testTag("words.addButton")) { Text(stringResource(R.string.settings_words_add_button)) }
    }
}

@Composable
private fun LearnedRow(word: LearnedWord, onKeep: () -> Unit, onIgnore: () -> Unit) {
    val p = Nekko.palette
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 4.dp).testTag("learned.${word.text}"), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(word.text, style = MaterialTheme.typography.bodyLarge, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                if (word.from == "project") stringResource(R.string.settings_words_learned_project) else stringResource(R.string.settings_words_learned_chats, word.chats ?: 2),
                style = MaterialTheme.typography.bodySmall, color = p.inkFaint,
            )
        }
        TextButton(onClick = onKeep, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.settings_words_keep), color = p.accent) }
        TextButton(onClick = onIgnore, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.settings_words_ignore), color = p.inkSoft) }
    }
}

@Composable
private fun CommandRow(c: VoiceCommand, onRemove: () -> Unit) {
    val p = Nekko.palette
    val remove = stringResource(R.string.settings_commands_remove, c.say)
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 4.dp).testTag("command.${c.say}"), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(c.say.replaceFirstChar { it.titlecase() }, style = MaterialTheme.typography.bodyLarge, color = p.ink)
            Text(c.text, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        IconButton(onClick = onRemove, modifier = Modifier.size(48.dp).semantics { contentDescription = remove }) { Icon(Icons.Outlined.Close, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp)) }
    }
}

@Composable
private fun AddCommand(onAdd: (String, String) -> Unit) {
    var say by remember { mutableStateOf("") }
    var text by remember { mutableStateOf("") }
    Column(Modifier.fillMaxWidth().padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(say, { say = it }, singleLine = true, label = { Text(stringResource(R.string.settings_commands_say)) }, modifier = Modifier.fillMaxWidth().testTag("commands.say"))
        OutlinedTextField(text, { text = it }, minLines = 2, maxLines = 4, label = { Text(stringResource(R.string.settings_commands_text)) }, modifier = Modifier.fillMaxWidth().testTag("commands.text"))
        TextButton(onClick = { onAdd(say, text); say = ""; text = "" }, enabled = say.isNotBlank() && text.isNotBlank(), modifier = Modifier.heightIn(min = 48.dp).testTag("commands.addButton")) { Text(stringResource(R.string.settings_words_add_button)) }
    }
}
