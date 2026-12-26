package com.nekko.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import com.nekko.android.ui.chat.ChatGlow
import com.nekko.android.ui.chat.Composer
import com.nekko.android.ui.theme.NekkoTheme
import kotlinx.coroutines.delay

/**
 * The chat's glow handing the turn back and forth every 4 s (`--el every <ms>` for another pace), under a real message box (#5177), for frame
 * timing (`dumpsys gfxinfo`) and recordings outside a test rule, whose animation policy pauses the curtain.
 * `--ez dark true` for the dark theme, `--ez still true` to hold your turn (the at-rest case). Debug only.
 */
class GlowEvidenceActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val dark = intent.getBooleanExtra("dark", false)
        val every = intent.getLongExtra("every", 4_000)
        val still = intent.getBooleanExtra("still", false)
        setContent {
            NekkoTheme(dark = dark) {
                var boxTop by remember { mutableStateOf<Float?>(null) }
                var working by remember { mutableStateOf(false) }
                LaunchedEffect(still) { while (!still) { delay(every); working = !working } }
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
                    ChatGlow(agentTurn = working, boxTop = { boxTop })
                    Composer(running = working, blocked = null, queued = emptyList(), onSend = { _, _, _ -> }, onStop = {}, modifier = Modifier.navigationBarsPadding().onGloballyPositioned { boxTop = it.positionInWindow().y })
                }
            }
        }
    }
}
