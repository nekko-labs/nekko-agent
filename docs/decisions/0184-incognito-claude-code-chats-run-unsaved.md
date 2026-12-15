---
status: accepted
date: 2026-12-15
---

# 0184. An incognito Claude Code chat runs unsaved, in one process kept for the chat

## Context

Incognito kept a chat out of Nekko's own storage, but Claude Code still wrote the whole conversation to its projects folder (`~/.claude/projects`) and read and wrote its auto-memory.

Claude Code has `--no-session-persistence` (every version Nekko accepts) and `CLAUDE_CODE_DISABLE_AUTO_MEMORY`. A session run that way cannot be resumed once its process ends. Nekko can hand a new session the chat's latest turns only where `context_note` is enabled, which a Claude plan is not ([0143](0143-a-new-claude-code-session-gets-the-chats-history-behind-context-note.md)).

Anthropic offers no per-request "temporary chat" through Claude Code. What the provider keeps follows the account's own settings.

## Options considered

1. **Run unsaved and keep the process for the life of the chat.** Nothing on disk; costs the memory of one idle Claude Code per incognito chat.
2. **Run unsaved and end it after 5 idle minutes, like any chat.** On a Claude plan the chat would forget everything after a short break.
3. **Let Claude Code save, and delete its file afterwards.** A crash leaves the transcript behind, and Nekko would open account folders, which it never does ([0014](0014-claude-agent-accounts-through-claude-config-dir.md)).

## Decision

Option 1 (Philip, 2026-12-15). The process ends when the chat is deleted or archived, or the engine stops. Model, permission mode and effort change live. Turning Incognito off keeps the process, since it holds the conversation; Claude Code starts saving only with the next process. The UI says the provider still keeps what it receives and recommends a local model.

## Consequences

- An idle incognito Claude Code chat holds its process, and the user's MCP servers, in memory until the chat goes away. [#4752](https://github.com/nekko-labs/nekko-agent/issues/4752) (the chat ends with its last window) bounds that.
- A change only a launch can make (folders, worktree, Claude account), a crash or a new sign-in still ends the conversation Claude Code holds. The handoff note covers it where `context_note` allows; on a Claude plan the next message starts without it.
- The sub-agent model stays what it was when the process started.
