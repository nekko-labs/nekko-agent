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

## With: a device of the chat's own

The `simulator` tool reserves one device for the chat ([Reserving one](../desktop/simulators-in-use.md#reserving-one)). The rule and `/test-app` tell the agent to use it when it has it.

## Checked by the app: "not tested on a device"

Issue #6018. `[implemented 2026-12-29; unit tests]`

**User intent (Philip, 2026-12-28).** A model that does not check its work well should not be the one to say whether it did.

- When a turn changed a phone screen and nothing acted on a simulator or emulator after the last such change, the reply ends with **Screen changed, not tested on a device**. **Test it**, on the chat's last reply only, asks the agent to test it.
- The daemon decides (`simulators/untested.rs`, saved as `turnStats.untested`), so it holds for every chat type and prompt profile. A chat and its sub-agents count as one; the line goes on the parent's reply.
- A phone screen is a file edited with the agent's edit tools that draws one: SwiftUI or UIKit in a project that builds for iOS, a storyboard or xib, an Android layout, Compose, Activity, Fragment or View code, a Flutter widget, a React Native component. Tests do not count, nor does a Mac app's SwiftUI.
- Tested means a command that opened the app on a device, drove it or took a picture of it, and did not fail; or a device MCP server (XcodeBuildMCP, mobile-mcp, Maestro, Appium). Building, booting and installing do not count. Edits and commands inside a `run_code` script count like any other (found in a live chat: a medium model does all its work that way). It does not judge whether the test was any good.
- Shown only where this computer can run a device of that kind, and asked once per change.
- **Not covered:** files changed by a shell command, and the phones, which do not draw the line.

## Tried in live chats

2026-12-29, on an M1 Max, with a small SwiftUI bill splitter with planted faults: black text in dark mode, a total cut off at the largest text size, a crash on an empty bill.

| | Medium: Qwen 3.6 35B-A3B in LM Studio | Large: Claude Sonnet through Claude Code |
|---|---|---|
| A small screen change, testing not mentioned | Did not test and did not say so. **Not tested on a device** showed. | Went for a before picture first. Said what it had not run when a command was refused; the line showed then too. |
| `/test-app`, first try | Passed dark mode and large text it had not seen: it saved pictures it cannot open, and in one run dark mode was never on. | Not tried before the changes. |
| `/test-app`, after the changes below | Failed dark mode and the largest text, correctly. Missed the invisible title. Listed what it could not tap. | Found every planted fault and two more crashes with a throwaway UI test, opened all its pictures, cleaned up. |

What that changed: the `screenshot` action, the note on a picture that was only saved, commands in the answer to `reserve`, the Android tools on `PATH`, waiting until the screen stops changing, and the line counting work done inside `run_code`. The rule alone does not make a medium model test; the line is what catches it.

**Not tried:** a small model, the tool in a Claude Code chat (its sign-in here has no approval for Nekko's tools), ACP apps, Android with `/test-app`.

## Planned, not built

Tools that tap and type, and that hand the steps above to any agent that asks.
