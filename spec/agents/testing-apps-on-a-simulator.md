---
title: "Testing apps on a simulator: when agents do it, and how"
area: agents
---

# Testing apps on a simulator: when agents do it, and how

Issue #6004. `[implemented 2026-12-28; unit tests; not yet tried in live chats]`

**User intent (Philip, 2026-12-28).** When an agent works on how an app looks, behaves or performs, it should be able to test it on a simulator, for every Nekko Agent user and not only in our own repositories. Models without a good way of checking their work should be able to use Nekko's.

## When: a built-in rule

One rule (`SIMULATOR_RULE`, `crates/nekko-context/src/prompt.rs`) tells the agent to test a phone app change in an installed iOS simulator or Android emulator without being asked, to skip that when a unit test proves the change, to use a device no other chat is using, to shut down what it boots, and to say that simulator timings are not phone timings.

- **Who gets it:** Nekko's own agents on the Large and Medium [prompt profiles](../context/model-sized-system-prompts.md) and Nekko Optimized turns, and Claude Code chats where the [Claude policy](../product/claude-policy.md) allows Nekko's note. The Small profile leaves it out, as it does the rest of the verification process: a person can pick `/test-app` there.
- **Not covered:** other agent apps (OpenCode, Hermes, ...), which get no note from Nekko.
- The project's own instructions still apply. Nothing is installed without asking.

## How: `/test-app`

A built-in skill with the steps: read the project's own instructions, pick a device, use the app (main path, then likely breaks, dark mode, largest text), look at every screenshot, clean up, and report what passed, failed and was not tested. It has the commands for iOS, Android and the web, and how to measure speed. It tests and reports; it fixes nothing unless asked.

- It is in the `/` menu, the Skills page and workflow steps, like every built-in skill.
- An agent cannot open a built-in skill by itself: a person or a workflow picks it.

## Limits

- A simulator runs on the computer's processor. It shows freezes and whether a change helped, not how fast a phone will be, nor heat or battery.
- iOS needs a Mac with Xcode. Android needs the Android SDK.
- How many may be booted at once: [Simulators in use](../desktop/simulators-in-use.md#most-at-once).

## Planned, not built

Tools that lend one device to one chat, take screenshots and tap, and hand the steps above to any agent that asks.
