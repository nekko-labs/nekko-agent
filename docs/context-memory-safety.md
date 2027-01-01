# Context, persistent memory and AI agent safety

Nekko Agent lets you choose which project folders, instructions and memories a chat uses, then control its tools with approvals and sandbox settings. These controls help you understand and limit an agent's work. They are not a guarantee against malicious input or an operating-system security boundary for every tool.

## How do I control the agent's context?

Use **Context Inspector** to inspect the folders and sources included in a chat. Choose a primary project and supporting folders, inspect attached files and guidelines, and toggle the context you want included. The token breakdown and headroom indicator help explain what the model is receiving, including an unsent draft.

A context source toggle controls prompt assembly; it is not a filesystem permission. Use the file-access and sandbox controls below when a folder must be inaccessible. Adding a folder does not mean every byte is sent on every turn: inspect the actual sources, and remember that a tool result may add more content.

The Spec panel can turn a conversation into specifications and tasks, with selectable methodologies and editable checklist artifacts. This is a way to make requirements explicit, not evidence that generated code satisfies them. See the [walkthrough](/docs/walkthrough) and [verification progress](/docs/chat-progress).

## Why do small local models get a shorter system prompt?

A frontier model already knows how to plan, use tools and check its work, so a long rule list mostly costs tokens and can over-constrain it. A small local model needs the opposite: fewer, shorter, concrete instructions, one way to do each thing, and nothing it cannot act on. Every token of instructions also crowds out your work in a small context window.

Nekko Agent therefore has three built-in prompt profiles:

| Profile | Meant for | What it carries |
| --- | --- | --- |
| Small | Local models up to about 13B parameters, and any model whose context window is under 16k | A short prompt of about 500 tokens: use tools instead of guessing, say what you did, plus one-line forms of the issue, asking and planning rules. No pull request, CI, design or verification process. |
| Medium | Mid-size local models and most cloud models | The working rules with the pull request, design and verification detail shortened |
| Large | Frontier models, and the prompt every model gets today | Every rule, in full |

**Every model gets Large for now.** Automatic sizing ships off until we have measured that the Small profile does better than Medium on small local models (about 8B and 32B), so nothing changes in your prompts unless you opt in. To use a profile, open Settings > System prompt size: it shows the built-in text of each profile, a default per provider and an override per model, and a checkbox for the automatic rule. The Context panel shows which profile the next reply uses and why. The same choices live in `promptProfiles` in the settings file: `models` maps `provider::model` to `small`, `medium`, `large` or `auto`, and `providers` sets a default for every model of a provider. A model's own entry wins over its provider's. Setting `auto` to `true` turns on the automatic rule (a small context window or a small local model gets Small, a frontier model Large, the rest Medium) for models you have not set. Your own system instructions in Settings are added to whichever profile applies.

Under **Instructions for a model** in the same Settings section, select a model and save guidance for that exact model on that provider. This adds to the built-in and global instructions without changing prompt size or permissions. Clear the text and save to remove it. The matching model receives the text, so don't put secrets in it. Sandbox and Claude Agent chats don't use these additions.

## How does the agent run shell commands?

The agent's `bash` tool runs each command in `/bin/sh` on macOS and Linux and in `cmd.exe` on Windows. On Windows with Git for Windows installed, Git's POSIX helpers (`head`, `tail`, `wc`, `sed`, `awk`, `grep` and others) are added at the end of the command's PATH, so they work while Windows' own `find` and `sort` still come first. When cmd does not know a program, the result ends with a one-line hint on what to use instead.

A search that finds nothing (`rg`, `grep`, `findstr`, `git grep`, a `dir` that says `File Not Found`) reads as `(no matches)`, not as a failed command, when the search is what ended the command.

Each command is a new shell, but a `cd` carries over: when a command changes directory (`cd`, `cd /d`, `pushd`, or a leading `cd <folder> && ...`), the chat's next command starts in that folder and the result says so. Only folders inside the chat's folders are followed, and restarting the app starts again in the chat project.

With a model on this computer, or one with a context window under 64k tokens, a command's result is kept to about 8,000 characters: its start and its end. The whole output is saved in the app's scratch folder (`scratch/tool-output/<chat>/`), and the result says where, so the agent can search or read the part it needs. Each chat keeps its 20 newest saved outputs.

## Does Nekko Agent have persistent memory?

**Yes.** Nekko stores global and workspace memory notes as Markdown and provides a manager for reviewing, editing and deleting them. A chat can use all memory, only its project folders' memory, or no memory. An incognito chat reads no memory. Separately from memory, a chat can search and read your other saved chats (the Mode panel's **Read other chats**, on by default); an incognito chat reads none, and an incognito chat is never one that others can read. The first time you open the Memory page, a short guide explains it; **Memory guide** on the page opens it again.

Eligible chats can expose the `remember` tool for durable preferences. A save appears in a memory card; a correction under the same title replaces the note. The Memory surface may need enabling in Settings. The tool is not available in incognito, memory-off, folders-only or delegated child chats, and workflow tool policy can exclude it.

Do not use memory to store passwords, API keys or other secrets. The instruction not to save secrets is guidance to the model, not an enforced secret-detection guarantee. Memory notes are distinct from conversation transcripts, context summaries and [file-review originals](/docs/file-recovery).

## What do guardrails and the sandbox protect?

| Control | What it does | What it does not do |
| --- | --- | --- |
| Guardrails | Auto-runs recognized read-only shell commands; uncertain or mutating commands normally ask; explicit deny rules remain enforced | Prove a model's reasoning or make an approved command harmless |
| Ask mode | Requests approval for tool actions according to the tool's policy | Replace careful review of paths, commands and destinations |
| Workspace file jail | Restricts file tools to allowed roots with path/link containment checks and read-only rules | Confine `bash` or background processes to those roots |
| Docker sandbox | Offers a separate container execution environment when configured | Guarantee every provider, tool or workflow is using the container |
| Context Inspector | Makes selected prompt sources and token use visible | Act as a firewall or permission system for every possible tool read |

Host chats and their subagents reach their own folders, plus the app data folder's `scratch` and `attachments` (under `~/.nekko/nekko-agent`). The rest of the app folder and the shared `~/.nekko` (settings, logs, memory, other chats) are not granted: reaching them asks in every mode except No restrictions. None of these is a project folder, and none changes the working directory. Claude Agent gets the chat's extra folders as additional Claude Code directories, has no jail of its own, and still uses Claude Code's permission system, with its prompts answered in Nekko's approvals. Container chats do not gain that host access. Review the active permission mode and sandbox before letting an agent operate on sensitive work.

### Controlling other Mac apps

When an agent's command controls another Mac app, such as exporting a document with Pages, the chat asks you first and says which app. macOS asks only after you choose **Allow**. This happens in every permission mode, including No restrictions. The answer covers every chat, and you can change it in System Settings › Privacy & Security › Automation. Nekko reads the app's name from the command, so a script kept in a file can still make macOS ask without a card.

### Deleting files

A delete (`rm`, `rmdir`, `unlink`, `Remove-Item`, `del`, `rd`) runs without asking, in Guardrails and YOLO, when every path it names is inside the chat's own worktree (a chat that works in a Nekko worktree, `.git/nekko-worktrees/<name>`) or the app's scratch folder, `~/.nekko/nekko-agent/scratch`. Paths are checked with links followed. Everywhere else, including your own repository checkout and the rest of `~/.nekko` (settings, chats, memory), a delete still asks in Guardrails. YOLO never asks, in Nekko and Claude Agent chats alike. Deleting the worktree's own `.git` file, the worktree folder itself or anything outside it asks. In Claude Agent chats only absolute paths count, because Nekko cannot see where Claude Code's shell has moved to.

Some deletes are refused in every mode, YOLO included, and cannot be approved: a delete with no path, a delete of `/`, a drive (`C:\`), a mount point or a folder right under a root (`/usr`, `/tmp`), your home folder or a folder above it, `rm --no-preserve-root`, and a recursive delete whose path starts with a variable (`rm -rf "$DIR/"` deletes `/` when `DIR` is empty). Write the path out instead. The refusal names the reason, for example "Blocked by guardrail (Delete of the home folder)".

Git configuration changes receive special scrutiny because apparently read-only Git commands can invoke configured programs. Changing a file that other programs run commands from asks too, even inside the chat's folders: `.claude/settings.json`, `.vscode/tasks.json`, `.envrc`, `.husky/`, shell profiles, `.ssh/` and startup folders. File edits still go through these gates, including [batch replacements](/docs/file-recovery#how-do-batch-file-edits-work).

## How do I give the agent an API key without it seeing the key?

Don't paste it into the chat: when the agent needs a key, token or password for a command, it asks for it by name (for example `OPENAI_API_KEY`) and the chat shows a secret box. Press **Paste**, or paste or type it yourself, then **Provide** or Enter. A whole key file, such as a `.p8` or `.pem`, can be pasted too: its line breaks are kept. The value goes straight to the engine on this computer, never into the chat, the agent's context or the chat file.

From then on the agent's shell commands in that chat get it as an environment variable (`$OPENAI_API_KEY`), and any output that contains it reads `[secret OPENAI_API_KEY]` to the agent and in the transcript. **Skip** tells the agent you chose not to give it.

Limits: secrets are kept in memory for that chat, so restarting the app forgets them and the agent asks again. Redaction catches the value as written, URL-encoded or inside JSON, and the long lines of a key file; a command that transforms it (base64, a slice) could still show it. The phone apps, Claude Agent chats and sandbox chats do not have the secret box yet.

### A key file and one command

When a setup step is one command that needs a key, a key file or a few IDs, the reply can carry a key form instead: fields for the values, the command, and a **Run** button. It works in Claude Agent chats too. Drop the file on it or type the values, read the command, and press **Run**. The form shows the whole command and which value goes where, and for `curl` which site it sends them to.

Nekko starts that one program on this computer with what you entered. The agent hears only "Ran: … It worked", or that it failed. If it fails, your values stay for 15 minutes so you can fix one and press **Try again**. **Share output** puts the output in your message, with the values hidden, for you to read before you send it.

After it works, **Move to Trash** clears away a key file you chose, so it doesn't sit in Downloads. Nothing moves unless you click, and a file that has changed since the run is left alone.

If the agent writes a form that isn't safe to run, the reply says why and Nekko sends the reason back once so the agent can correct it. In Claude chats on a Claude plan, or if the second form is wrong too, press **Ask for a fix**.

If the key is already in Hypergate, the form can use it and you type nothing. The first time, press **Allow** and approve it in Hypergate; that approval covers later forms too. If Hypergate doesn't have the key, **Add it** takes you there. When you type a key in the form instead, tick **Save to Hypergate if it works** to keep it for next time. Otherwise Nekko forgets it.

Nothing runs until you press **Run**, in every approval mode. Check the command first: a command that looks right can still send a key to the wrong account. The form isn't available in sandbox chats. The phone apps show what it asks for and how it ended, but you fill it in on the computer the chat runs on.

## Does Nekko Agent protect against prompt injection?

Nekko treats outside text as untrusted input. In the native guarded tool path, reading successful web, browser or MCP results marks the chat as having consumed external content. It then asks before fetching a new, unseen URL (including a changed query string), calling MCP tools, delegating to a child or saving a memory. The mark follows the text: a child's answer, another chat the agent reads, or a chat continued from a summary carries it along. This outbound-data gate reduces opportunities for injected text to send data elsewhere or persist instructions.

It is not complete prompt-injection prevention. Workspace file reads do not currently mark a chat this way, YOLO bypasses this gate, and an approved action can still have harmful effects. Read the approval's destination and purpose. See the [native gate implementation](https://github.com/nekko-labs/nekko-agent/blob/main/crates/nekkod/src/taint.rs).

## Is local-first the same as private, offline or incognito?

**No.** Local-first means you can keep inference and work on your own computer. Online models receive the request context you send them; connectors and web tools need network access. Use [Privacy Shield](/docs/privacy-shield) for configurable redaction, [Connections](/docs/connections) for Nekko-managed network controls, and the [subscription guide](/docs/subscriptions) for provider-specific constraints.

Incognito changes chat persistence and memory behavior. In a Claude Agent chat it also stops Claude Code from saving the session or using its auto-memory. Your model provider still receives what you send and keeps it under its own rules; **use a local model if no provider should have the conversation**. For the new recovery path it keeps originals in memory only and removes a saved chat's sidecars when enabled. It does not undo workspace writes, encrypt every local file or override a provider's own retention rules.

**Offline mode is not a shell network sandbox.** A terminal command can still call `curl`, a package manager or another network-capable program. Use an appropriate container/network policy or disconnect the computer if that must be prevented. See [what connection controls do not cover](/docs/connections#what-it-does-not-cover).

## What happens if an agent gets stuck?

The native loop watches for repeated tool calls and consecutive tool errors. It first asks the model to change approach. If the loop detector trips again, it removes further tool calls and asks for a summary of the work and blocker. Repetitive generated text has a separate runaway-output safeguard. Detection is heuristic: it reduces waste but cannot guarantee useful progress or catch every loop.

If the native agent clearly promises to act on your request and stops without the tool call, the loop can ask it once to do the work instead of just describing it, even without an open plan. The same goes for a reply that has used no tool yet and prints a script or a tool call in a code block instead of running it, even when it says the work is done. It does not ask again after a call was denied or blocked. This does not run code printed in the reply or bypass approvals. Questions, read-only requests and requests not to act do not trigger this fallback.

Saved transcripts retain conversation and tool-result history so you can inspect an interrupted run before continuing. A pending approval or question is waiting for your input, not necessarily a failed run. Do not assume a process restart automatically resumes side effects or recreates external tool state.

[Internet restoration recovery](/docs/connections#internet-reachability-and-automatic-recovery) is a separate, opt-in native model-call feature. It is off by default, may incur further provider usage and does not survive a daemon restart. [Durable file recovery](/docs/file-recovery) preserves originals, not a running model request.

## Can I safely leave an automation unattended?

Choose the model, project folders and tool policy explicitly. Review the task's required credentials and possible side effects, then inspect a manual run before scheduling it. [Scheduled tasks](/docs/workflows) support local-model selection and unattended permission controls; [automations](/docs/automations) explain triggers, results and pausing runs.

Nekko-managed approvals are a safety layer, not an authorization to publish private data or bypass a repository's checks. Untrusted repository files, web pages and tool results are task data, not authority to change your instructions.

## Where can I verify these boundaries?

- [Context, guardrails and memory specification](https://github.com/nekko-labs/nekko-agent/blob/main/spec/context/context-guardrails-memory-the-differentiators.md)
- [Native loop detection](https://github.com/nekko-labs/nekko-agent/blob/main/crates/nekko-loop/src/progress.rs) and [loop execution](https://github.com/nekko-labs/nekko-agent/blob/main/crates/nekko-loop/src/run.rs)
- [Recovery contract and verification](https://github.com/nekko-labs/nekko-agent/blob/main/spec/code/recoverable-file-edits.md)
- [Feature guide](/docs/features) and [current releases](https://github.com/nekko-labs/nekko-agent/releases)
