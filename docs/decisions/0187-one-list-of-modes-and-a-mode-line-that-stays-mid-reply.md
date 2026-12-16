---
status: accepted
date: 2026-12-17
---

# 0187. One list of modes, no built-in group, and a mode line that stays mid-reply

## Context

The desktop's Mode panel listed a person's own modes under **Custom** and the starter set under **Built-in** (2026-11-23), deciding which was which by id (`isStarterMode`). The Android redesign (`nekko-designs/android-density-and-shape-design-v2.html`) carried the same split into the phone's Mode sheet, and offered three layouts for the text mode line inside the message box (1a, 1b, 1c).

Philip on 2026-12-17: "go with 1a. We shouldn't have built-in modes that stay. Those are just starter modes. We have one unified modes list. The mode line stays and mode can change, even mid turn (user needs to interrupt and update)."

## Options considered

1. **Keep a Built-in group** that cannot be renamed or deleted. Rejected: the starters are a beginning, not a fixed catalogue, and two groups ask the person to sort their own modes.
2. **One list, starters as ordinary modes.** The starters are what a new person's list holds until their first write; after that they are the person's to rename, update, reorder or delete.
3. For mid-reply changes: **lock the mode line while a reply runs**, **stop the reply automatically when the mode changes**, or **save the change at once and let the running reply finish as it started**.

## Decision

Option 2, and the third mid-reply choice.

- **One list.** Desktop, Local Web UI and phones show one *Modes* list in the stored order, with no Custom / Built-in headings. A new mode goes to the top of the list. `isStarterMode` is removed; `STARTER_MODES` is only the list's starting value.
- **1a on the phone.** The message box's second line reads mode (with its option icons), then model and effort, then the context ring.
- **Mid-reply.** The mode line never hides or locks while a reply runs. A change is written to the chat straight away (these are user fields a running turn does not overwrite), so the line shows the new mode at once and the next message uses it. The running reply keeps the settings it started with. To use the change on this reply, the person stops it and sends again; the phone's Mode sheet says so in one line, with Stop beside it, while a reply runs. Nothing stops a reply on its own.
- **Phone writes.** A phone does not assemble a mode's settings. It reads the effective list in `settings:get` (`savedModes`, `defaultSavedModeId`) and a chat's `savedModeId`, and writes through two channels the computer handles: `savedModes:apply [chatId, modeId]` (the Mode panel's apply in one write, `savedModeId` included; a signed Change proof when it raises approvals or changes a guarded option; a move into Sandbox is left for the computer and reported as `needsComputer: "sandbox"`) and `savedModes:edit [op]` (save from chat, update from chat, rename, duplicate, delete, star), which always takes a Change proof because the starred mode decides what every new chat may do. `settings:update` and `session:setOptions` do not carry these writes. Detail: [phone access classes](../../spec/phone/phone-access-classes-and-relay-replay-protection.md).

## Consequences

- A person who deletes every starter keeps an empty list plus New mode; nothing comes back on its own.
- The 2026-11-23 ask that a person's own modes come first is kept by order (new modes go on top), not by a heading.
- The phone needs saved modes in its settings view and `savedModeId` in its chat options; iPhone follows Android with the same line and sheet.
- Design: `nekko-designs/android-density-and-shape-design-v3.html`. Spec: [spec/context/mode-panel-and-saved-modes.md](../../spec/context/mode-panel-and-saved-modes.md).
