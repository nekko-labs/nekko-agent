---
title: "Smart working steps and one live status line"
area: chat
---

# Smart working steps and one live status line

**User intent:** Philip asked (2026-12-01) for three chat changes. Remove the note "Tool times measure individual calls, not the whole reply." everywhere. Stop stating the live status twice: drop the line inside the turn and let the line under the conversation carry the accurate status and the turn's elapsed time. And replace the Simple vs Detailed choice of how much working detail a chat shows with a **Smart** one, made the default: work on a detectable project (existing code, a folder with a repository, something worked on again and again) shows its tool steps, while a conversation (internet research, chatting, questions about the computer such as "how much storage am I using?") minimizes them and shows just the status line.

**Status `[implemented on the desktop and Local Web UI 2026-12-01; iPhone 2026-12-09; Android 2026-12-31]`.**

**iPhone (2026-12-09).** Philip, asked whether Expert should fold too: "Fold in both modes but I want to remove the concept of simple and expert and it should just be the options like on desktop for how much detail they want to see by default. Smart mode should be the default. We should fold if it's not related to coding. Expand if it is." Settings > Simple mode starts with **Working steps** (Smart, Always show, Always fold, the desktop's words), kept on the phone (`workingSteps`), unset meaning Smart. It now decides the fold in both Simple and Expert; the *Reasoning* piece (`thinking`, renamed from *Reasoning and tool steps*) decides only whether what the model thought shows inside opened steps, as on the desktop. The original iPhone release used Git and file-change signals; it now uses the opening request as described below. A folded turn is one status line that reads the latest progress note while it runs ([thinking and replies](thinking-and-replies.md)). Removing Simple and Expert themselves is #4092. Unit-tested (WorkingStepsTests, SimpleModeTests) and captured in the simulator; not tried on a device.

**Android (2026-12-31, #6212).** Customize > Experience ends with **Working steps** (Smart, Always show, Always fold, the desktop's words over its two sample chats), kept on the phone (`workingSteps`), unset meaning Smart. It decides the fold in both Simple and Advanced, by the iPhone's rule and the opening request (`WorkingSteps.kt`, the same test cases). The *Reasoning* piece (`thinking`) now decides only whether what the model thought is counted and shown inside opened steps. A folded turn keeps Android's own line (*Took 3 steps · 14s*); the iPhone's richer line, the notes that fold into it, and sub-agents folding stay in #4506. Unit-tested (WorkingStepsTest, TurnStepsTest, TurnFootersRowsTest) and run on an emulator; not tried on a phone.

**iPhone: what a folded turn says (2026-12-23, #5606).** Philip asked for more than "Took 1 step": distinct states, "completed n tasks", and the milestones of a task, with only questions and small tasks collapsed. The line now reads one of: the live note, *Needs you*, *Compacting context*, *Was working · N steps so far* (running when last heard from, not confirmed since), *Completed N tasks* (a saved ending proves it), *Stopped after N steps*, or *Finished N steps* (over, with nothing saved that proves how it went). A **larger** turn, one with six or more steps or a change plus another milestone, lists up to five milestones under the line even while folded: files edited, tests run and whether they failed, commits, pushes and PRs. Reading and planning never count. Opening the steps replaces the list. See [syncing and last known state](../phone/phone-sync-and-last-known-state.md).

## One status line

- The reply's only live status is the line under the conversation (`LiveReplyStatus` → `ReplyStatus`). Its label is `turnActivityLabel`, the observed state the steps report (Running N tools, Thinking, *Nekko is responding*, Waiting on N background tasks, Starting Claude Code, Finishing up, ...), naming the worker ("Claude Code" in a Claude Agent chat). Approval, questions and errors still take its place as before.
- Its clock is the whole turn, as `48s`, `9m 32s` or `1h 4m`. A quiet wait adds **Last activity 4m 5s ago**.
- Its icon hangs in the transcript's left gutter, in the same column as the step icons above it (the thinking bubble), and its words start on the text column like theirs. The line has 8px above it so it stands apart from the last step. `[2026-12-15]` Philip: "I want the active response line's icon moved over to the left to be vertically aligned with the other row's icons. add about 5px of padding on the top of the row too, so it stands out." Measured in the hidden `live-status-icon` fixture: both icons centred at the same x, both texts starting at the same x.
- It is the largest row of the running turn: 14px, with the notes, thoughts and step groups above it at 12px. `[2026-12-15]` Philip: "shrink the font size of the status updates [...] I want the last activity row 'Running 1 tool' to be the largest font row." Desktop and Local Web UI.
- The turn no longer draws its own status line, and a step group no longer draws a live "Thinking" or "Tools finished. Nekko is working…" row: the group headline says what its steps did or are doing.

## Working steps: Smart, Always show, Always fold

Settings > Appearance > **Working steps**, and Customize > Experience. Kept on this computer (`nekko.workingSteps`); an unset or unknown value is **Smart**, so every install gets Smart from now on.

- **Smart:** coding requests show their live steps. Other conversations fold them: each group stays closed even while the reply runs, and reasoning rows are out of sight. The group still opens with a click. After a reply, desktop groups can fold for readability as before.
- **Always show:** the behavior before 2026-12-01.
- **Always fold:** every chat folds, as a conversation does under Smart.

**Opening request, not folder (#4711).** Desktop, Local Web UI, iPhone and Android use the first user message, available in the saved chat summary or in the loaded beginning of the transcript. A request to explain a stack trace or fix a test counts as coding even without a folder. A travel question folds even with a Git checkout attached, and a later tool call, edit, PR, title change, or short follow-up cannot flip the chat's default. Recognition is a conservative local display hint, with a neutral result if it has no clear coding signal. It does not call a model, send text to another service, change tool access, or affect which folders are attached. The desktop chat row uses the same hint for its icon. Use **Always show** or **Always fold** to override it. Desktop verified with an isolated renderer; native iPhone verification is pending.

**Folder chat count dropped (2026-12-04, #4088).** Until then a folder with three or more chats (`PROJECT_FOLDER_CHATS`) also counted, as the "consistently worked on" signal. Philip's plain "hello", asked in a folder that holds many repositories (and so many chats), showed its steps open as project work. A folder many chats share is not a project by itself, and a folder truly worked on again and again is nearly always a repository, which still counts.

[What shows](../desktop/show-or-hide-each-piece.md) decides which pieces show (its **Reasoning** switch is the thinking inside the steps); Working steps decides only how much of a reply's work is open.

## Not done

- The Android app's folded line does not yet say what the iPhone's does: progress notes, tasks and milestones ([#4506](https://github.com/nekko-labs/nekko-agent/issues/4506)).
