---
title: "System permission card: Nekko asks before macOS does"
area: desktop
---

# System permission card: Nekko asks before macOS does

Tracked by [#6201](https://github.com/nekko-labs/nekko-agent/issues/6201). Design: `system-permission-card-design.html` in nekko-brain's `nekko-designs/`.

**User intent (Philip, 2026-12-31):** macOS must not ask for a permission before Nekko has. Some of these come from an agent trying to use something, so an agent needs a way to ask for a permission first.

## How it works

`[implemented 2026-12-31; daemon-tested with a stand-in for macOS, unit-tested; the real macOS window not yet answered end to end]`

- **A command that controls another Mac app is held.** Before a shell command runs, the engine reads the apps it names out of `osascript` (`tell application "Pages"`, `application id "..."`, `of application "Pages"`, JavaScript's `Application('Pages')`) and asks macOS whether Nekko Agent may control each. That question shows nothing. When the answer is not yes, the command waits and the chat shows the card.
- **In every mode**, No restrictions included, because macOS would ask in every mode. It comes on top of the mode's own approval.
- **Every agent**: Nekko's own (`bash`, `start_process`), Claude Agent chats and agent apps.
- **The card** says which app, that the command is on hold (**Show command** opens it) or the agent's own reason, that macOS may ask next, and that the answer covers every chat: macOS keeps one answer per app for all of Nekko Agent. **Allow** lets macOS ask, and the card then reads "Answer the macOS window" until it is answered. **Not now** tells the agent, which is told not to ask again.
- **Turned off earlier.** macOS never asks twice, so the card offers **Open System Settings** and carries on by itself once the app is on.
- **A closed app.** macOS only answers for a running app. Nekko opens it, hidden, only after Allow, and remembers which apps were allowed (`system-permissions.json`, bundle ids only, machine level) so it does not ask again.
- **Allowed meanwhile** from another chat or System Settings: the card goes and the command runs.
- **Asking ahead.** `request_system_permission` takes `app` and `reason` and shows the same card. It is offered on a Mac where a person reads the chat, and to Claude Agent chats where the Claude policy allows Nekko tools. It answers at once for an app already allowed, and gives up after 4.5 minutes.
- **Unattended runs** never wait: the command is refused with the reason.
- **Phones** show the ordinary approval, whose sentence says macOS asks on the Mac.

## Limits

- A script in a file, an app named by a shell variable, or a program that sends Apple events itself is not seen: macOS still asks unannounced. `[planned]` say in the chat which command probably caused it.
- A Claude Agent chat whose own Claude Code settings always allow `osascript` runs it without asking Nekko, so it is not held.
- System Events also needs Accessibility to press keys, which this does not ask about.
- `[planned]` Screen Recording (its own card today), Accessibility and protected folders on this card.

## Acceptance

- `a_command_that_controls_an_app_asks_in_the_chat_first`: in No restrictions, a no keeps the command from running, the tool's yes lets macOS ask, and the next command asks nothing.
- `a_claude_code_command_that_controls_an_app_asks_in_the_chat_first`: the same for Claude Code, and a no in macOS reaches it as the reason.
- `system_permission.rs`: macOS is asked only after a yes, a closed app is opened only after a yes, an app turned off goes through System Settings, a card goes when the app is allowed elsewhere.
- `app_control.rs`: the ways agents write `osascript`, and commands that only mention it.
