---
title: "Project avatars and profile marks on agent rows"
area: agents
---

# Project avatars and profile marks on agent rows

`[implemented 2026-12-01; unit-tested (detection, the row's markup, the daemon's icon lookup end to end); checked in the hidden renderer fixture against the base revision (repo icon, pattern and letter, sandbox chat matched by its repo, profile mark on line 2, the hover card and its button); not yet checked in the packaged app]`

**User intent (Philip, 2026-11-30):** connect the agent rows with the profile work. Detect better which project a chat is part of, and show it as a tiny avatar before the row's title: the project's own icon when its repo has one, otherwise a generic abstract design with the project's first letter. Hovering explains the detected project, and that the icon is pulled from the project's repo, so to change it you change the project's icon, with a button that creates the prompt to start that work. On the second row, before the machine, show the user's profile icon, then the machine.

## Behavior

- **The avatar.** Every agent row (chats and terminals) in the Agents panel starts its title line with a 14 px avatar, after the status glyph. It is the project's icon from its repo, or, without one, a tinted square in one of the six zone colours with one of four quiet shapes and the project's first letter or digit. The colour and shape come from the project's name, so a project looks the same on every row and every computer.
- **Where the icon comes from.** The engine (`workspace:icon`, `crates/nekko-workspace/src/icon.rs`) reads the project's saved folder and takes the first of a fixed list that exists, is the image its name says and is small enough (PNG, JPEG, GIF or WebP up to 1 MB; SVG up to 256 KB): `icon.svg`, `icon.png`, `logo.svg`, `logo.png`, the same four under `.github/`, then `assets/`, `public/` (including `favicon.svg` and `apple-touch-icon.png`), `app/`, `src/app/`, `static/`, `build/`, `resources/`, `docs/`, and a root `favicon`. There is no in-app icon setting. The answer is kept for two minutes, so a newly committed icon shows without a restart.
- **Which project.** For a local chat in a parent folder such as `code`, the last successful shell tool with an explicit working directory can identify a nested Git checkout. Use that repo’s name and icon; a linked worktree uses its source repo when that repo is also inside the saved folder. Without this evidence, keep the existing order: the chat's folder, a supporting folder, the folder of the PR it was stacked on, a saved clone of a repo its sandbox clones (matched by provider and `owner/name`), the folder its sandbox was made from, the source checkout of its worktree, then its parent chat's project. A terminal uses the folder it was opened in. With none of these, the row has no avatar.
- **The hover card.** Hovering the avatar (after the usual tip delay), focusing it from the keyboard, or clicking it opens a card: the avatar and project name, why it was detected ("This chat works in it", "Its sandbox clones nekko-labs/getsu", "Its parent chat works in it"...) and the repo's `owner/name` when known, then where the icon comes from: the file it was read from, or that the repo has none yet, with the first place to put one. The pointer can move onto the card. Escape, leaving it, or clicking the avatar again closes it.
- **Create a prompt.** The card's button (**Create a prompt to add one**, or **to change it** when there is an icon) opens a new chat in that project and puts a ready-made request in its composer, unsent: add or update the icon at one of the paths above, preferring `icon.svg` or `icon.png` at the root, reusing an existing logo if there is one, keeping it simple and original, within the size limits, then commit as the repo usually does. For a nested checkout the button is shown only if that checkout is also a saved folder. If no model is set up yet, the app goes to model setup as New chat does, and nothing is filled.
- **Grouped by project.** The group heading already names the project, so the rows leave the avatar out and the heading shows it before the name instead (not interactive there). A nested checkout still gets its own row avatar, since the heading names the saved parent folder.
- **The profile mark.** With Settings > Experimental > Profiles on, the second line of every chat row starts with the chat's profile mark (12 px, its cat or picture on its colour's tint, "Profile: Work" on hover), then a dot, then the computer (when computers are shown) and the model. With profiles off, nothing changes. This is the agent-card part of profiles slice 2 ([profiles](../platform/profiles.md)).

## Privacy and security

- The engine reads only a saved folder or a detected checkout inside the chat’s saved primary folder. Canonical paths must stay within that scope, and icon links may not leave the checkout. The renderer supplies a chat or folder ID, never a path. Paired phones cannot call `workspace:icon` (it is not on the phone allowlist).
- An SVG is shown through an `<img>`, where it runs no script and loads nothing. Only files whose bytes match their type are used.
- The prompt is put in the composer for the user to read; it is never sent on its own.

## Not yet

- Wall windows do not show the profile mark yet (slice 2's other half).
- The phone apps' chat lists do not show project avatars.
