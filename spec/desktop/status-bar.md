---
title: "Desktop: an optional status bar along the bottom of the window"
area: desktop
---

# Status bar (#4959)

**User intent:** Davide (option B of `nekko-designs/ide-look-design-v2.html`, frames 1, 2 and 4): an optional bar at the bottom of the window with the current chat's branch, folder, model, context used and the computer's CPU. Part of the IDE plugin (#1326).

**Status `[implemented, unit-tested; plugin items not built]`**

## Behaviour

- Off by default. It is the piece **Status bar** in Settings > Look and layout > What shows (`statusbar` in `SIMPLE_ITEMS`, default hide), so it is kept, synced (or kept on this computer with Your look) and exported by a Style plugin like every other piece. A Simple/Detailed carry-over and the setup's Detailed level never turn it on.
- Desktop shell only, 24px tall, the accent fill with `--on-accent` text (11.7:1 in Light Nekko, 10.9:1 in Dusk; a test holds both, and the 10% hover wash, to 4.5:1).
- Items, each a button that opens what it names: **branch** (Git page; the chat's `useGitStatus`), **folder** (the chat's folder list, `FolderPicker`), **model** (the chat's model picker), **context used** (the context panel; the composer gauge's estimate, else the transcript estimate, against the model's window), **CPU** (the Resource monitors panel, the title-bar chip's `MonitorsPanel`; reads the watched computer, sampling even when the CPU monitor is off). The chat items show only on the Agents page, for the active chat, and only when they have a value.
- The pickers open through `chatOpeners.ts` events handled by the chat whose id is in the event; a chat that hides the picker (What shows) ignores it.

## Surface registry

New slots `statusbar.start` and `statusbar.end`, and a new surface kind `statusitem`. The five official items are `statusitem.branch`, `.folder` (start), `.model`, `.context`, `.cpu` (end), each allowed in both slots, and the bar draws them through the registry and the person's placements. Plugins cannot fill these slots yet.

## Not done

- Plugin items (a small text and a click, sandboxed): a follow-up issue.
- Moving an item between slots has no Settings control yet (placements apply if set).
- The bar is not drawn in the Local Web UI.
