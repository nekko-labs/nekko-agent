package com.nekko.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.nekko.android.data.ComputersState
import com.nekko.android.data.ModelGroup
import com.nekko.android.data.ModelPick
import com.nekko.android.ui.chat.ModelPickerPage
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.RemoteDefaults
import com.nekko.protocol.Effort
import com.nekko.protocol.ModelEffort
import com.nekko.protocol.ModelInfo
import com.nekko.protocol.ProviderLimits
import com.nekko.protocol.PublicProvider

/**
 * The New chat model picker over one cloud provider and one local model server, as a
 * computer would list them. Offline renderer evidence: debug source set only, no
 * pairing or relay calls.
 */
class ModelTabsEvidenceActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val claude = PublicProvider("anthropic", "anthropic", "Claude API", true)
        val ollama = PublicProvider("ollama", "ollama", "Ollama", true)
        val groups = listOf(
            ModelGroup(claude, listOf(ModelInfo("claude-opus-5-5", "anthropic", "Claude Opus 5.5", false, effort = ModelEffort.of(listOf(Effort.LOW, Effort.MEDIUM, Effort.HIGH, Effort.XHIGH, Effort.MAX))), ModelInfo("claude-sonnet-5-5", "anthropic", "Claude Sonnet 5.5", false))),
            ModelGroup(ollama, listOf(ModelInfo("qwen3:8b", "ollama", "Qwen3 8B", true))),
        )
        val computers = ComputersState(
            providers = groups.map { it.provider },
            models = groups.associate { it.provider.id to it.models.orEmpty() },
            defaults = RemoteDefaults(favoriteModels = listOf("ollama::qwen3:8b")),
            limits = mapOf(groups[0].provider.id to LIMITS),
        )
        setContent {
            NekkoTheme(dark = false) {
                var pick by remember { mutableStateOf<ModelPick?>(ModelPick("anthropic", "claude-opus-5-5")) }
                var effort by remember { mutableStateOf<Effort?>(Effort.HIGH) }
                Column(Modifier.fillMaxSize().background(Nekko.palette.paper).systemBarsPadding()) {
                    ModelPickerPage(computers, pick, effort, onPick = { pick = it }, onEffort = { effort = it }, onLoad = {}, onDone = {})
                }
            }
        }
    }
}

/** Synthetic plan limits: a quiet window, and one close to its end. */
internal val LIMITS = ProviderLimits(
    planType = "max",
    windows = listOf(
        ProviderLimits.Window("5h", "5 hours", 62.0, System.currentTimeMillis() + 2 * 3_600_000L, "allowed", "session"),
        ProviderLimits.Window("7d", "7 days", 84.0, System.currentTimeMillis() + 3 * 86_400_000L, "warning", "weekly"),
    ),
    updatedAt = System.currentTimeMillis(),
)
