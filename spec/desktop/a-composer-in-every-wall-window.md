---
title: "A composer in every wall window (implemented 2026-10-28; desktop build check pending)"
area: desktop
---

# A composer in every wall window (2026-10-28)

Issue: [#1317](https://github.com/nekko-labs/nekko-agent/issues/1317). Decision: [0030](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0030-a-composer-in-every-wall-window.md). Supersedes the shared wall composer described under *Agent board: the wall* in [chat and cowork](../chat/chat-cowork-unified-surface.md).

## Intent

One composer for the whole wall made the user pick a window before typing and left it unclear which agent a message went to. The user wants each agent window to carry its own composer again, with fewer borders and cleaner lines.

## Behavior (implemented)

- In the tiled layouts (Dynamic and Fixed), every agent window is the full chat: transcript, plan sheet and its own composer at the foot. The shared wall composer, its six-place dock picker, its resize grips and the tether to the selected window are gone. A saved dock or composer size from before is ignored.
- Every window's composer is **always open**: the editor, then one bar with the model, Mode and the rest, selected or not. Switching windows never changes a composer's size, so the wall does not jump (2026-11-03; it used to rest unselected composers as one row of +, the draft and Send). Clicking a window, Ctrl+Tab / Ctrl+Shift+Tab or Ctrl+1…9 selects it and puts the caret in it. Drafts stay with their window.
- The composer bar, left to right: **+** (Photo / Video, File, Folder, Skill, Automate), **Folders**, the **model** and effort; then the microphone and one shared **Send / Stop** slot. No standalone Automate button appears in the composer header, controls strip or bottom bar; automation remains in the + menu in both Simple and Expert modes. Mode stays in its footer row. Folders always sit immediately before +, independent of Simple/Detailed and new/active chat state (#2339). Internet, incognito and tools stay in Mode. The bar never wraps: labels truncate.
- The shared action has no background or border. While the agent runs with an empty draft, it is an enabled Gentleface Stop icon with the accessible name Stop, even when no provider is available. Typing a nonblank draft (or adding media or a skill) switches the slot to Send; it queues the follow-up without interrupting the current run. Clearing or sending the draft restores Stop while the run continues. Idle empty Send remains disabled. Send is a Gentleface paper plane on the wall; other chat surfaces keep their Nekko Send icon. Image generation keeps its existing no-queue restriction, but an empty running image composer still offers Stop. The pixel Nekko moved to the window header. These shared-composer changes apply to the Agent tab and legacy shared-composer surface as well as wall windows (#1701, implemented; isolated checks, not a packaged-app manual test).
- No strip above the editor on the wall. Mode sits on the left of one footer row below the action bar; the prompt-reuse tip (Save prompt / No thanks) takes the right when it is offered (`[updated 2026-12-09]` the Suggestions chip that used to sit there is gone). The live context meter sits at the far right. It shows the count in Detailed and a ring in Simple, honors the usage ring visibility preference, and shows the breakdown on hover or keyboard focus. The floating subagents button is gone; the chat and plan still show subagents ([#3798](https://github.com/nekko-labs/nekko-agent/issues/3798)). The Agent tab shares the Send / Stop action and + menu automation behavior; its other layout is unchanged.
- **Window header**: an agent window shows its keyboard number, then **Nekko as the agent's icon** (the robot head is gone), wearing a status badge; a terminal shows the terminal icon, then the same Nekko. The badge is the iPhone Live Activity's shapes and tints, drawn dark on the tint. Working is a rocket on green, needs you a question mark on orange, stopped with an error a cross on red, done a check on green (Nekko smiles), watching Zz on blue (Nekko sleeps). It never animates on the wall. A terminal uses the same mascot: asleep while its shell is open, done or failed once the shell exits by its exit code.
- **Terminal icon, everywhere.** The app's terminal icon is a bare prompt and cursor (`>_`) without a frame, in every place it appears (toolbar, menus, window headers, sidebar, settings).
- Focus is unchanged: the hero is the full chat; the parked ones keep their composers as before.

## Not done

- A terminal cannot yet tell a running command from an idle prompt, so an open shell shows as asleep rather than working.
- The shared composer's component (`WallComposer`), its sizing helpers and the hidden-capture scripts written for it are no longer used and are still in the tree; removing them is a follow-up.

## Verification

Unit coverage: `WallWindowComposer.test.tsx` (bar order, no footer, arrow Send, terminal status), `StatusIcon.test.tsx` (header order and badges), `CommandWall.test.tsx` (every tiled chat is full), `composerSizing.test.ts` and `AgentPanelHeader.test.tsx` (no shared composer row). Hidden, off-screen Electron captures (`wall-composers-sandbox.cjs`) check three tiled windows each with a composer, every one with the model on its bar, the header order and badge, and that clicking another window leaves every composer the same height. Not checked in a packaged build.
