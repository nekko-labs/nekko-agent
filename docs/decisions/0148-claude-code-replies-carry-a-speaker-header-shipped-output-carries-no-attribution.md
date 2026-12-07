---
status: accepted
date: 2026-12-06
---

# 0148. Claude Code's replies carry a speaker header; shipped output carries no attribution

## Context

From 2026-11-05 ([#1691](https://github.com/nekko-labs/nekko-agent/issues/1691)) each reply a `claude-code` provider wrote started with a **Claude Code** header and a circular **CC** avatar. On 2026-11-28 [#3638](https://github.com/nekko-labs/nekko-agent/issues/3638) (PR #3640) removed two things together: that header, and the default `Co-Authored-By` and "Generated with" lines on commits and PRs. Both were treated as promotional attribution.

They are not the same kind of thing. A commit or PR leaves the machine and is the author's work, so it should say nothing about the tool that typed it. The transcript is Nekko Agent's own window, and it shows text that the user's own Claude Code wrote. Without the header, a Claude Code reply looks like Nekko wrote it.

## Options considered

1. **Keep replies neutral (the 2026-11-28 state).** Model and provider stay in the turn statistics, which can be hidden. Who wrote the reply is not clear at a glance.
2. **A provider badge in the stats footer.** It is hidden whenever the statistics are, and it is a measurement row, not a speaker.
3. **Bring back the speaker header above Claude Code's replies, and keep the attribution guard for everything that ships.**

## Decision

Option 3. A settled reply from a `claude-code` provider starts with the **Claude Code** header and **CC** initials avatar again. The rules are the same as in #1691: decided per message from the turn's provider, never on live text, tool rows, user rows or rows Nekko writes, and no Claude or Anthropic logo. Commits, PR and issue text, release notes, code comments and docs still carry no AI attribution: the AGENTS.md rule, `scripts/check-git-attribution.mjs` and the `commit-msg` hook are unchanged.

## Consequences

- Supersedes the reply half of #3638. Its attribution half stands.
- [spec/product/claude-policy.md](../../spec/product/claude-policy.md) and [docs/SUBSCRIPTIONS.md](../SUBSCRIPTIONS.md) describe the header again.
- The iPhone and Android apps still don't show it: their message models don't decode `turnStats`.
