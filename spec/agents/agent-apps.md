---
title: "Agent apps: working with the coding agents people already use"
area: agents
---

# Agent apps: working with the coding agents people already use

`[catalog and OpenClaw in both directions (#3774) implemented, real-OpenClaw run unverified; Agent apps page and the writers for seven apps (#3775) implemented, no real app run; ACP chats (#3776) and the Model Server APIs (#3777) planned]` Umbrella issue: #3773. Decision: [0132](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0132-agent-apps-run-through-acp.md).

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
| Antigravity CLI (preview) | `agy acp --disable-telemetry` | not offered (Gemini-API endpoint only) | |
| Terminal | (a plain shell) | | |

Hermes Desktop is a desktop app with no CLI, so Nekko can only point it at the Model Server's address. It is not in the catalog.

## Journeys

### 1. Run OpenClaw on Nekko's local models (#3774)

1. Load a model in Nekko. The Model Server is at `http://127.0.0.1:11500/v1`.
2. In the Model Server section, or on OpenClaw's row on the Agent apps page, choose **Use with OpenClaw**.
3. Nekko shows the change it will make to `~/.openclaw/openclaw.json`: a `nekko` provider with the server's address, key and models, and optionally `nekko/<model>` as OpenClaw's default model. Nekko backs the file up, then writes only those keys.
4. OpenClaw now answers with Nekko's models. **Undo** removes the provider and restores the old default.

How it behaves:

- The action sits beside the Model Server's address (Models > Model server). The Agent apps page's OpenClaw row (#3775) will open the same dialog.
- The file is the one OpenClaw reads: `OPENCLAW_CONFIG_PATH`, then `OPENCLAW_STATE_DIR`, then the `OPENCLAW_PROFILE` folder, then `~/.openclaw/openclaw.json` under `OPENCLAW_HOME`. The dialog names the path.
- Nekko writes `models.providers.nekko` as `baseUrl` (`http://127.0.0.1:<port>/v1`), `api: "openai-completions"`, `apiKey` (the Model Server's key) or `auth: "none"` when it has none, and `models` (the chat models the server lists). With the default switch on it also sets `agents.defaults.model.primary` to `nekko/<model>`.
- Comments, quoting, indentation and every other key stay as they were: the edit is made in the file's own text. The key is masked in the diff.
- A file that does not parse, or has no object at the top, is refused with its line number and nothing is written. A Model Server with no models is refused. A Model Server that is not running is written with a notice.
- Undo restores each key from a journal kept in Nekko's data folder, applying twice still undoes to the file as it was before the first write, and a default the person changed since is left alone.

### 2. Use OpenClaw from Nekko (#3774)

**Add provider > OpenClaw gateway** fills in `http://127.0.0.1:18789/v1` and model `openclaw/default`, and asks for the gateway token, which goes in the vault. If the gateway's chat endpoint is off, Nekko says so and offers to turn it on in the config.

How it behaves:

- The preset sits under **More** in the add-provider strip. It is an OpenAI-compatible provider that pins `openclaw/default` (`customModelId`), so that model is offered even when the gateway keeps `/v1/models` for its operator. Agents the gateway lists (`openclaw/<agentId>`) appear after it.
- If OpenClaw's config sets `gateway.port`, the address uses it. The token is optional, for a gateway with no auth.
- When the config says `gateway.http.endpoints.chatCompletions.enabled` is off, or the gateway answers 404, the preset says the endpoint is off and offers the same diff, backup and Undo to turn that one key on. When the config cannot be found it names the key instead. The gateway needs a restart afterwards.
- The gateway's token is never read from OpenClaw's config.
- The phones show no mark for any OpenAI-compatible preset (Gemini, Ollama Cloud, this one), and the gateway lives on the computer, so there is no phone UI and no parity gap.

### 3. Find, install and open an app (#3775)

`[removed 2026-12-15, #5034]` The Agent apps page is gone from Models, with its side-menu entry and the **Go to Agent apps** command. Philip: "remove the agent apps list from models. We don't need to list out the other available ones. The only case where we want to know others installed is if we're referencing models from another apps folder or using their model server that's running. This should only be a check when we visit the models page and the user clicks add model provider, then we should detect what is running." Nekko no longer lists, installs or opens other coding agents, and no longer offers **Use Nekko's models** or the Local model switch per app from a page. What stays: **Use with OpenClaw** on the Model Server (journey 1), the Model Server's own folder list (models in another app's folder), agent-app chat providers already set up, Google AI plan under Add provider, and the daemon's detection and config-writer channels, which nothing in the desktop calls for now. Looking for another app's running model server happens only when the person adds a local server (see *Local-model auto-discovery* in [models and providers](../models/models-providers.md)). The rest of this section describes the page as it was built.

The **Agent apps** page lists every app with its mark, and offers **Check installation** for one app at a time. Clients like Orca can connect to the Model Server address directly without discovery or registration. A missing app shows its official install command, which Nekko runs in a Nekko terminal only when asked. **Open in terminal** starts the app in the chosen project folder. **Use Nekko's models** does for any app what journey 1 does for OpenClaw: it writes the app's own config after showing the diff and taking a backup, or sets env vars on that one terminal.

How it behaves:

- An installed app that can run a chat here (over ACP) has a **Local model** switch: on, its chats skip Nekko's internet reachability checks and connection notices (`acpAgent.localModel` on the app's `acp-<id>` provider, created on first use; spec [internet recovery](../chat/internet-recovery.md)).
- The page is the **Agent apps** section of Models (side menu entry, and **Go to Agent apps** in the command palette). It sits with the Model Server and the cloud providers because "use Nekko's models" and Claude's setup (**Claude setup** on its row opens Add provider's Claude setup) already live there.
- Only **Check installation** or **Refresh** asks the daemon for that row. Opening Models, returning to the window and connecting a client never scan the catalog. The daemon checks PATH and vendor folders using metadata only. It does not start the app, including Store aliases. A version appears only when package metadata identifies it. Concurrent checks share work across windows. Refresh checks the current installation again after installs, updates and removals.
- A row shows only what applies: not installed gives the install command (behind **Install**, in full with **Copy** and **Install in terminal**) or a link to the vendor's page when none is documented for this system; installed gives **Open in terminal**, plus **Use Nekko's models** when the Model Server speaks the app's API. A preview app carries a *Preview* tag. An installed config-file app with no verified writer says *not available yet*.
- Install and open run in a visible Nekko terminal, on a click only. Open uses the open project, or a folder chosen at the top of the page, else the home folder.
- An env-based app (Claude Code, Copilot CLI) opens in a terminal whose environment holds the Model Server's address and key (`terminal:create` with `agentEnv`, filled by the daemon from the catalog's templates; only `ANTHROPIC_*` and `COPILOT_*` names are accepted). The key is never written to a file, a shell profile or the renderer.
- Marks are Lobe Icons (MIT). Droid, Oh My Pi and DeepSeek Harness have none there, so they show the generic agent mark.
- Use Nekko's models writes the app's own config for OpenClaw, Codex CLI (TOML), OpenCode (JSONC, V1 schema), Hermes Agent (YAML), Droid, Pi, Oh My Pi (YAML) and Qwen Code, each read from the vendor's docs on 2026-12-01 (`crates/nekko-appconfig`, one adapter per app, a `Document` per format). TOML and YAML are edited in place so comments and layout stay. What each adapter writes is in [Agent apps](../../docs/agent-apps.md); the catalog's `unverified` lists what is still open.
- Not available yet, and why: DeepSeek Harness (its `cordis.patch.yml` is a list of plugin entries under a profile folder Nekko cannot name), Cline (no documented file for a custom endpoint; `cline auth -b` sets one from the command line). OpenCode V2 configs are refused (a different schema, and the docs name no way to tell the versions apart). Droid, Pi and Oh My Pi get the models but no default: the vendors' docs put the default somewhere Nekko does not write.
- Phones: none. This is a desktop setup page (it opens terminals and edits files on the computer), and the phones have no equivalent, so there is no parity gap row.

### 4. Chat with any app inside Nekko (#3776)

A chat can run an installed ACP app over ACP (a provider of kind `acp-agent`, id `acp-<app id>`). The model picker no longer lists agent apps (2026-12-03): Philip found the **Agent apps** group in the model window and wanted it gone, since the picker is for models. A chat already on an app keeps it and the chip names the app, but there is no way to start a new one until a different entry point is chosen (open question). One exception (2026-12-08, decision 0161): an app that is how a subscription runs is listed under its plan's name, so Antigravity CLI appears as **Google AI plan** ([details](../models/google-ai-plan-through-antigravity.md)). Nekko shows the app's replies, tool calls and plan in the transcript and plan sheet. The app's permission requests use Nekko's approval UI. Stop cancels the turn, and the chat resumes the app's session later when the app supports it.

How it behaves:

- **One process per chat**, kept between messages and ended after 5 idle minutes (15 until 2026-12-06, #4220), or at once when the chat is archived or deleted. The chat stores the app's session id, the app and the folder, so a later message asks the app to `session/resume` or `session/load` it, else starts a new session. A change of app or folder starts a new one.
- **Launch from a table, not from settings.** The daemon starts an app by catalog id from its own table (`crates/nekko-acp/src/catalog.rs`), so a provider config can only name an app Nekko already trusts. A test fails when that table and `packages/shared/src/agent-apps.ts` differ.
- **Approvals** follow the chat's mode as a Claude Code prompt does: Ask asks every time, Guardrails lets read-only commands and edits inside the chat's folders run, YOLO allows, Plan asks. Only a one-time allow or reject is ever answered, never "always". Stop withdraws a waiting request and tells the app it was cancelled. Whether an app asks at all is its own setting (OpenCode allows its own edits by default).
- **Folders and terminals.** `fs/*` only inside the chat's folders (links followed, git configuration refused, a file other programs run commands from asked about first). `terminal/*` runs in a Nekko terminal listed for the chat, allowed by the app's own permission request or else by the mode.
- **Model and mode.** If the app offers models in `session/new` the picker's model is set on it, and Nekko's plan mode switches the app to its own plan mode when it has one; otherwise the chat shows the app's name only.
- **Policy row per app, for turns nobody sent** (a scheduled task, a watch, continuing at a limit). Every message is a person's. An unattended one goes through admission like Claude Code, and each app has a row in the table: Codex CLI and Copilot CLI (billed on a consumer plan) refuse it, and every other app allows it as any agent would. A provider's `acpAgent.allowUnattended: true` opts one in, for an app signed in with an API key. No plan terms were read per app for this change; the rows other than those two are a default, not a finding.
- **Not carried over from the Claude Code path:** Nekko's own tools through a bridge (watch, pictures, chat naming), sub-agent child chats, the Logs-drawer mirror of shell commands, MCP servers, and compaction (the app keeps its own context).

What was run, by app (2026-12-01, this machine):

| App | Result |
| --- | --- |
| OpenCode 1.18.18 | Verified through the real daemon: replies, a mapped file read, session id saved. Its own permission settings never asked, so its approvals are verified on the fake agent only. |
| Hermes Agent, OpenClaw 2026.11.12 | Start and `initialize`; `session/new` fails here (Hermes has no model provider set up, OpenClaw's gateway is not running). Unverified past that. |
| Codex CLI, Droid, Pi, Oh My Pi, Cline, Copilot CLI, DeepSeek Harness, Qwen Code, Antigravity CLI | Not installed here: unverified. Droid, Copilot CLI and DeepSeek Harness are marked preview until a real session passes. |

### 5. Codex and Claude Code on local models (#3777)

The Model Server also serves the OpenAI Responses API (`/v1/responses`, for Codex) and the Anthropic Messages API (`/v1/messages` and `/v1/messages/count_tokens`, for Claude Code), translated onto the same local models with the same key (Bearer or `x-api-key`) and load-on-demand, so both can use Nekko as their model server.

1. Claude Code: `ANTHROPIC_BASE_URL=http://127.0.0.1:11500` (no `/v1`, Claude Code adds it), `ANTHROPIC_AUTH_TOKEN` set to the server's key, `ANTHROPIC_MODEL` set to a model id from `/v1/models`.
2. Codex: `model_provider = "nekko"` and a `[model_providers.nekko]` block with `base_url = "http://127.0.0.1:11500/v1"`, `env_key` and `wire_api = "responses"`.
3. A model name the server does not have (Claude Code's default `claude-sonnet-...`, Codex's own default) is answered by the model used most recently, with the real one in an `x-nekko-model` response header. With no model loaded the request fails with a message naming the setting to use.
4. Streaming, tool calls and results, multi-turn history, images (when the model takes them) and the model's reasoning text work in each API's own event format. Hosted tools, `previous_response_id` and exact `count_tokens` do not: `count_tokens` is an estimate (about four characters a token) that never loads a model.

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
- Implemented, journeys 1 and 2 (#3774): the config writer (`crates/nekko-appconfig`: plan with diff, backup, in-place edit, journal, undo; unit tests for a fresh file, existing providers, updating `nekko`, `auth: "none"`, backup, undo, a malformed file) and its daemon channels `appconfig:status`, `appconfig:plan`, `appconfig:apply` (tested end to end in a scratch home); Use with OpenClaw in the Model Server section; the OpenClaw gateway preset with its mark, the `openclaw/default` pin and the endpoint notice; the docs page "Use Nekko with OpenClaw".
- Unverified (journeys 1 and 2): a real OpenClaw reading the file Nekko wrote and answering with a Nekko model, and a real gateway answering the preset. OpenClaw 2026.11.12 is installed on the development machine, but its launcher ignored `OPENCLAW_CONFIG_PATH` there and read the real config, so it was not run against a written file. The written keys follow OpenClaw's documented custom-provider schema. The exact HTTP status of a disabled gateway endpoint (404 assumed) is from its docs, not observed.
- Implemented, journey 3 (#3775): detection (`nekko-harness` `apps.rs`, tested with a fake PATH and home), the Agent apps section with install, open in terminal and env terminals, and the docs page "Agent apps". Not run against real installs of the apps.
- Implemented, journey 3's writers (#3775): the seven adapters above with their tests (fresh file, the person's own settings and comments, update, Undo, a file that does not parse, a key never shown in the diff), the TOML and YAML editors, and a daemon test that sets up Codex and Hermes in their own formats in a scratch home. Not run against real installs of the apps.
- Implemented, desktop (#3776, stacked PRs #3780, #3786 and #3791): journey 4. The ACP client (`crates/nekko-acp`), the `acp-agent` provider and turn in nekkod, approvals, `fs/*` and `terminal/*`, resume, the per-app unattended policy, and the docs page. The **Agent apps** group in the model picker shipped in #3791 and was taken out again on 2026-12-03 (see journey 4), so starting an app chat has no entry point now. Verified against a fake ACP agent and a real OpenCode only; see journey 4 for the rest. The phones are not done: [#3789](https://github.com/nekko-labs/nekko-agent/issues/3789), [#3790](https://github.com/nekko-labs/nekko-agent/issues/3790).
- Implemented, journey 5: the Responses and Messages routes (#3777): translation unit tests and a router itest per route against the fake model server; Claude Code (`claude -p`) was run against the Messages route over a fake model server and answered. Codex and a real local model were not run.
