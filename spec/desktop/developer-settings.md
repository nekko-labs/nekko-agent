---
title: "Settings > Developer: replay setup, flip flags and developer switches, in every build"
area: desktop
---

# Settings > Developer: replay setup, flip flags and developer switches, in every build

**User intent (issue #4404, 2026-12-09).** Testing first-run setup or an experimental flag by hand meant wiping app data, editing settings, or launch arguments and fixture scripts. The team wants one place to replay setup from any page and flip flags, available in every build, releases included. Option A of the three mockups (a Settings page) was chosen; why is in [decision 0164](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0164-developer-tools-are-a-settings-page-in-every-build.md). A title bar popover in `npm run dev` only (option B) was chosen first and dropped.

## Who sees it `[implemented; unit-tested, fixture-verified]`

- **Developer** is the last entry in the Settings rail, under Privacy and devices, for everyone in every build: `npm run dev`, `npm start`, preview and release. There is no gate and no switch to show it.
- Settings search finds the page and its switches (the command palette can flip the flags and switches in place).
- English only, like the developer settings before it.

## The page `[implemented; unit-tested, fixture-verified]`

- **Setup**: pick a page (Hello, You, Models, Make it yours) and **Replay** opens setup there. **Reset** forgets setup's progress and accepted Terms, so the next launch opens it from the start, with Undo in a toast. It keeps the answers (name, uses) and models, so a **You** page left unchanged does not re-seed What shows.- **Experimental**: one switch per flag in `EXPERIMENTAL_FLAGS`, with its description and **Changed** beside any that is on (every flag defaults to off). **New automations** (2026-12-25) lets the agent in a chat draft an automation, which you turn on yourself (2026-12-29); see [Automations: set up by asking](../automation/automations-made-by-asking.md#drafting-in-a-chat-5804). It also draws Fleet and Automations as [one flow map](../automation/flow-map.md) (2026-12-31). **Reset all** turns them all off, with Undo. The sidebar follows at once. This replaces the Experimental section that was under System.
- **First visits**: see each page's introduction again (see below).
- **Open a state**: show a screen that is hard to reach once used (see below).
- **Controls**: Show server controls and Show model-switch token notice, moved as they were from System > Developer.

## Replaying setup `[implemented; unit-tested, fixture-verified]`

- A replay, from Settings > Developer or Settings > General > **Replay setup**, keeps the theme and the accepted Terms. Before, Replay setup wiped setup's saved state, so a `system` theme switched to Dark and the Terms were asked again.
- A replay that keeps the same answers on **You** leaves Customize > What shows and the Monitors dock as they are; changing the answers re-seeds them as on a fresh install.
- A save from a setup that a replay has replaced is dropped, so it cannot move the new setup's page.
- Setup opens by itself only on the first settings load. Before, any later settings refresh (about 15 callers) reopened setup once a page had been saved.
- Pages still do their real work when confirmed: Updates can join the update list, Models saves providers, Make it yours saves the theme and the usage-report choice, and finishing opens a new chat.

## First visits `[implemented 2026-12-29; unit-tested, fixture-verified]`

**User intent (issue #6031).** See what someone new sees on each page, and check that it works, without clearing app data.

- One row per introduction, each saying **Seen** or **Not seen yet**. **Replay** on a page (Library, Plugins, Skills, Connectors, Design, Memory, Fleet) forgets it was seen and opens the page. An introduction that waits for its tool (Multi-agent zones, Dictation, Photo, Video) has **Reset**, and says where it shows next.
- **Models** has no introduction to forget: its guided start shows while no model is on this computer, so **Replay** opens the First local model state below.
- A page behind an experimental switch that is off says to turn it on, and cannot be replayed.
- **Reset all** makes every introduction show again, with Undo. It forgets only that they were seen: files, models, computers and settings stay.
- A reset survives a restart. Fleet used to count anyone with computers set up as having seen its introduction; that now applies only when nothing was saved either way.
- The list is `FIRST_VISITS` in `firstVisits.ts`; a test fails when a page with a guide is missing from it. `first-visits-sandbox.cjs` walks each one as a new user: shown once, on top, closed, away on the second visit and after a restart, back after a reset.
- Setup and the first chat's coach line are not in the list: Setup and Open a state cover them.

## Open a state `[implemented; unit-tested, fixture-verified]`

- **First chat** opens a new chat as someone's first: greeting by name, the three starters from setup and the coach line, even with earlier chats or after the coach was dismissed. It still waits for the new-chat screen and for setup to close.
- **First local model** opens Models at the Local section with the guided first-model screen at its first step, whatever is installed: models already on disk are hidden. Downloads started from it are real (the section says so), and a model it downloads carries on to the next steps.
- While a state is on, the title bar shows **Simulating First chat · Restore** (or First local model), since the state takes you off the Settings page; clicking it ends the state. The section has **Restore** too. No pill for changed flags: people who turned on an experimental surface would see it for good.
- The state lives only in the window and is never saved: a reload ends it too. Opening a state writes no settings. Dismissing the coach while simulating saves that choice, as it would for real.

## Privacy and safety

- Everything stays on this computer: the page writes the same local settings as the rest of Settings and makes no network call of its own. Replayed setup pages make their usual calls only when confirmed.
- It reaches every user. Reset setup only takes effect at the next launch and has Undo; nothing on the page deletes chats, files or accounts.

## Not yet

- Engine failed, signed out, offline and memory low have no single place to fake them; #4453 tracks them.
- iPhone and Android pages: #4451, #4452.
- Verified by unit tests and a hidden Electron fixture; not run in a packaged release build, and the pill on Windows and Linux title bars only in that fixture's macOS layout.
