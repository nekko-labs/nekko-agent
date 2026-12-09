---
status: accepted
date: 2026-12-08
---

# 0161. A Google AI plan runs through the official Antigravity CLI over ACP

## Context

People asked to use the Gemini that comes with a Google AI Pro or Ultra plan (Google One, including the 5 TB tier) the way Nekko runs a Claude plan. Philip asked for it "similar to Claude Code instead of API".

On 2026-06-18 Google stopped serving these plans in Gemini CLI and moved them to Antigravity CLI (`agy`). Both CLIs' terms forbid third-party software from using their OAuth login, and name it as grounds for suspending the account. Antigravity's terms (clause 6) allow wrapping the unmodified CLI in a third-party interface over the Agent Client Protocol, or running it headless.

## Options considered

1. **Reuse the CLI's Google login** and call Google's backend directly from Nekko's engine. This gives the richest model picker, but Google's terms forbid it and an account can be suspended for it.
2. **Gemini CLI with "Sign in with Google".** It no longer serves consumer plans.
3. **Run `agy acp` as an agent app** (decision 0132), and list it in the model picker as the plan's entry.

## Decision

Option 3.

- Antigravity CLI joins the agent-app catalog and the daemon's launch table as `agy acp`. It is marked preview, and its unattended turns are refused, as for Codex and Copilot CLI.
- The model picker still hides agent apps (2026-12-03), except an app whose catalog row names a `plan`. Antigravity's is **Google AI plan**. Such an app is how a subscription runs, as Claude Code is for a Claude plan.
- Nekko never reads the keyring, Antigravity's settings or its conversations.
- The plan is set up, not the app: **Add provider › Google Gemini › Google AI plan** installs `agy` with Google's installer, opens its sign-in and connects, in one press. Signed in is read from the app's own `session/new` answer (`auth_required`), the one way that keeps to Google's terms, since `agy` has no status command.
- `agy acp` starts with `--disable-telemetry`.

## Consequences

- One Google account only: `agy` documents no config-folder variable, so there are no account tabs.
- Antigravity's own `auto` mode can read, write and run commands in its sandbox without an ACP permission request, so Nekko's approvals cover only what `agy` asks about or sends through `fs/*` and `terminal/*`. Forcing `default` mode waits for a real `agy acp` run. If `agy acp` turns out to refuse `--disable-telemetry`, chats fail to start with its message until the flag comes out.
- Each sign-in check starts `agy` briefly and leaves an empty session in a Nekko-owned folder's history.
- A real model list (Gemini 3 Pro, Flash, ...) is whatever `agy` offers in `session/new`. The picker shows the plan as one entry until then.
