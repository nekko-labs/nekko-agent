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

## Default request cost (#5436)

Shorten built-in guidance for default native Optimized turns (including agent-v1 options), not user input or tool evidence. Preserve explicit profiles and earlier controls; deterministic diagnostic filtering remains experimental. See [model-sized prompts](../context/model-sized-system-prompts.md).

## Desktop settings (#5376)

Settings → Agents → How agents work → Workflow replaces the per-chat control. Raw Engine pins baseline-v1. Nekko Optimized uses existing defaults, optional no-retry and no-fit flags and an experimental history cap of four turns. Prompt caching is always on, except under Raw Engine. Legacy explicit commands remain supported. The two built-ins link to [the workflow guide](../../docs/agent-workflows.md); installed recipes are separate. No RAG toggle until the independent data lookup study. No old chat-local value overrides the global choice. Native text only; phone UI and packaged plugin behavior unverified.
