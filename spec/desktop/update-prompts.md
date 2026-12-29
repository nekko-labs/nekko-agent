---
title: "Update prompts (desktop)"
area: desktop
---

# Update prompts (desktop)

User intent (Travis, 2026-12): people stay on old versions because the app never makes updating look worth it. Updating stays the person's decision, but it should seem worth doing: easy to understand, an exciting moment if possible, never a wall of text. It must not interrupt agents: the big screens show only as the app starts, everything else stays in the title bar. It follows the person's theme. Next to Update, a button shows what they missed.

The screens around the running version (the What's new sheet and what opens after an update) are in [whats-new-sheet.md](whats-new-sheet.md).

## In the title bar

All there is while someone works. Nothing here opens by itself.

- **An update is available**: "What's new" and "Update". What's new is left out when there is nothing to show. "Update" downloads; it does not restart.
- **Downloading**: a meter and the percentage.
- **Downloaded**: "Restart to update".
- **Waiting**: "Waiting for agents" and "Cancel", after a restart was asked for while an agent was working.
- **Update checks are off** and the build is 4 weeks old or more: "7 weeks old" and "Check".
- An automatic check says nothing about looking or failing. One a person asked for does.
- Skipping a version, and downloading and installing in one press, are in Settings › Updates.

## The big prompts

- **Two weeks behind or more** (the newest release is 14 days newer than this build): a page that fills the window. A small window acts out a new feature, its buttons pressed one after another, over a headline of a few words; up to three take turns. "Update to 0.12", "What's new" and "Not now", and "Your chats and settings stay put."
- **Two release lines behind or more** (0.10 when 0.12 is out), or an older major: a dialog whose version number rolls up from theirs to the new one, with one line for each release they missed. The same three buttons.
- With nothing to act out, the first case shows the second's dialog. With nothing to show at all, neither opens.
- **Update**: the theme's colour fills the page behind a large percentage ("Bringing you 0.12", "Keep working"), then "Ready" with "Restart" and "Later". Later leaves "Restart to update" in the title bar.
- A failed download says so, with "Retry" and "Close".

They open only as the app starts:

- Decided once per launch, on the first offer. An offer that arrives more than 20 seconds in, or after a key or a click, waits for the next start.
- Not while an agent is running or waiting for an answer, setup is open or another dialog is up; not in a second screen's window; not in the Local Web UI.
- At most once a week, whichever prompt it was. The time is kept on this computer.
- Focus rests on the dialog and not on a button, so a key on its way to the message box presses nothing. A click outside does not close it; Escape does.
- They draw behind another window too, where the app pauses its motion.

## What's new, before updating

- From the title bar or either prompt: the version as a large number on the theme's colour, and up to 5 highlights of one line each. A tab for each release line they missed. "See every change ↗" opens the website's page.
- Back returns to the prompt it was opened from. Update from the title bar's route closes it and carries on in the title bar.
- **Missed** means the offered release's highlights, from the running line up, less the ones the running build already bundles.

## A restart waits for agents

Restarting to update stops every agent on this computer, so it waits: "Restarting when your agents finish." It looks again when a run ends and every 5 seconds, and restarts by itself when none is working. Cancel calls it off. If it cannot tell whether an agent is working, it waits. This holds for every way to restart into an update, Settings included.

## Look

- The theme's own `--cta` is the large area of colour in every theme, light and dark. The text on it is `--cta-ink` where that reads at 4.5:1, else whichever of `--paper` and `--ink` reads best, so a pale accent, a plugin's theme or a chosen accent stays readable.
- The type and the 44px buttons are larger than the design system's; [its exception](../../docs/design-system.md#update-moments) covers these screens only.
- Reduced motion keeps the fades: scenes do not take turns by themselves and the number does not roll.

## Where the content comes from

- Each release carries `whats-new.json`, a copy of [`docs/hub/whats-new.json`](whats-new-sheet.md#where-highlights-come-from), beside its update feed. An installed app reads the offered release's copy, since it cannot know about features newer than itself.
- `scene`, optional on a highlight, is what the full-page prompt acts out: `headline` (32 characters), `name` (the place it happens, 32) and up to three `rows` of `title` (48), optional `detail` (60), `action` and `done` (14 each). The website's build rejects one that does not fit; the app drops it.
- Highlights are written in English and shown as written, as in the What's new sheet.

## Privacy and security

- The app looks for an update, and reads its highlights, at startup and every 6 hours, only when App updates is on. Nothing about the person or the computer is sent. The App updates row in [Connections](../../docs/connections.md) covers both requests.
- The highlights file is signed with the release key as the feed is, and checked when the app has a real key ([signing](../../docs/signing.md#the-release-signing-key)). It is read up to 512 KB. Its text is shown as plain text and never as a link. A missing, unsigned or malformed file means no highlights; the update itself is unaffected.

## Status

| Part | Status |
| --- | --- |
| Title bar, both prompts, What's new, the wait for agents | Implemented. Verified in a hidden window, and joined to the real engine with a loopback feed on macOS |
| Checks every 6 hours; highlights read beside the feed | Implemented, with daemon tests |
| The release publishing and signing `whats-new.json` | Implemented in the workflow; first runs with the next release |
| Prompts for real people | Starts with the release after the one that ships this: only an app that has it can show it |
| Installing the update when the app quits | Not built; "Later" leaves it in the title bar |
