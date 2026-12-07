---
status: accepted
date: 2026-12-07
---

# 0156. Claude Code's permission prompts come on its own stream, not through an MCP bridge

## Context

A Claude Agent chat runs the user's own `claude -p` child over stream-json (`crates/nekko-harness`). Since H3 (October 2026) every permission prompt went through an MCP server Nekko started for each chat: Claude Code was launched with `--permission-prompt-tool mcp__nekko_bridge__approve`, the server (`nekko-agent mcp --bridge`) forwarded each prompt to nekkod over loopback HTTP (`POST /harness/approve`), and a chat whose bridge failed to connect was stopped before it could act.

That cost a second process per chat (an Electron-as-Node CLI), a loopback round trip per prompt, a failure mode of its own ("the approval bridge did not connect"), and an HTTP client that had to be kept from timing out while a person thought (undici's 300 s headers timeout).

Claude Code has a host-side answer to this. With `--permission-prompt-tool stdio` it sends each prompt on its own stdout as a `can_use_tool` control request and waits for a `control_response` on stdin. This is what the Agent SDK passes when a host gives it a permission callback (`canUseTool`), and what T3 Code and Orca, which drive Claude Code through the SDK, rely on. Checked in the Claude Code 2.1.333 binary on 2026-12-07: the SDK pushes `--permission-prompt-tool=stdio`, and the request carries `tool_name`, `input`, `tool_use_id`, `permission_suggestions`, `blocked_path` and `decision_reason`, with the same `{ behavior, updatedInput | message }` answer the MCP tool returned.

## Options considered

1. **Keep the MCP bridge for prompts.** Nothing changes, and the costs above stay.
2. **Prompts on the stream, the bridge only for Nekko's tools.** The turn that reads the child's stream answers each prompt from a task of its own, so a person can take minutes without holding up the stream. The bridge runs only when the chat is offered Nekko's tools (the watch, naming, pictures).
3. **Prompts on the stream and Nekko's tools as SDK MCP servers** (served in-process over the same control channel). This removes the bridge entirely, but it needs the `initialize` handshake and SDK-only MCP plumbing in Rust, for tools that are offered only where the Claude policy allows them.

## Decision

Option 2.

- The child is launched with `--permission-prompt-tool stdio`. A `can_use_tool` request goes to the same decision as before (`claude_code_ask`: the chat's mode, its rules and folders, and the person in Nekko's approvals, including `AskUserQuestion`), and its answer is written back on the child's stdin by a task of its own. A `control_cancel_request` from Claude Code drops the answer.
- With no host to decide (a turn without one), a prompt is answered with a deny, never left waiting. Permissions still fail closed.
- `POST /harness/approve` and the bridge's `approve` tool are gone. A chat offered none of Nekko's tools starts no bridge; with no CLI to run the bridge, a chat runs without Nekko's tools instead of not starting.
- Writes to the child's stdin go through one writer task, so a late answer, a message and an interrupt never interleave.

## Consequences

- One process fewer per Claude Agent chat that is offered no Nekko tools, and no "bridge did not connect" failure.
- Decision 0062 (the watch on the bridge) still holds for Nekko's tools; only the prompts moved.
- Not yet seen against a real signed-in Claude Code: the scripted transport, the fake `claude` in the daemon tests and the binary's own code are the evidence so far. A live run with a test API key comes before release.
