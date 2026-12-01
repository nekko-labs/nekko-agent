---
status: accepted
date: 2026-12-01
---

# 0132. Third-party agent apps run in Nekko chats through one ACP client, not a harness per app

## Context

Philip asked for Nekko Agent to support the coding-agent apps people already use: Codex CLI, OpenClaw, OpenCode, Hermes Agent, Droid, Pi, Oh My Pi, Cline, Copilot CLI, DeepSeek Harness and Qwen Code, alongside Claude Code (#3773).

Claude Code is the only in-chat agent app today. It is driven through `claude -p` stream-json by `crates/nekko-harness`, and `nekkod` hard-codes it as `ProviderKind::ClaudeCode` with about 20 `"claude-code"` checks. A harness per app would mean that much work again, eleven times, against eleven output formats that change on the vendors' schedules.

On 2026-12-01, nine of the eleven apps spoke ACP (Agent Client Protocol: JSON-RPC 2.0 over stdio, from Zed) natively. Codex and Pi have maintained adapters (`codex-acp`, `pi-acp`). The Rust SDK, `agent-client-protocol`, is Apache-2.0.

## Options considered

1. **A harness per app**: each app's own headless mode (`codex exec --json`, `droid exec --output-format stream-json`, `pi --mode rpc`, ...). This gives the deepest fidelity per app, but costs eleven parsers to keep current.
2. **One ACP client.** One protocol carries the transcript, tool calls, plans, permission requests and cancel. ACP's fidelity is the floor: an app's extras that ACP lacks are not shown.
3. **Terminal only.** Open each app in a Nekko terminal and stop there. This is cheap, but the app gets no transcript, approvals, plan sheet or phone access.

## Decision

Option 2 runs apps inside chats. Option 3 stays as the fallback every app gets on the Agent apps page.

- Claude Code keeps its own harness. It predates this decision, carries plan-policy logic (decision 0037, the Claude policy), and ACP would only reach it through an adapter.
- A new provider kind, `acp-agent`, names its app by catalog id. The `"claude-code"` checks that really mean "an external agent runs this turn" move behind one helper, so the next app costs a catalog row, not a code sweep.
- Pointing an app at Nekko's models is per app, because each app keeps its own config file. The catalog records the file, format and key for each app, and the writers share one diff, backup and undo flow.
- The Model Server gains the OpenAI Responses and Anthropic Messages APIs (#3777), so Codex and Claude Code can use it too. Without them, the two most popular apps would be left out of "Nekko as the model server".

## Consequences

- An app whose ACP support is a preview (Droid, Copilot CLI, DeepSeek Harness) is marked preview in the UI until a real session passes our ACP itest.
- When an app changes its config schema (OpenCode V1 to V2 is the live case), only its writer and catalog row change.
- The catalog is `packages/shared/src/agent-apps.ts`. Its facts carry a read date and an `unverified` list, which each phase settles before it ships the part that depends on them.
