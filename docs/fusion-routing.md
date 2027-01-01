# Fusion routing and model tiers

**Auto** in the composer means the Fusion Router can choose a model. In the model picker, the same setting is called **Automatic**. Choosing a primary model leaves Automatic on. Switch it off to stay on one model.

### Inspect a local model

In the desktop app or Local Web UI, choose the sliders beside a model on this computer’s Model Server. Change its context, parallel sessions, draft model, supported engine or advanced load controls without selecting it for the chat. These are the same saved settings as in Models, not overrides for this chat. They take effect on the next load. Use **Reload with these settings** only when you want to replace the running copy now.

On iOS and Android, open the settings button beside a Model Server model and choose **Save for next load**. The paired phone needs Change access and the computer must allow **Connected devices choose model settings**. Opening and saving each require confirmation. The computer offers settings for the model’s runtime. For GGUF, parallel slots, GPU layers and advanced load controls are available on llama.cpp, not flyx or Bloomery. **None** turns off speculative decoding on llama.cpp, flyx and MLX. Bloomery manages speculation itself and does not offer a draft control. Save an engine change to see the controls for that engine. An empty numeric setting uses the default. This saves the model’s settings on the computer without reloading it or changing the chat selection.

Hover over a local model or focus its name with the keyboard to see its details. On touch screens, use **Details** in the editor or the info button on read-only rows. Checking details does not select the model. The file path, parameter counts, quantization, context window and saved load settings appear when available. Configured context is the saved setting, not necessarily the maximum the model supports.

## Choose a routing strategy

1. Open the chat's model picker. Turn on **Automatic** beside Cloud and Local, or above them in a narrow window.
2. Choose an **Approach**: Balanced, Economical, Quality first or Capacity fallback. The same setting is in **Settings → Agents → Fusion routing**, which the row links to.

Balanced chooses a suitable capability level, then value. Economical prioritizes known per-turn cost among suitable models. Quality first prefers the strongest tier. Local first prefers a suitable local model, not an undersized one. Capacity fallback stays on the current provider while it has headroom. Fusion uses cached subscription limits and other active chats on the same sign-in as a pressure signal, without reading past chats or making another provider request. Selection uses deterministic rules, with no extra classifier-model call. The route reason explains the choice.

### Quick or complex

Balanced and Economical first read your message as a quick or a complex task. It is complex when it is longer than 600 characters, holds a code block, or uses a word for real work: *implement*, *debug*, *optimize*, *why does*. The words are known in English, Spanish, French, German, Portuguese, Italian, Japanese and Chinese (`packages/shared/src/complex-prompt.json`, read by the app and the daemon). Only the message itself is read, not the chat before it, so a short "go ahead with #123" counts as quick.

Strategy is shared by Fusion chats; permission to switch providers is per-chat. Turning the switch off keeps the primary model if one was chosen. Cloud-only/offline/incognito restrictions still apply and are not cleared by Fusion.

While Fusion chooses, the model button reads **Auto → Haiku 5.5**: the model that answers your next message. It updates as you type. In the list that model is marked **Next reply**. Hover either one for the reason.

## Classify your models

In **Settings → Agents → Fusion routing → Model capability tiers**, search for a model and choose **Small**, **Medium**, **Large**, or **Frontier**. The tier describes relative capability for your workload, not model file size.

Nekko suggests a tier from known model families and parameter-count labels. The suggestions are heuristics, not benchmark measurements. A manual selection is labelled **Your classification**; **Reset to suggested** removes the override. Classifications are scoped to the configured provider/account, so two local servers can classify the same model name differently. Unknown models stay **Unclassified** until you assign a tier; you can still pick one explicitly.

## Example: Medium local subagents

1. Classify your local coding model as **Medium**, if the suggestion is missing or wrong.
2. In the model picker's **Automatic** panel, open **Subagents** (also in Settings → Agents), set **Capability target → Medium** and select **Auto · prefer local**.
3. Enable **Automatic** in chats where using a different provider is allowed.

Automatic delegates choose the target tier, then the nearest smaller available tier, and never exceed the parent automatically. With several local providers, the requested tier wins over a smaller model on the first provider. Default Auto only considers already-loaded local models; prefer-local may use an unloaded one.

Without Fusion, those preferences stay on the chat's provider. A specific saved or agent-requested model on another provider is refused visibly instead of silently substituted. If no eligible automatic pick is available, the child inherits the parent model. **Same model as the chat** and exact picks remain available.

## Photos you attach

When your message or the chat has a photo, Fusion passes over models that can't see, including your chosen primary model. If none of your available models can see, it still answers, and the reply says the photo could not be read.

## Pictures and clips

In a Fusion chat, the strategy also picks the model for the pictures and clips the agent makes when nothing names one (the agent, the chat's Photo model, or **Settings → Agents → Pictures** win when they do). **Quality first** takes the strongest model, which may be a paid one on your OpenRouter account; the other strategies stay on this computer when a local model can do the job, and otherwise take the cheapest cloud model. A paid model still asks first with its price. The result says which model Fusion chose and why. Vector pictures (SVG) keep their own choice: Recraft when you have OpenRouter, else a traced local picture. Picture-model strengths are suggested from model names; they are estimates.

## Scope

These controls are implemented in the shared desktop/local-web renderer. The daemon enforces delegation permission, tier selection and saved-route/resume checks. Native phone clients do not yet edit these settings. Headless messaging keeps its existing same-provider Auto behavior. Claude Code's own subagents use its existing environment mechanism (Small/Medium/Large map to Haiku/Sonnet/Opus; Frontier caps at Opus), but live CLI compliance has not been verified. No model-based classifier or measured-latency routing is claimed.
