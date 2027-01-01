---
title: "Desktop: What shows, a Show or Hide switch per piece beside a sample chat (replaces Simple and Detailed)"
area: desktop
---

# What shows: a Show or Hide switch per piece (2026-12-04)

**User intent:** Philip (2026-12-04, #4088): the desktop no longer needs Simple vs Detailed, because Smart working steps now decide how much of a reply's work shows, and it no longer needs the Focused vs Dynamic setting, because the View menu has Single agent and Multi-agent. "The updated settings should just be show or not for each piece", with "a real chat example to show the chat, including steps, composer window, etc. for them to reference which part to toggle."

Why this and not the modes: [decision 0144](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0144-a-show-or-hide-switch-per-piece-replaces-simple-and-detailed.md), superseding [0044](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0044-simple-hides-developer-controls-per-device.md). Supersedes the desktop parts of [Simple and Detailed modes](desktop-simple-and-expert-modes.md); the phones keep theirs until #4092.

**Status `[implemented 2026-12-04 in apps/desktop and packages/shared, shared by the Local Web UI renderer; unit-tested (shared catalogue and carry-over, What shows, onboarding presets, the composer, the Monitors panel, the View menu, Settings search; full renderer suite green); captured hidden in the real Settings view before and after (what-shows-sandbox.cjs, 11 checks); not tried in the packaged app]`**

## Behaviour

- **No mode.** The desktop has one layout (Simple's composer and header) and no mode switch anywhere: not in the View menu (its *Detailed interface* switch became a **What shows** link), not in the command palette, not in Customize (its *Agent output detail* section is gone). Each listed piece has one switch, on or off.
- **Contextual relevance stays.** A piece that is on still shows only when it has something to say: `needs` (Changes and Lines added and removed with changed files, Pull request status with a PR, Connected computers with a computer) and `auto` (the Agent Monitor while agents work in the background, CI runners once this computer is a runner). Internally `auto` and `show` both read as on; `show` pins a contextual piece on and is what someone coming from Detailed gets for the Agent Monitor and CI runners.
- **The pieces** (`SIMPLE_ITEMS`, `packages/shared/src/simple-mode.ts`), desktop ones, in the order Settings lists them:
  - *Header:* Git checkout chip, Changes, Lines added and removed (new: was part of Detailed's Changes), Agent logs, Agent Monitor. (The Hardware strip left the desktop on 2026-12-06 for the title bar's resource chip; see [Running](running-monitor.md). The phone keeps it.)
  - *Conversation:* Reasoning (inside each group of working steps), Reply stats, Pull request status.
  - *Message box:* none. Since 2026-12-22 the message box has no switches on the desktop (see the section below).
  - *Elsewhere in the app:* Connected computers, Model and tokens on window cards, CI runners, Model server details. `[updated 2026-12-25, #5880]` Advanced settings is gone: Settings pages are [panels](settings-section-nav.md#pages-of-panels-5880), so nothing there hides behind a switch.
- **Defaults** are what Simple showed: on for Changes, Agent Monitor, Pull request status and Connected computers (each when it applies); off for everything else. Since 2026-12-21 the desktop has no Approvals or Configurations switch: Configurations is always in the composer and holds approvals (see [chat modes](../chat/chat-modes-and-configurations.md)); phones keep their Approvals switch.
- **Kept by the engine** since #4335 (2026-12-08), as the `pieces` of the person's customizations document, with a copy in `nekko.pieces` for the first frame; every window follows the engine. A Style plugin that is on can set pieces too: its choices replace the defaults, the person's own stay over them.

## The message box is fixed (2026-12-22)

**User intent:** Philip (2026-12-22): "many users aren't showing the configurations button. Let's remove the option to customize the composer. (we can still have the agents panel one)." After #5482 made the Configurations chip permanent he chose to drop the whole **Chat · message box** group from What shows on the desktop. The Agents panel's View options and the other What shows groups are unchanged.

- **Fixed, with a rule** (`fixed: true` in `SIMPLE_ITEMS`): Model name and picker, Effort, Usage ring and (since 2026-12-22) Usage numbers always show; Tools and MCP menus stay hidden; the other three show only while they mean something (the rule lives in `ChatPane`, not in a switch): the **Internet switch** while a chat's internet is off, the **Privacy Shield strip** while the shield is on in that chat, and the **Cost and limits chip** once the chat has a cost or the Claude plan is near its limit. `simpleVisibility` returns the default for a fixed piece, so a saved choice, a Style plugin's `pieces`, the Detailed setup preset and the command palette's **Show ...** entries no longer reach them. Nothing is deleted: old saved choices stay in `pieces` and are simply not read (no migration; a sync from an older build is harmless).
- **Nothing became unreachable.** Tools and MCP: the Configurations panel (Tools, MCP servers, Connectors, Skills). Internet: the Configurations panel's Online row, and the footer switch while it is off. Incognito and Automate: the **+** menu. Privacy Shield: turn it on in the Configurations panel's privacy rows and its strip appears with the detail menu (what is masked, allowed values, preview). Cost and limits: the chip appears once there is a cost or a plan notice, and Settings > Usage reports has overall spend. Token numbers: above the usage bar (fixing the box had left them hidden for everyone, with no switch to bring them back).
- **Plugin surfaces.** The registry still lists these controls (it must match the catalogue, `surfaces.test.ts`); a Style plugin that sets one of them is ignored on the desktop. Effort still moves through Edit layout; its "Hidden in What shows" note is gone.
- **Phones.** Both phone apps keep their own *Message box* section in What shows (`SimpleMode.swift`, `SimpleMode.kt`: model, effort, Always ask, context, run settings), which are the phones' own Simple and Expert items. Not changed here; tracked as a gaps row in [phone/ios-and-android-stay-in-step.md](../phone/ios-and-android-stay-in-step.md) and [#5493](https://github.com/nekko-labs/nekko-agent/issues/5493).
- **Tests.** Shared catalogue (fixed ignores saved choices, not listed on desktop), What shows (no Message box group, no ringed message box pieces), onboarding levels, the engine-kept choices and the footer's internet switch.

## Settings > Look and layout > What shows in a chat

`WhatShowsSettings.tsx`, also inside Customize > Experience. After Working steps here, before it in Customize.

- **A sample chat** on the left (sticky while the switches scroll; stacked above them under 760px of section width): a header (title, checkout chip, Agent Monitor, Changes with lines, Files, Logs), the hardware strip, a request, a group of working steps with a reasoning line, the reply, reply stats, a PR card and the message box as it always is (not switchable, so its controls are plain, not ringed). It is a chat with changes, a PR, a local model and agents at work, so every piece has something to show.
- **The switches** on the right, grouped as the sample reads (Header, Conversation), then *Elsewhere in the app* in two columns below. Each row is the piece's name, one line of what it is, and a `Toggle`.
- **Pointing at a switch** (hover or focus) washes its row and rings its piece in the sample with the focus ring; a hidden piece comes back as a dashed outline where it would sit. **Clicking a piece** in the sample scrolls to its switch, focuses it and rings both.
- **Turning a switch** changes the sample at once: a piece turned off leaves it, one turned on fades in (200ms, none under reduced motion). Since 2027-01-01 (#6338) the piece opens or closes its space too, so the chat around it moves instead of jumping.
- The heading says how many are on (*10 of 25 on*); **Reset to defaults** puts every piece back.
- The command palette offers **Choose what shows**, and **Show …** for each hidden piece, which turns it back on.

## Carry-over from Simple and Detailed

On the first run of this build, `migrateModeChoices` turns the saved `nekko.chatMode` and `nekko.simpleChoices` into `nekko.pieces` so nobody's screen changes:

- From **Detailed**: every piece on, Lines added and removed included, the Agent Monitor and CI runners pinned, the hardware strip still waiting for a local model. Hidden controls stay hidden.
- From **Simple** (or a fresh install): Simple's choices map across: Show stays on, Detailed only becomes off (contextual for the Agent Monitor and CI runners), Hide stays off.
- Two per-mode states read the old mode's side until next changed: the Monitors panel's open state (`dock.show` for Detailed, `dock.simpleShow` for Simple; the panel's own button now writes both), and the Agent Monitor's open-by-default, which only Detailed had.
- `nekko.chatMode` is left in place and never written again.

## Setup

The first-run **Detail** step keeps its three cards as a preset for the switches (`levelChoices`): **Regular** is the defaults, **Minimal** also turns off Changes (`[updated 2026-12-09]` Prompt suggestions left with the chip; `[updated 2026-12-22]` the Usage ring is fixed on), **Detailed** turns every piece on as Detailed had it. Opened again, it reads the saved switches back as the nearest card.

## Agents wall settings

Settings > Look and layout > Agents page > Agents wall no longer has **Wall layout** (Focused / Dynamic): the View menu's **Single agent** and **Multi-agent** (Ctrl/Cmd+Shift+1, 2) are the one place. **Fixed grid** says "Multi-agent lays windows out in even rows and columns" and is now a switch; since 2026-12-25 it is the only grid setting, and the grid sizes itself.

## Not done

- The iPhone and Android apps keep Simple and Detailed: #4092.
- Not tried in the packaged app or the Local Web UI build; verified in the renderer and a hidden Electron capture of the real Settings view.
