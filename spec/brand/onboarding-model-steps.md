---
title: "Onboarding: models on this computer, cloud models, setting up, ready"
area: brand
---

# Onboarding: models on this computer, cloud models, setting up, ready

Build 2 of the v8 onboarding ([design](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/onboarding-nekko-guide-design-v8.html), parent [#4737](https://github.com/nekko-labs/nekko-agent/issues/4737)). It replaces the single Providers step with four screens that start from what is already on the computer and what this machine can run, instead of asking people to understand providers first. At least one model is required across the first two screens; Next on the first is always enabled.

**Status.** `[wired into the live setup flow 2026-12-18, replacing the Providers step: pages models, cloud and setup (Setting up, then Ready); the uses saved on You feed the For you picks; Cloud models keeps a Skip so nobody is stuck without a model; a setup saved on the old providers page resumes on Models; run end to end against a real engine and download in an isolated profile; not run against a real Claude or ChatGPT sign-in]`

**Models on this computer.**
- *Found on this computer* comes first, in a success-tinted section: models other apps already keep (Ollama, LM Studio, Jan, GPT4All, llama.cpp, the Hugging Face cache and the other known folders). The engine's folder scan already adopts these into the library on first start, so they are the library's models whose folder is not our own, grouped by app; embedding, speech, picture and draft files and unreadable files are left out. Servers already running on localhost (Ollama, LM Studio, vLLM) are listed beside them. Everything found is ticked, with "n of m ticked" and "Ready now, nothing to download".
- Found models are used where they are. There is **no "move into Nekko"**: the engine can adopt a file in place (`engine:importModel`) but has no operation that moves files, so the choice is not offered and the screen says Ollama and LM Studio keep working as before.
- *Recommended for you* ("for this computer" when nothing was found) lists the engine's picks for chat, code and vision for this hardware, with fit, size and speed, and a "For you" badge on the picks for the uses chosen in setup (everyday help until the flow passes the uses in). With nothing found, the "For you" picks are ticked; with found models, picks stay optional. A search of the catalog adds a specific model; its fit is judged from file size against the budget the engine reports, with no speed claimed.
- **Modest machine.** Decided from the engine's own recommendation data: models would run from system RAM (no usable GPU), or the budget for models is under 6 GiB, or the engine says the everyday pick is slower than its target. A modest machine gets "I picked small models that run on your ..." and a note: "Good for everyday jobs, not big ones. Your <hardware> runs these, but they won't handle large tasks very well. Add a cloud model next for those."

**Cloud models.** Every provider the Models page offers, grouped as Plans you pay for (Claude plan, ChatGPT plan), API keys (Claude API, OpenAI, Google Gemini, OpenRouter, Ollama Cloud, OpenAI-compatible) and Your cloud account (Bedrock, Vertex AI, Foundry). Optional, unless nothing was picked on this computer; on a modest machine it is recommended. Already-connected providers read Connected and are not picked again. The flow's primary button names what will be set up ("Set up 4 models") and stays unavailable with nothing picked anywhere.

**Setting up.** Side by side: found models connect (they need the engine, installed first when missing), downloads show the engine's real progress (bytes and percent, never a spinner alone), running servers are saved, and each cloud row signs in (plans in the browser) or takes a key through the same flow as the Models page. "Keep going; I'll finish in the background" continues while downloads finish. Failures say why on the row, and a downloaded model with no engine to run it is a failure too.

**Ready to run.** Each model is named; only models on this computer and cloud accounts actually connected count, and a ticked account not yet signed in gets "<name> isn't signed in yet. Sign in any time in Models." While every model named is still downloading it reads "Almost there" too, says which are on their way and shows no ticks; Next then moves on at once instead of waiting for a model to load `[2026-12-22]`. If the engine install fails after it was queued, Ready shows that install’s failure reason even if the model weights finished downloading. A model or server that could not be set up is never counted as ready or "still downloading": Ready names it, says why, points to Models to try again, and leaves it out of what new chats can start on `[2026-12-30]`. When every model on this computer failed and a cloud account is connected, Ready asks before new chats start on the cloud. The yes is for the account shown, by its name or email: another login or organization asks again, also under the same provider. Until then Ready says the account is connected but not used yet, not that it is ready to run. Without it, new chats start in Local only, or, when the person changed or deleted that mode, in a fresh copy added to their modes under an id none of them uses (Make it yours reads and writes the same one); if the choice cannot be saved, here or on the cloud, setup stays on Ready and says so. What Ready saves replaces where the last chat ran and its choices, so the first chat after setup opens on this computer. Left unticked, new chats start in Local only, so a failed download never sends what you type off this computer `[2027-01-01]`. With nothing set up it reads "Almost there" / "Nothing is set up yet. Add a model any time in Models." With both local and cloud models, "New chats start on" offers the local model or the cloud one (no Auto/Fusion choice until a router exists). Next starts the engine when needed, waits for it to list the model, saves `defaultProviderId`, `defaultModelId` and `defaultSavedModeId` (`local` or `cloud`, since the starter Fusion mode ignored the default), and selects it, so the first chat replies without a manual pick or a restart. `[2026-12-18: verified end to end in an isolated profile]`

**Privacy.** Nothing is written until setup starts. A key is only typed into the provider's own key flow; it never appears on screen or in a log. Nothing downloads before the person presses the button that names what will be set up.

**Not yet.** Moving found models into Nekko (needs an engine operation); a real Auto routing default.

Ready names the cloud account from the same provider record it checks before saving consent. An installed model takes precedence over an older failed download once the engine can use it.

Setup checks the current Claude login before applying a cloud opt-in. An unavailable or mismatched identity keeps Ready open. A discovered server must pass its connection test, not merely be saved.

Saved servers remain pending until their connection checks finish. Ready cannot select a server based on its saved configuration alone.

Withdrawing cloud consent during verification prevents saving it. Download errors survive Back, and new servers must appear in the provider list before Ready offers them.

Cloud setup selects the named provider, with automatic model selection confined to that provider. A Claude Code API login without a plan identity is not offered as a Claude plan. Server-only setup does not wait for engine status.

A starred mode resets older overrides but retains overrides supplied in the same save. Mixed setup checks selected servers even if reading engine status failed.

Ready asks for consent even when only a connected cloud account remains after restart. Downloaded weights wait for their engine, and a cancelled engine install is stopped.

Next may finish while installation continues without selecting the unavailable engine. Superseded setup passes stop before changing downloads. Ready locks choices and shows progress while saving.

Accepted downloads continue after Next until superseded by another setup pass. Failed local-only setup saves offline defaults even with no listed cloud account. Consent remains locked through the page save.

Ready saves Local only and clears inherited remote routing during a pending local install. Disabled accounts do not count as connected. Cancelled model downloads are stopped.

Consent belongs to the selected connection, including its non-secret token-store reference. Replacing the reference requires fresh consent. Disabled Ollama Cloud providers are excluded.

Local fallback clears both the previous provider and model. Found models wait for the engine. A pending installation refusal remains visible after Back and return.

After Back and return, a superseded server check cannot start another probe or change the newer pass’s failure state.

Without organization IDs, setup requires a matching live Claude plan and, for organization seats, a matching organization name. Missing identity information cannot authorize cloud use.

A library entry only overrides a failed download when all selected parts are present. Empty saved provider IDs defer to discovery after installation.
