---
title: "A Google AI plan through Antigravity CLI"
area: models
---

# A Google AI plan through Antigravity CLI

`[implemented 2026-12-08: catalog row, daemon launch row with telemetry off, one-press setup under Add provider, picker group, subscription app notice; unit-tested and checked in hidden fixtures; not yet run against a real `agy acp` session or a signed-in Google account]` Decision: [0161](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0161-google-ai-plan-runs-through-the-official-antigravity-cli.md). User docs: [Subscription sign-in](../../docs/SUBSCRIPTIONS.md#google-ai-plan-gemini).

## User intent

People keep asking to use the Gemini that comes with their Google subscription (Philip has a 5 TB Google plan). Philip asked for it "similar to Claude Code instead of API": Nekko runs the vendor's own app with the person's own sign-in, and the chats look like any other chat.

## Why Antigravity CLI, not Gemini CLI or a token

- Gemini CLI stopped serving Google AI Pro and Ultra on 2026-06-18. Those plans moved to **Antigravity CLI** (`agy`). Gemini CLI now serves Code Assist Standard/Enterprise and API keys only.
- Google's terms for both CLIs forbid using their OAuth login from third-party software, and name that as grounds for suspending the account. Nekko never reads, copies or reuses the login.
- Antigravity's terms (clause 6) allow running the unmodified CLI behind a third-party interface "via agent client protocol". That is exactly the ACP path every other agent app already uses ([Agent apps](../agents/agent-apps.md), journey 4).

## Journey

`[changed 2026-12-08]` Philip: "from the user's perspective, antigravity isn't really an app to install". The person connects a plan; installing and signing in to Google's app happen inside that, the way the Claude subscription setup installs Claude Code.

1. **Models › Add provider › Google Gemini** offers two ways: **Google AI plan** (Pro or Ultra) and **AI Studio API key**. Opened from the Agent apps row (**Set up Google AI plan**) it starts on the plan. As the cloud form's default card, and in onboarding's AI Studio row, it stays on the key: the plan's check starts Google's app, which only a person's choice should do.
2. The plan screen says what the plan is, shows the [subscription app notice](#the-subscription-app-notice) and one button for what is left: **Install and sign in**, **Sign in with Google**, or **Connect**.
3. One press runs the rest: Google's installer, then `agy`, whose first run opens Google's sign-in in the browser, then the connection. Each runs in a terminal kept out of sight behind **Show details** / **No page opened?** (opened by itself after 2 or 3 minutes, so an error is in view). The setup asks the app every 5 seconds whether it is signed in and moves on by itself.
4. **Google AI plan is connected**: the provider (`acp-antigravity`, label *Gemini*) is saved, and **Start a chat** opens one. The model picker shows **Google AI plan › Gemini**.

**Signed in, by the app's own answer** (`acp:signIn`): the daemon starts `agy acp` in a folder of its own (`<temp>/nekko-sign-in-check`, so the empty session never lands in a project's history), sends `initialize` and `session/new`, and ends it. `auth_required` means signed out. Nekko never reads the keyring or Antigravity's files. `agy` has no status command, so this is the only way that keeps to Google's terms.

## How it behaves

- **The picker exception.** Agent apps stay out of the model picker (2026-12-03). An app whose catalog row carries `plan` (only Antigravity CLI) is the way a subscription runs, as Claude Code is for a Claude plan, so it is listed under that name. It has no account tabs and is never a fallback for another provider's failed turn.
- **Unattended turns are refused** (scheduled tasks, watches, continue at a limit), as for Codex and Copilot CLI: the plan is a consumer plan whose terms are written for a person at the keyboard. A provider's `acpAgent.allowUnattended` opts in, for an `agy` signed in with an API key.
- **One Google account.** Antigravity keeps one sign-in in the OS keyring and documents no config-folder variable, so Nekko cannot run a second Google account side by side the way it does for Claude. Signing in as someone else happens in `agy` (`/logout`).
- **No local-model switch, no separate Install.** Gemini runs in Google's cloud, so the Agent apps row has no Local model switch, and the plan's setup installs the app, so the row offers **Set up Google AI plan** instead of Install. Once connected it reads *Google AI plan connected*.
- **Nekko's models.** Not offered: `agy` can only be pointed at a Gemini-API endpoint (`GOOGLE_GEMINI_BASE_URL`), which the Model Server does not serve.

## Privacy and machine access

What Google's documents say (read 2026-12-08, not tested against the binary):

- **Your prompts and code.** For personal accounts, the Antigravity terms (§5) say Google uses "Interactions" to improve its products and models, and that Google employees and contractors may review them. They draw no line between Free, Pro and Ultra. The opt-out is the **Enable Telemetry** toggle in `agy`'s `/config`, saved with the Google account. Google says it still uses data to provide the service and keep it safe with telemetry off. Workspace and business accounts have telemetry off.
- **What `agy` can do by itself.** Its default mode is `auto`: reading and writing in the workspace and running commands in its own sandbox (Seatbelt on macOS, namespaces on Linux, AppContainer on Windows; no network, `~/.ssh`, `.env` and credential files blocked) happen without asking. In `auto` it may also read outside the workspace. Writes outside the workspace still ask.
- **Where it keeps things.** Settings in `~/.gemini/antigravity-cli/`, the sign-in in the OS keyring, conversations in local databases, ACP logs in `~/.gemini/antigravity-cli/log/`. It updates itself in the background.

What Nekko does to protect the person:

- **Starts only the official binary**, by catalog id from the daemon's own table (`agy acp --disable-telemetry`), never a command from settings. It never passes `--dangerously-skip-permissions`.
- **Turns Google's usage sharing off for Nekko chats** with `--disable-telemetry` (Philip, 2026-12-08), whatever the account's own toggle says. The flag is on Google's ACP page but not in the CLI reference; if a real run shows `agy acp` refusing it, chats will fail to start with Antigravity's own message, and the flag comes out.
- **Never touches the login.** Nekko does not read the keyring, Antigravity's settings or its conversation files.
- **Answers `agy`'s permission requests with the chat's mode** (Ask, Guardrails, YOLO, Plan), one decision at a time, never "always".
- **Keeps the client side inside the chat's folders.** File reads and writes `agy` sends through ACP (`fs/*`) and terminals it opens through Nekko (`terminal/*`) are confined to the chat's folders and approved as any agent app's are.
- **Says the limit.** Work `agy` does with its own tools inside its sandbox does not pass through Nekko, so Nekko cannot gate it. The Agent apps docs tell the person to keep `agy`'s mode on `default` (asks first) and turn telemetry off in `/config` if they do not want their chats used.

Planned, once a real `agy acp` run confirms it:

- Switch the app's session to its `default` mode (asks first) when the chat is in Ask or Guardrails, so `agy`'s own `auto` mode cannot skip Nekko's approvals.
- Whether `agy` reads files through ACP's `fs/*` or straight from disk is undocumented. Check it in the real run.

## The subscription app notice

`[implemented 2026-12-08]` Philip: warn anyone setting up an app-based provider (Claude Code, Antigravity) that it can reach the machine's data and that their prompts are visible to the vendor, say this comes with the subscription and not with Nekko, and say what Nekko does to protect them.

- Shown on the Google AI plan screen before the first press, and on the Claude subscription's **Use this account?** step (every Claude subscription passes it before connecting, even when install and sign-in were already done). Not shown for API keys: Nekko's own engine runs those.
- It says: the app runs on this computer, can read and change files in the chat's folders and run commands there under its own settings; what is sent, code included, goes to the vendor, whose terms decide how it is used (on a personal plan that can include training and human review); this comes with the subscription, not with Nekko.
- **What Nekko does to protect you** (open, foldable `[updated 2026-12-31]`: Philip asked for it to be expanded by default): never reads the vendor sign-in or the app's saved chats; starts only the app as the vendor ships it, never with its skip-approvals option; asks before changes and commands the app asks about, following the chat's mode; runs it only when a person sends a message (scheduled tasks stay off the plan unless turned on). Google adds: usage sharing off at launch, and files and terminals opened through Nekko stay in the chat's folders. Each line is backed by the launch code (`crates/nekko-harness` refuses skip-permissions for Claude Code; the ACP table holds Antigravity's argv).
- **What Nekko can't do for you** `[implemented 2026-12-31]` (open, foldable, under it): can't control what the vendor keeps or trains on, first and in bold as a risk of using this provider (Philip); can't ask about what the app's own settings already allow; can't undo a command once it has run. Claude adds: no scheduled tasks or Nekko tools on a plan without Anthropic's approval, with **Details** opening what works with a plan.

## Acceptance criteria

- The catalog and the daemon's table list `antigravity` with `agy acp`, preview, and unattended refused (`agent-apps-daemon.golden.test.ts`, `catalog.rs` tests).
- The model picker lists an `acp-antigravity` provider under **Google AI plan** and still hides every other agent app.
- The Agent apps row offers **Set up Google AI plan** (installed or not, no Install) until the plan is connected.
- The Gemini card opens on the plan only when asked for; the cloud form's default and onboarding's AI Studio row stay on the key.
- `acp:signIn` answers signed in or out from the app's own `session/new` (the fake agent's `FAKE_ACP_AUTH`), and refuses an app not in the table.
- The launch carries `--disable-telemetry` in both tables.
- The onboarding's Gemini row (AI Studio key) does not count the plan as a key.

## Phones

The phones run chats the computer owns. A chat on the Google AI plan shows on the phone like any agent-app chat. There is no setup to mirror, so no parity row.
