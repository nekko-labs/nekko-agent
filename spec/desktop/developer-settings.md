---
title: "Settings > Developer: replay setup, flip flags and developer switches, in every build"
area: desktop
---

# Settings > Developer: replay setup, flip flags and developer switches, in every build

**User intent (issue #4404, 2026-12-09).** Testing first-run setup or an experimental flag by hand meant wiping app data, editing settings, or launch arguments and fixture scripts. The team wants one place to replay setup from any page and flip flags, available in every build, releases included. Option A of the three mockups (a Settings page) was chosen; why is in [decision 0164](../../docs/decisions/0164-developer-tools-are-a-settings-page-in-every-build.md). A title bar popover in `npm run dev` only (option B) was chosen first and dropped.

## Who sees it `[implemented; unit-tested, fixture-verified]`

- **Developer** is the last entry in the Settings rail, under Privacy and devices, for everyone in every build: `npm run dev`, `npm start`, preview and release. There is no gate and no switch to show it.
- Settings search finds the page and its switches (the command palette can flip the flags and switches in place).
- English only, like the developer settings before it.

## The page `[implemented; unit-tested, fixture-verified]`

- **Setup**: pick a page (Hello, Updates, You, Models, Make it yours) and **Replay** opens setup there. **Reset** forgets setup's progress and accepted Terms, so the next launch opens it from the start, with Undo in a toast. It keeps the answers (name, uses) and models, so a **You** page left unchanged does not re-seed What shows. Your old chats is not offered: it only exists while a chat export is in Downloads.
- **Experimental**: one switch per flag in `EXPERIMENTAL_FLAGS`, with its description and **Changed** beside any that is on (every flag defaults to off). **Reset all** turns them all off, with Undo. The sidebar follows at once. This replaces the Experimental section that was under System.
- **Controls**: Show server controls and Show model-switch token notice, moved as they were from System > Developer.

## Replaying setup `[implemented; unit-tested, fixture-verified]`

- A replay, from Settings > Developer or Settings > General > **Replay setup**, keeps the theme and the accepted Terms. Before, Replay setup wiped setup's saved state, so a `system` theme switched to Dark and the Terms were asked again.
- A replay that keeps the same answers on **You** leaves Customize > What shows and the Monitors dock as they are; changing the answers re-seeds them as on a fresh install.
- A save from a setup that a replay has replaced is dropped, so it cannot move the new setup's page.
- Setup opens by itself only on the first settings load. Before, any later settings refresh (about 15 callers) reopened setup once a page had been saved.
- Pages still do their real work when confirmed: Updates can join the update list, Models saves providers, Make it yours saves the theme and the usage-report choice, and finishing opens a new chat.

## Privacy and safety

- Everything stays on this computer: the page writes the same local settings as the rest of Settings and makes no network call of its own. Replayed setup pages make their usual calls only when confirmed.
- It reaches every user. Reset setup only takes effect at the next launch and has Undo; nothing on the page deletes chats, files or accounts.

## Not yet

- **Open a state** (first chat, first local model) and its title bar pill are the second layer of #4404.
- Engine failed, signed out, offline and memory low have no single place to fake them; #4453 tracks them.
- iPhone and Android pages: #4451, #4452.
- Verified by unit tests and a hidden Electron fixture; not run in a packaged release build.
