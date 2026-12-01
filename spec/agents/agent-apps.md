---
title: "Agent apps: working with the coding agents people already use"
area: agents
---

# Agent apps: working with the coding agents people already use

`[catalog shipped; OpenClaw (#3774), Agent apps page (#3775), ACP chats (#3776) and the Model Server APIs (#3777) planned]` Umbrella issue: #3773. Decision: [0132](../../docs/decisions/0132-agent-apps-run-through-acp.md).

## User intent

People already have a favourite coding agent: Claude Code, Codex CLI, OpenClaw, OpenCode, Hermes Agent, Droid, Pi, Oh My Pi, Cline, Copilot CLI, DeepSeek Harness or Qwen Code. Philip wants Nekko Agent to work with all of them, not replace them, in two ways:

- **Nekko as their model server.** Most people will run Nekko's Model Server for local models and point their agent app at it. OpenClaw comes first: "most people would use nekko for the server and run openclaw".
- **Nekko as their home.** Nekko can find, install and open each app, and run it inside a Nekko chat the way Claude Code runs today, with the same transcript, approvals, plan sheet and phone access.

The reverse also holds: an app that serves models (the OpenClaw gateway, Hermes's API server) can be added to Nekko as a provider.

## The apps

The catalog lives in `packages/shared/src/agent-apps.ts`, and every surface below reads it. Facts were read from each vendor's docs on 2026-12-01. The catalog's `unverified` field lists what we could not confirm.

| App | Runs in a Nekko chat through | Points at Nekko's models with | Serves Nekko |
| --- | --- | --- | --- |
| Claude Code | its existing harness | `ANTHROPIC_BASE_URL` (needs Messages, #3777) | |
| Codex CLI | ACP adapter `codex-acp` | `~/.codex/config.toml` (needs Responses, #3777) | |
| OpenClaw | `openclaw acp` (through its gateway) | `~/.openclaw/openclaw.json` `models.providers` | gateway `/v1/chat/completions`, port 18789 |
| OpenCode | `opencode acp` | `~/.config/opencode/opencode.json` | |
| Hermes Agent | `hermes acp` | `~/.hermes/config.yaml` | API server, port 8642 |
| Droid (preview) | `droid exec --output-format acp` | `~/.factory/settings.json` `customModels` | |
| Pi | ACP adapter `pi-acp` | `~/.pi/agent/models.json` | |
| Oh My Pi | `omp acp` | `~/.omp/agent/models.yml` | |
| Cline | `cline --acp` | not yet (endpoint config undocumented) | |
| Copilot CLI (preview) | `copilot --acp` | `COPILOT_PROVIDER_*` env on its terminal | |
| DeepSeek Harness (preview) | `dsh acp` | its profile's `cordis.patch.yml` | |
| Qwen Code | `qwen --acp` | `~/.qwen/settings.json` `modelProviders` | |
| Terminal | (a plain shell) | | |

Hermes Desktop is a desktop app with no CLI, so Nekko can only point it at the Model Server's address. It is not in the catalog.

## Journeys

### 1. Run OpenClaw on Nekko's local models (#3774)

1. Load a model in Nekko. The Model Server is at `http://127.0.0.1:11500/v1`.
2. In the Model Server section, or on OpenClaw's row on the Agent apps page, choose **Use with OpenClaw**.
3. Nekko shows the change it will make to `~/.openclaw/openclaw.json`: a `nekko` provider with the server's address, key and models, and optionally `nekko/<model>` as OpenClaw's default model. Nekko backs the file up, then writes only those keys.
4. OpenClaw now answers with Nekko's models. **Undo** removes the provider and restores the old default.

### 2. Use OpenClaw from Nekko (#3774)

**Add provider > OpenClaw gateway** fills in `http://127.0.0.1:18789/v1` and model `openclaw/default`, and asks for the gateway token, which goes in the vault. If the gateway's chat endpoint is off, Nekko says so and offers to turn it on in the config.

### 3. Find, install and open an app (#3775)

The **Agent apps** page lists every app with its mark, and shows whether it is installed and its version. A missing app shows its official install command, which Nekko runs in a Nekko terminal only when asked. **Open in terminal** starts the app in the chosen project folder. **Use Nekko's models** does for any app what journey 1 does for OpenClaw: it writes the app's own config after showing the diff and taking a backup, or sets env vars on that one terminal.

### 4. Chat with any app inside Nekko (#3776)

An installed ACP app appears in the model picker under **Agent apps**. Choosing it makes the chat run that app over ACP. Nekko shows the app's replies, tool calls and plan in the transcript and plan sheet. The app's permission requests use Nekko's approval UI. Stop cancels the turn, and the chat resumes the app's session later when the app supports it.

### 5. Codex and Claude Code on local models (#3777)

The Model Server also serves the OpenAI Responses API (`/v1/responses`, for Codex) and the Anthropic Messages API (`/v1/messages`, for Claude Code), translated onto the same local models, so both can use Nekko as their model server.

## Acceptance criteria

- Every config write shows a diff first, backs the file up beside the original (`<file>.nekko-backup-<date>`), touches only Nekko's own keys, and can be undone.
- Nekko never installs, updates or signs in to an app without the user's click. Install commands are the vendor's own, shown in full before they run.
- Nekko never reads or copies an app's credentials. The app signs in on its own, and Nekko only checks whether it is signed in when the app has a status command for that.
- Each message in an app chat is sent by a person. An unattended turn (automation, watch, auto-continue) goes through admission like Claude Code. An app whose plan terms forbid automated use, which we check per app before release, refuses it.
- Apps marked preview say so in the UI.

## Privacy and security

- A config that points an app at the Model Server holds the server's key only when the server has one, and only in that app's own config file. The OpenClaw gateway token is stored in Nekko's vault.
- In an ACP chat, the app's `fs/*` requests are limited to the chat's folders, and its `terminal/*` requests run in Nekko terminals that the user can see.
- Nekko does not redistribute any app. Copilot CLI's license, for example, forbids standalone redistribution.

## Status

- Implemented: the catalog with its tests (#3773).
- Planned: everything in the journeys.
