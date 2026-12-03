---
status: accepted
date: 2026-12-03
---

# 0143. A new Claude Code session on a chat with messages gets the chat's latest turns, behind `context_note`

## Context

A Claude Code session lives in one account's folder, so a chat that switches Claude Code account starts a new session that has seen none of the chat ([0014](0014-claude-agent-accounts-through-claude-config-dir.md)). The usual moment to switch is a usage limit mid-task, and the usual next message is "continue". On 2026-12-03 that message reached a new session with no history, and the agent picked up unrelated work from elsewhere on the machine instead. A chat moved to Claude Code from another engine, or one whose session Claude Code no longer has, has the same gap.

Any fix that gives the new session the conversation means Nekko adds text to what Claude Code receives. The [Claude policy](../../spec/product/claude-policy.md) calls that `context_note`: `enabled` on an API key or cloud account, `awaiting_approval` on a Claude plan. [0037](0037-route-each-message-once-to-a-local-model-or-claude-code.md) already allows carried context only where `context_note` is enabled.

## Options considered

1. **Hand the chat over automatically, behind `context_note`.** On the first message of a new session, nekkod puts the chat's latest turns, quoted, and the path of the saved chat before the user's words. Works now on API keys and cloud accounts; on a plan it waits for `context_note`.
2. **The user's click, everywhere or on a plan.** The composer offers "bring the conversation along", which inserts the quotes into the user's own visible message (the **Quote in message** pattern from 0037). Would work on a plan today, but needs a composer control on desktop, iPhone and Android.
3. **Copy Claude Code's own transcript into the new account's folder and `--resume` it.** Full fidelity, but Nekko would open both account folders (0014 says it never does) and depend on Claude Code's private session format.
4. **Turn `context_note` on for plans.** Changes the policy stance that plan-gated features stay off until Anthropic approves them.

## Decision

Option 1 (Philip, 2026-12-03, #4009). The note quotes only the people's and the model's own words, oldest first, from the last compaction summary on, within a size budget; tool calls are named and their output is never copied; the chat's saved file is named so the agent can read more (none for an incognito chat). It rides on the first message of a session nekkod launched new, never on a wake-up, a slash command, or a resumed or reused session. Spec: [accounts and switching](../../spec/models/accounts-and-switching.md).

## Consequences

- On a Claude plan, which is every switch between subscription logins, nothing changes until Nekko enables `context_note` for plans (a reviewed release or a signed policy); the switch still starts a session that has not seen the chat, and the docs tell the user to say what they were doing.
- Nekko still never opens an account's folder: the handoff comes from Nekko's own saved chat.
- The quoted text can repeat what an earlier turn read from untrusted content. It is no more than the chat already showed the model on the other account, and the note is marked as Nekko's.
- If option 2 is wanted later for plans, it can sit beside this one: the user's own message needs no policy row.
