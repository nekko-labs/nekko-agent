---
title: "Switch native turns between recommended, baseline and plugin workflows"
area: agents
---

## Intent and acceptance (#5337)

Compare a stable model-only request against the evolving native agent. This is a per-turn text selector, not a saved automation or persistent preference. A plain send uses **recommended**, the current native context, tools and recovery policies. Pin the commit to compare releases. No new optimization is automatically enabled.

Put a selector on the first line, and the prompt on the following lines:

- @workflow baseline-v1: one user message without agent instructions, history, tools, loop retry, prompt cache request or title generation. Keep v1 stable. Use a fresh chat, fixed model and sampling. Provider templates, privacy, storage, transport and output limits still apply.
- @workflow recommended: normal native request. Explicit workflows suppress sideband titles.
- @workflow compact-v1: limit history to four turns, respecting tighter limits.
- @workflow failures-v1: like baseline but drop test_NAME: ok lines after the first line. For failure triage only, never counting tests.
- @workflow agent-v1 history=3 no-cache: combine a history cap (1 to 100) with cache opt-out. Both are individually optional.

## Authoring

Add this contribution to a format 2 plugin:

~~~json
{"contributes":{"savedPrompts":[{"id":"short","label":"Short uncached","text":"@workflow agent-v1 history=2 no-cache"}]}}
~~~

Install and enable it. Substitute its id:

~~~text
@workflow plugin example.tools:short
Summarize the last decision.
~~~

Only an enabled contribution from the current profile can supply one selector line. Respect safe mode. Reject missing, nested or invalid recipes. No executable plugin code, extra permissions or provider changes. Direct is text only. Prior messages remain stored and ordinary follow-ups can see this turn. External harnesses, workers, regeneration and resume are not supported selection surfaces.

Implemented in daemon and loop. Exercise with the workflow_request example. Desktop plugin UX and third-party providers remain unverified. See desktop selection below.

## Desktop selection (#5343)

Chat configuration → Approach → Workflow (#5356) is the only desktop picker, not a composer control. Closing the panel keeps the choice for the next send. Workflow sits below Code mode and uses the shared quiet field (#5363). The setting offers Nekko Optimized (the existing recommended policy) by default, Baseline, Compact, Failed tests and enabled recipe contributions. Remember the workflow identifier only, by chat in local renderer storage. Returning to Nekko Optimized removes it. Incognito selections remain in memory. This preference does not sync across devices. It applies to new sends and drafted queue entries; an explicit first line takes precedence. Image, video, voice, remote computer, Fleet, Claude Code and ACP modes do not use the picker. Stored choices never grant permissions. The daemon validates plugin availability again at send time. Packaged third-party plugin operation remains unverified.
