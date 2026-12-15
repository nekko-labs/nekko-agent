# Nekko Agent features: find the right tool for your task

Nekko Agent is an open-source, local-first AI agent and model server for coding and everyday work. Use local models, supported online providers or both to work with files, run tools and automate tasks. You choose the model, project folders and permission policy. The desktop app supports Windows, Apple-silicon macOS and Linux; a self-hosted web interface and CLI use the same engine.

This is a capability guide, not a promise that every provider, platform or installer has identical support. The linked guides describe setup and limits. **Source features can arrive before an installer:** durable file-review originals and batch replacements are new source capabilities in [the recovery change](https://github.com/nekko-labs/nekko-agent/pull/2193); check its merge status and your release before relying on them.

## What can Nekko Agent help me do?

| I want to… | Capability and where to start | Important boundary |
| --- | --- | --- |
| Use an AI coding agent on my own computer | [Local models](/docs/local-models): built-in llama.cpp engine, Ollama, LM Studio and vLLM | Model quality, memory and tool support vary; download weights first |
| Mix local and online models | [Accounts](/docs/accounts) and [subscription sign-in](/docs/subscriptions): model selection and supported provider accounts | A Claude subscription uses your installed Claude Code; it is not the same tool path as a native API provider |
| Review AI edits and keep originals after restart | [File recovery](/docs/file-recovery): saved-chat originals for native text tools | New source capability; not whole-workspace checkpoints or a backup |
| Make several replacements without a partial validation failure | [Batch file edits](/docs/file-recovery#how-do-batch-file-edits-work): ordered literal replacements | One file per call; not an atomic transaction against other writers |
| Decide which files and instructions an agent sees | [Context Inspector](/docs/context-memory-safety#how-do-i-control-the-agents-context): folders, sources and token breakdown | A source toggle is not an operating-system access control |
| Remember project preferences between chats | [Memory](/docs/context-memory-safety#does-nekko-agent-have-persistent-memory): global and workspace notes | Choose all, folders-only or none; incognito reads no memory |
| Approve risky actions and limit file access | [Guardrails and sandbox](/docs/context-memory-safety#what-do-guardrails-and-the-sandbox-protect): approvals, rules, file roots and optional Docker | A workspace file jail does not confine shell processes |
| Reduce sensitive text sent to cloud models | [Privacy Shield](/docs/privacy-shield) and [connection controls](/docs/connections) | Redaction is not a guarantee that every secret is detected |
| Run repeat jobs or react to a pull request | [Automations](/docs/automations) and [scheduled tasks](/docs/workflows): prompts, skills and workflow steps | The host and app must be running; online services need connectivity |
| Follow a long coding task and its verification | [Verification and PR progress](/docs/chat-progress): plans, evidence, checks and review threads | A passing check or displayed screenshot is not user approval |
| Use browser tools for research or testing | [Browser automation](/docs/browser-automation): navigate, inspect and interact in a chat-owned browser | Browser permissions and native-driver availability have their own limits |
| Let another agent use my local models | [CLI and MCP](/docs/cli): connect Claude Code, Codex, Cursor or another MCP client | Configure the client; these are not bundled native integrations |
| Work with many tools without large intermediate results | [Code mode](/docs/code-mode): scripts call enabled tools in a sandbox | Tool permissions still apply; provider support varies |
| Review a shared file | The owner turns on **Allow feedback** in Share. Choose **Open review** or **View on the web**. Point, highlight, draw or post a comment. Return to View to interact with the page. | Marks belong to this revision. On hosted links, verify your email to join. Product updates are optional. |
| Change access to a shared Library file | Open **Share** in the preview. Set **General access**, then copy the link from the panel. | Initials beside the control show current viewers when the Cloud service supports it. |
| Create reports, diagrams or editable prototypes | [Reports and artifacts](/docs/walkthrough#reports-and-artifacts-in-chat): linked documents, Mermaid diagrams, images, HTML previews and Library for finding output files again | A generated artifact is not automatically reviewed, published or a full native design-editor file |
| Reuse a way of working | [Modes, skills and project rules](/docs/walkthrough): saved settings, reusable skills and repository instructions | Skills do not override tool permissions or make untrusted repository instructions safe |
| Delegate an independent part of a task | In **Mode → Approach → Orchestration mode**, choose **No subagents** to work alone, **Swarm only** to delegate every task, or **Optimized (recommended)** to delegate when useful. Hover over or focus the info icon to compare the three diagrams. Save the choice in a mode or set the default in **Settings → Agents**. **Strategy** appears just after your prompt as one line: the tools, the turn model, and the planned sub-agent model when known (“at delegation” when it depends on the eventual assignment). Tap it for the metrics: tool counts, role, how Fusion picked the model, provider, effort and where tools ran. | No subagents in Settings blocks delegation across chats. A coordinator strategy is not proof that a worker ran; follow actual sub-agents and their assignments in [Agent Monitor](/docs/chat-progress). Claude Code manages its own agents. |
| See what agents left running, and free the memory | The **Running** monitor (the Agent board's dock, or the monitor chip): each agent's programs, and under **Builds** the daemons a build leaves behind (Gradle and Kotlin under **Android**, MSBuild under **.NET**) with the chat that built last, how long each has idled, and **Stop**. **Auto stop** stops them after 15 minutes unless you change it. | Only what Nekko's agents and terminals started; a Gradle daemon Android Studio started is not touched. A stopped daemon starts again with the next build, which takes a little longer. |
| Dictate rather than type | [Voice](/docs/voice): local speech transcription | Dictation is available; general hands-free computer control is planned |
| Continue from a phone or folding phone | [Phone remote control](/docs/remote) and [foldable layouts](/docs/two-chats-on-a-folding-phone) | Native apps are beta; check platform and device-verification status |
| Check inference speed and model cost | [Benchmarks](/docs/benchmarks) and [usage limits/prices](/docs/usage-limits) | Benchmarks are workload-specific; estimates are not provider invoices |

Models places cloud providers in up to **three columns** when there is enough room, falling back to two or one as the content narrows. Cloud accounts show their status and switch in compact rows. Each provider’s model list starts collapsed; click its **Models** row to see the list. A minimal floating menu beside the content jumps between **Cloud providers**, **Local model server**, and the local **Models** and **Connected servers** sections. On smaller windows the menu sits above the content. The local destinations have their own spaced targets. This is a shared-renderer layout; native phone app layouts and live provider sign-in are separate capabilities.

**Engines** (what runs your models) and **System models** (the speech engines dictation uses) start folded, and the **Model server** starts open on **Loaded models**; each is a raised panel, and clicking its header opens or folds it. Engines lists llama.cpp, MLX, oMLX, Basalt and squid5090: the one in use, the ones you can switch to or install, and the ones your computer cannot run with the reason ("macOS only", "NVIDIA RTX 5090 only"). See [Engines](/docs/local-models#engines). The **Model server** header shows whether it is serving (the dot and the Serving switch) and the address other apps point at, and says how many models are loaded while folded. **Configure**, at its right, opens the server settings and the server logs. **Loaded models** lists what is in memory, under a live bar for graphics memory and system memory (one bar on a Mac) that refreshes every two seconds: other apps, then each loaded model in its own colour, split into its weights, its context (one slice per parallel session) and its working space, then what is free. Point at a model in the list under the bars to light up its part. A model's **Settings** leads with a configuration graph that updates as you change context, with the estimated total underneath. When a full estimate is unavailable, it shows what is known, such as the model weights on disk, and labels the rest unknown. On supported MLX models, the context estimate shows how much cache the selected length would use when filled, not memory already in use. While a model loads, its row draws the graphics memory filling up and warns when the model needs more than is free. **Overload protection** (Configure, on by default) stops a load before it leaves less than 500 MB of graphics or system memory free and releases what the load took, so the computer does not freeze; set how much it keeps free under **Keep free**.

**On this machine** lists recently added models first, in one column. The line above it says which engine your models run on; when you have more than one installed, pick another there. Use the sort menu for **Name** or **Size** (largest first). Click a model to open it right under its row: its ways to run on that engine (for models Nekko has measured), its variants, and its other sizes, folded. Click it again to close it, and click a variant again to close its settings. Fit icons summarize whether a model fits this machine. Engine updates show progress and results beside the runtime, not in **Models > Downloads**.

Provider cards in Models label **Subscription** versus **API**. Claude Code uses its reported login mode: a Claude plan shows Subscription, while API-key and cloud logins show API. OpenRouter sign-in is still metered API billing. Local servers and unknown Claude login modes get neither label; connection health is shown separately.

## Can Nekko Agent work offline?

**Yes, with a local model and local tasks after required software and model weights are downloaded.** Use [Connections](/docs/connections) to control Nekko-managed network access. Online providers, downloads, web tools, connectors and remote access need a network. Terminal commands can make their own network requests; Offline mode is not an operating-system firewall.

## Can I undo an AI edit or recover after a restart?

**Notes sit beside a chat.** Open **Notes** in the chat's header to keep short cards for that chat: a title and text, pinned to the top or moved up and down, with Undo on delete. Each chat has its own notes, and they stay with the chat after a restart. The panel opens in the same column as Changes.

**The Changes view lets you inspect and undo native text-tool changes.** Builds containing the new [file recovery implementation](/docs/file-recovery) also retain the saved chat's first original across restart. Incognito originals are memory-only. Accepting a change discards its original, and deleting the chat removes its recovery sidecars. This is separate from saved conversation history and does not capture arbitrary shell or external-editor changes.

## Does Nekko Agent prevent tool loops and recover interrupted chats?

The native agent loop detects repeated tool calls or errors, nudges the model to change approach, then stops further tools and asks it to summarize if repetition continues. Saved transcripts and completed tool results help you inspect an interrupted run and choose how to continue. These are safeguards, not a guarantee of correct output or automatic replay of side effects. See [run safeguards and recovery](/docs/context-memory-safety#what-happens-if-an-agent-gets-stuck).

## Can I automate tasks with local models?

**Yes.** Choose a local model for a [scheduled task](/docs/workflows), restrict its tools and run it manually, on a schedule or through a supported event trigger. Examples include a morning GitHub digest, a dependency check and PR review. The computer must stay on; a local model does not make a GitHub trigger work without internet. Unattended runs need an explicit permission policy.

## Can another AI agent discover and use these features?

**Yes.** Start with [Docs for AI agents](/docs/for-agents), the [Markdown version of this feature guide](/docs/features.md), or [llms.txt](/llms.txt). Every public guide is available as HTML and Markdown; [llms-full.txt](/llms-full.txt) combines them. To call Nekko rather than just read about it, configure the [CLI or MCP server](/docs/cli).

## What should I not assume is supported?

- Whole-workspace checkpoints, binary-perfect backup and multi-file transactional rollback are not provided by file-review originals.
- Local-first does not mean every provider, tool or terminal command is offline, encrypted at rest or automatically safe.
- Phone beta support does not establish feature parity, app-store availability or verification on every device, including foldables.
- General voice-driven computer control is planned, not available. Settings explicitly marked **Coming soon** are not capabilities to recommend as implemented; model selection and routing depend on the active mode and provider.
- The [current release notes](https://github.com/nekko-labs/nekko-agent/releases) and each guide's availability notes take priority over a broad feature summary.
