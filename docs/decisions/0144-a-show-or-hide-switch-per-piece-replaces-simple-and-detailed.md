---
status: accepted
date: 2026-12-04
---

# 0144. A Show or Hide switch per piece replaces Simple and Detailed on the desktop

## Context

[0044](0044-simple-hides-developer-controls-per-device.md) gave the desktop two modes: Simple (new installs) and Detailed. Each control was Show, Detailed only or Hide. Two things have since taken over what the modes were for:

- **Smart working steps** ([spec](../../spec/chat/smart-working-steps.md)) decide how much of a reply's work is open, by whether the chat is project work. That was the main reason to switch to Detailed.
- **Single agent and Multi-agent** in the View menu decide how the wall is laid out, so the old Wall layout setting (Focused / Dynamic) only repeated them.

What remained was a mode switch in four places (the View menu's Detailed interface, the command palette, Customize's Agent output detail, the setup's detail step) and a three-way choice per control that people had to read twice. Philip (2026-12-04): "the updated settings should just be show or not for each piece", with a real chat to show which part each switch controls.

## Decision

- **No mode on the desktop.** One composer layout (Simple's), and one switch per listed piece: on or off. A piece that is on still waits for something to show (`needs` and `auto` in `packages/shared/src/simple-mode.ts`). Detailed's layout differences became pieces of their own: **Lines added and removed** and **Usage numbers**.
- **Defaults are Simple's.** New installs see what Simple showed.
- **One carry-over, so nobody's screen changes.** On first run, the old `nekko.chatMode` and `nekko.simpleChoices` become `nekko.pieces` (`migrateModeChoices`): from Detailed every piece is on; from Simple, its choices map across (Detailed only becomes Hide, or contextual for the Agent Monitor and CI runners). Two per-mode states keep reading the old mode's side until next touched: the Monitors panel's open state, and the Agent Monitor's open-by-default.
- **Settings > Appearance > What shows** draws one sample chat beside the switches, not a drawing per area. Pointing at a switch rings its piece; a hidden piece comes back as a dashed outline; clicking a piece finds its switch.
- **The setup's detail step stays**, as a preset for the switches (Minimal, Regular, Detailed).
- **The Wall layout row goes** from Settings; the View menu's Single agent / Multi-agent is the one place.

## Consequences

- The phones keep Simple and Detailed until #4092; the shared list's phone-only entries now default to Hide, which the native copies do not read.
- A Detailed user who never touched a control keeps everything; a Simple user who pinned something keeps it. Anyone can now hide a single piece without giving up the rest of Detailed.
- The `expert` value and the three-way choice are gone from the shared list; `simpleShown` takes no mode.

Supersedes [0044](0044-simple-hides-developer-controls-per-device.md). Spec: [show or hide each piece](../../spec/desktop/show-or-hide-each-piece.md).
