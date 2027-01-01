package com.nekko.android.voice

import com.nekko.android.R

/** The app's text for what the runner says about commands and translation. */
fun VoiceRunner.Say.resource(): Int = when (this) {
    VoiceRunner.Say.WHAT_SAY -> R.string.voice_say_what
    VoiceRunner.Say.TAKEN -> R.string.voice_say_taken
    VoiceRunner.Say.CONFIRM_NEW -> R.string.voice_say_confirm_new
    VoiceRunner.Say.CONFIRM_REPLACE -> R.string.voice_say_confirm_replace
    VoiceRunner.Say.SAVED -> R.string.voice_say_saved
    VoiceRunner.Say.LIMIT -> R.string.voice_say_limit
    VoiceRunner.Say.NEED_TEXT -> R.string.voice_say_need_text
    VoiceRunner.Say.NAME_BOTH -> R.string.voice_say_name_both
    VoiceRunner.Say.TRANSLATING -> R.string.voice_say_translating
    VoiceRunner.Say.STOPPED -> R.string.voice_say_stopped
    VoiceRunner.Say.SAVE -> R.string.voice_say_save
}
