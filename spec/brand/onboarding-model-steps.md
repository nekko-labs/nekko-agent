---
title: "Onboarding: models on this computer, cloud models, setting up, ready"
area: brand
---

# Onboarding: models on this computer, cloud models, setting up, ready

Build 2 of the v8 onboarding ([design](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/onboarding-nekko-guide-design-v8.html), parent [#4737](https://github.com/nekko-labs/nekko-agent/issues/4737)). It replaces the single Providers step with four screens that start from what is already on the computer and what this machine can run, instead of asking people to understand providers first. At least one model is required across the first two screens; Next on the first is always enabled.

**Status.** `[implemented as self-contained step components, unit-tested, captured in an isolated fixture; not yet wired into the live flow (waits for the flow rewrite, build 1); not run against a real engine, a real download or a real sign-in]`

**Models on this computer.**
- *Found on this computer* comes first, in a success-tinted section: models other apps already keep (Ollama, LM Studio, Jan, GPT4All, llama.cpp, the Hugging Face cache and the other known folders). The engine's folder scan already adopts these into the library on first start, so they are the library's models whose folder is not our own, grouped by app; embedding, speech, picture and draft files and unreadable files are left out. Servers already running on localhost (Ollama, LM Studio, vLLM) are listed beside them. Everything found is ticked, with "n of m ticked" and "Ready now, nothing to download".
- Found models are used where they are. There is **no "move into Nekko"**: the engine can adopt a file in place (`engine:importModel`) but has no operation that moves files, so the choice is not offered and the screen says Ollama and LM Studio keep working as before.
- *Recommended for you* ("for this computer" when nothing was found) lists the engine's picks for chat, code and vision for this hardware, with fit, size and speed, and a "For you" badge on the picks for the uses chosen in setup (everyday help until the flow passes the uses in). With nothing found, the "For you" picks are ticked; with found models, picks stay optional. A search of the catalog adds a specific model; its fit is judged from file size against the budget the engine reports, with no speed claimed.
- **Modest machine.** Decided from the engine's own recommendation data: models would run from system RAM (no usable GPU), or the budget for models is under 6 GiB, or the engine says the everyday pick is slower than its target. A modest machine gets "I picked small models that run on your ..." and a note: "Good for everyday jobs, not big ones. Your <hardware> runs these, but they won't handle large tasks very well. Add a cloud model next for those."

**Cloud models.** Every provider the Models page offers, grouped as Plans you pay for (Claude plan, ChatGPT plan), API keys (Claude API, OpenAI, Google Gemini, OpenRouter, Ollama Cloud, OpenAI-compatible) and Your cloud account (Bedrock, Vertex AI, Foundry). Optional, unless nothing was picked on this computer; on a modest machine it is recommended. Already-connected providers read Connected and are not picked again. The flow's primary button names what will be set up ("Set up 4 models") and stays unavailable with nothing picked anywhere.

**Setting up.** Side by side: found models connect (they need the engine, installed first when missing), downloads show the engine's real progress (bytes and percent, never a spinner alone), running servers are saved, and each cloud row signs in (plans in the browser) or takes a key through the same flow as the Models page. "Keep going; I'll finish in the background" continues while downloads finish. Failures say why on the row.

**Ready to run.** Each model is named. With both local and cloud models, "New chats start on" offers Auto, the local model or the cloud one. One kind needs no choice and becomes the default for new chats. Auto leaves the default as the app picks it: there is no router that sends quick jobs to the local model and big ones to the cloud, so Auto does not pin a provider yet.

**Privacy.** Nothing is written until setup starts. A key is only typed into the provider's own key flow; it never appears on screen or in a log. Nothing downloads before the person presses the button that names what will be set up.

**Not yet.** Moving found models into Nekko (needs an engine operation); a real Auto routing default; wiring into the live flow and saving uses (build 1).
