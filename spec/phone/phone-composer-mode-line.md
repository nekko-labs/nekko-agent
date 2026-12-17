---
title: "Phone message box: one line to type, one line of mode (2026-12-17)"
area: phone
---

# Phone message box: one line to type, one line of mode (2026-12-17, [#5138](https://github.com/nekko-labs/nekko-agent/issues/5138))

## Intent

Philip found the phones' message box too tall and too busy: three tiers of controls (the message, then + · model chip · voice · Send, then a rule and the folder and Approvals chips), a square formatting strip on top of the keyboard against a rounded box, and the model repeated in the title. On Android he chose option B of `nekko-designs/android-density-and-shape-design.html` with some of C: the mode, the model and the context ring go on the second line, as text built into the box instead of chips, and saved modes like the desktop's come to the phone. On v2 he picked layout 1a, one list of modes, and a line that never hides or locks while a reply runs (`android-density-and-shape-design-v3.html`, [#5135](https://github.com/nekko-labs/nekko-agent/issues/5135)). The iPhone ports the same box, drawn the iOS way: `nekko-designs/iphone-composer-mode-line-design.html`, with the Mode sheet's pills fixed in `iphone-composer-mode-line-design-v2.html` (v1 cut off the top of their rings).

## The box (both phones)

- **Row one:** + · the message · one round button. On the iPhone the round button is the voice conversation while the box is empty, Send (Queue while the agent works) once there is something to send, and Stop while the agent works with nothing to queue, as Messages does. Dictation stays the keyboard's own mic.
- **Row two, inside the same panel, no chips:** the mode in quiet 13pt text with a small icon for each setting that sets the chat apart (a worktree or a sandbox, offline, incognito), then the model and its effort (*Opus 4.7 · High*), then the context ring at the trailing edge. Each piece keeps a 44pt (iOS) or 48dp (Android) touch target and shows a soft accent wash only while its sheet or popover is open. Settings > What shows still hides the mode, the model, the effort or the ring.
- **A long message** (past one line) takes the panel's full width, with + and the round button under it, until the box is cleared.
- **The folder** moves from the box to the chat's title line (*Studio PC · nekko-agent*); tapping it opens the chat's files. A phone still can't move a chat to another folder.
- **Typing:** the formatting keys move from the keyboard into the panel's second row. While the keyboard is up, the row starts with *Aa*: with formatting on the keys take the mode line's place; with it off the mode and model stay (without their icons). Hide keyboard sits at the row's end. *Aa* is remembered as before.

## The Mode sheet

Tapping the mode opens a sheet (iPhone: half height, pulls up to full). It holds this chat's Approvals (a segmented control; No restrictions shows the usual warning first), the model and its effort, where it runs (read only on a phone), the run settings, the tools and what is allowed without asking. A change that raises Approvals or touches a guarded setting asks for Face ID as any phone change does. The line and the sheet stay enabled while a reply runs: a change saves to the chat at once, the running reply keeps the settings it started with, and the next message uses the new ones. While a reply runs the sheet says so in one line, with Stop reply beside it.

**Saved modes (built on both phones, 2026-12-17: Android #5135, iPhone #5140).** The desktop's saved modes sit at the top of this sheet as one list with no Built-in group (the starters are ordinary entries): pills that wrap onto more lines with their rings drawn inside them, the star for the mode new chats start in, *New mode* last, *Phil's (edited)* with *Changed from "Phil's": effort* and Revert over the pills and Update and Save as new pinned at the bottom, and touch and hold (the iOS context menu) to star, rename, duplicate or delete. The computer applies and edits modes itself (`savedModes:apply`, `savedModes:edit`), so a phone never builds a mode's settings; applying is signed only when it raises what the chat may do, and every list edit takes a Change proof. The mode piece names the chat's mode (*Custom* when none fits) with up to four option icons. A computer that sends no saved modes yet leaves the piece naming the Approvals level and the sheet saying *This computer has no saved modes yet. Update Nekko Agent on it to use them.* See [the saved modes spec](../context/mode-panel-and-saved-modes.md).

## Smoke in the backdrop (iPhone)

The app's coloured ground (`AppBackdrop`) gains still smoke: three soft clouds of the theme's accent, low on the screen. Philip asked for it only if it doesn't cost battery, so it is plain gradient fills with no blur filter and no motion: drawn once, shown like the wash. Wash and smoke together never pass the wash's top share, so text keeps the contrast the palette tests check (`testSmokeStaysWithinTheWashsContrast`). Reduce Transparency leaves only the wash. Smoke that drifts while the agent works is designed (5b) but not built; it would need a measured power cost first.

## Status

| Part | iPhone | Android |
| --- | --- | --- |
| Two-row box, round button, long-message layout | Built 2026-12-17 (chat screen); simulator build, unit and UI tests updated | Designed (v3), in progress under #5135 |
| Formatting keys in the panel, no keyboard strip | Built 2026-12-17 (chat screen) | Designed, not built |
| Folder under the title | Built 2026-12-17 | Designed, not built |
| Mode sheet (this chat's settings) | Built 2026-12-17 | Designed, not built |
| New chat's box with the mode line | Designed, not built | Designed, not built |
| Saved modes in the sheet (one list) | Designed; waits for the phone gate (#5135) | In progress under #5135 |
| Still smoke backdrop | Built 2026-12-17 | Not planned yet (iPhone first) |

Not verified: a physical iPhone, VoiceOver order on the new line, Dynamic Type at the largest sizes, and the iPad's split views.
