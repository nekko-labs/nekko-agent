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
import com.nekko.protocol.ModelInfo
import com.nekko.protocol.ProviderAccount
import com.nekko.protocol.PublicProvider

/**
 * The New chat model picker over one Claude login with a personal plan and an
 * organization seat (#2488), as a computer would list them. Synthetic accounts,
 * debug source set only, no pairing or relay calls. Launch with
 * `--ez identity false` to see the same providers without `account`, as a
 * computer from before #2488 lists them.
 */
class AccountsEvidenceActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val identity = intent.getBooleanExtra("identity", true)
        fun account(scope: String, name: String, plan: String) =
            if (identity) ProviderAccount(signedIn = true, email = "alex@example.test", scope = scope, name = name, plan = plan) else null
        val personal = PublicProvider("personal", "claude-code", "Claude subscription", true, account("personal", "Personal", "max"))
        val acme = PublicProvider("acme", "claude-code", "Claude subscription · account-2", true, account("organization", "Acme Inc", "team"))
        val models = { id: String -> listOf(ModelInfo("opus", id, "Claude Opus", false), ModelInfo("sonnet", id, "Claude Sonnet", false)) }
        val groups = listOf(ModelGroup(personal, models("personal")), ModelGroup(acme, models("acme")))
        val computers = ComputersState(
            providers = groups.map { it.provider },
            models = groups.associate { it.provider.id to it.models.orEmpty() },
            defaults = RemoteDefaults(favoriteModels = listOf("acme::opus")),
            limits = mapOf("personal" to LIMITS, "acme" to LIMITS.copy(planType = "team", windows = LIMITS.windows.map { it.copy(usedPercent = it.usedPercent / 4) })),
        )
        setContent {
            NekkoTheme(dark = false) {
                var pick by remember { mutableStateOf<ModelPick?>(ModelPick("personal", "opus")) }
                var effort by remember { mutableStateOf<Effort?>(Effort.HIGH) }
                Column(Modifier.fillMaxSize().background(Nekko.palette.paper).systemBarsPadding()) {
                    ModelPickerPage(computers, pick, effort, onPick = { pick = it }, onEffort = { effort = it }, onLoad = {}, onDone = {})
                }
            }
        }
    }
}
