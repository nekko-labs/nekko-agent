---
title: "Questions from chats another program started"
area: automation
---

# Questions from chats another program started

**User intent (Philip, 2027-01-01).** "those questions should show under the automations page and eventually be surfaced to kitt to ask the user when kitt is launched."

A chat made through the API server (`apiCreated`, such as a pull request review bot's) stays out of Agents ([API runs](../agents/agents-panel-window-switcher.md)). One asked a question and waited 44 minutes with nothing on screen to say so.

## On the Automations page `[implemented 2027-01-01, #6333; unit tests, a daemon test and a hidden renderer capture with synthetic data; packaged app not checked]`

- **Waiting for your answer** is at the top of Automations, in Map and on List's Scheduled tasks. With nothing waiting it draws nothing.
- One entry per chat, the longest wait first: the chat's name, then the same question, approval or secret box a chat shows. Above the map the entries scroll by themselves and take at most half the height.
- An answer goes to the chat as it would from its own pane, and the entry leaves. An answer from the program that started the chat removes it too.
- `chat:pending` marks these entries `apiCreated`. For the app's window and the Local Web UI it adds the chat's `title`, which their chat lists lack.
- A desktop notification for one opens Automations → List → Scheduled tasks (`nekko-agent://automations`), even from another Automations section, not a chat the window cannot list.
- Folder and repository choices use the normal chat controls: only after the person confirms the action does the app add it to the waiting chat and send the answer. Cancelling a folder picker leaves the question open.

## Later

- **Phones** are still sent nothing about these chats ([#6334](https://github.com/nekko-labs/nekko-agent/issues/6334)).
- **Kitt** asks the user these once it is launched, in To do's Needs you ([Kitt](../agents/kitt.md), [#4838](https://github.com/nekko-labs/nekko-agent/issues/4838)).
