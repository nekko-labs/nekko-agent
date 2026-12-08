---
title: "A Google AI plan through Antigravity CLI"
area: models
---

# A Google AI plan through Antigravity CLI

`[implemented 2026-12-08: catalog row, daemon launch row, picker group, Agent apps entry point; unit-tested; not yet run against a real `agy acp` session or a signed-in Google account]` Decision: [0161](../../docs/decisions/0161-google-ai-plan-runs-through-the-official-antigravity-cli.md). User docs: [Subscription sign-in](../../docs/SUBSCRIPTIONS.md#google-ai-plan-gemini).

## User intent

People keep asking to use the Gemini that comes with their Google subscription (Philip has a 5 TB Google plan). Philip asked for it "similar to Claude Code instead of API": Nekko runs the vendor's own app with the person's own sign-in, and the chats look like any other chat.

## Why Antigravity CLI, not Gemini CLI or a token

- Gemini CLI stopped serving Google AI Pro and Ultra on 2026-06-18. Those plans moved to **Antigravity CLI** (`agy`). Gemini CLI now serves Code Assist Standard/Enterprise and API keys only.
- Google's terms for both CLIs forbid using their OAuth login from third-party software, and name that as grounds for suspending the account. Nekko never reads, copies or reuses the login.
- Antigravity's terms (clause 6) allow running the unmodified CLI behind a third-party interface "via agent client protocol". That is exactly the ACP path every other agent app already uses ([Agent apps](../agents/agent-apps.md), journey 4).

## Journey

1. **Models › Agent apps** lists **Antigravity CLI** (Google mark, *Preview*). Not installed: **Install** shows Google's own command (`curl -fsSL https://antigravity.google/cli/install.sh | bash`, or the PowerShell one) and runs it in a visible Nekko terminal on a click.
2. **Open in terminal** starts `agy`, which signs in with Google in the browser the first time. Nekko is not part of the sign-in.
3. **Add to model picker** saves the app's chat provider (`acp-antigravity`, kind `acp-agent`). The row then reads *Google AI plan in the model picker*.
4. The model picker shows a **Google AI plan** group with the Google mark. Picking it runs the chat in `agy acp`, with Nekko's transcript, approvals and plan sheet.

## How it behaves

- **The picker exception.** Agent apps stay out of the model picker (2026-12-03). An app whose catalog row carries `plan` (only Antigravity CLI) is the way a subscription runs, as Claude Code is for a Claude plan, so it is listed under that name. It has no account tabs and is never a fallback for another provider's failed turn.
- **Unattended turns are refused** (scheduled tasks, watches, continue at a limit), as for Codex and Copilot CLI: the plan is a consumer plan whose terms are written for a person at the keyboard. A provider's `acpAgent.allowUnattended` opts in, for an `agy` signed in with an API key.
- **One Google account.** Antigravity keeps one sign-in in the OS keyring and documents no config-folder variable, so Nekko cannot run a second Google account side by side the way it does for Claude. Signing in as someone else happens in `agy` (`/logout`).
- **No local-model switch.** Gemini runs in Google's cloud, so the row has no Local model switch.
- **Nekko's models.** Not offered: `agy` can only be pointed at a Gemini-API endpoint (`GOOGLE_GEMINI_BASE_URL`), which the Model Server does not serve.

## Privacy and machine access

What Google's documents say (read 2026-12-08, not tested against the binary):

- **Your prompts and code.** For personal accounts, the Antigravity terms (§5) say Google uses "Interactions" to improve its products and models, and that Google employees and contractors may review them. They draw no line between Free, Pro and Ultra. The opt-out is the **Enable Telemetry** toggle in `agy`'s `/config`, saved with the Google account. Google says it still uses data to provide the service and keep it safe with telemetry off. Workspace and business accounts have telemetry off.
- **What `agy` can do by itself.** Its default mode is `auto`: reading and writing in the workspace and running commands in its own sandbox (Seatbelt on macOS, namespaces on Linux, AppContainer on Windows; no network, `~/.ssh`, `.env` and credential files blocked) happen without asking. In `auto` it may also read outside the workspace. Writes outside the workspace still ask.
- **Where it keeps things.** Settings in `~/.gemini/antigravity-cli/`, the sign-in in the OS keyring, conversations in local databases, ACP logs in `~/.gemini/antigravity-cli/log/`. It updates itself in the background.

What Nekko does to protect the person:

- **Starts only the official binary**, by catalog id from the daemon's own table (`agy acp`), never a command from settings. It never passes `--dangerously-skip-permissions`.
- **Never touches the login.** Nekko does not read the keyring, Antigravity's settings or its conversation files.
- **Answers `agy`'s permission requests with the chat's mode** (Ask, Guardrails, YOLO, Plan), one decision at a time, never "always".
- **Keeps the client side inside the chat's folders.** File reads and writes `agy` sends through ACP (`fs/*`) and terminals it opens through Nekko (`terminal/*`) are confined to the chat's folders and approved as any agent app's are.
- **Says the limit.** Work `agy` does with its own tools inside its sandbox does not pass through Nekko, so Nekko cannot gate it. The Agent apps docs tell the person to keep `agy`'s mode on `default` (asks first) and turn telemetry off in `/config` if they do not want their chats used.

Planned, once a real `agy acp` run confirms the flags:

- Start it with `--disable-telemetry` (listed on Google's ACP page, not in the CLI reference) so Nekko chats are not shared for training even when the account's toggle is on.
- Switch the app's session to its `default` mode (asks first) when the chat is in Ask or Guardrails, so `agy`'s own `auto` mode cannot skip Nekko's approvals.
- Whether `agy` reads files through ACP's `fs/*` or straight from disk is undocumented. Check it in the real run.

## Acceptance criteria

- The catalog and the daemon's table list `antigravity` with `agy acp`, preview, and unattended refused (`agent-apps-daemon.golden.test.ts`, `catalog.rs` tests).
- The model picker lists an `acp-antigravity` provider under **Google AI plan** and still hides every other agent app.
- The Agent apps row offers **Add to model picker** only when `agy` is installed and the provider does not exist yet.
- The onboarding's Gemini row (AI Studio key) does not count the plan as a key.

## Phones

The phones run chats the computer owns. A chat on the Google AI plan shows on the phone like any agent-app chat. There is no setup to mirror, so no parity row.
