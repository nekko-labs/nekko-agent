---
title: "iPhone: the glass side panel (2026-12-07)"
area: phone
---

# iPhone: the glass side panel (2026-12-07)

`[Implemented 2026-12-07 on iPhone (#4273). Checked by SidePanelTests on an iOS simulator over the seeded chat list, in dark and light. Not yet tried on a device. Android: #4274]` Design: [v3](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/iphone-glass-side-panel-design-v3.html) (current), [v2](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/iphone-glass-side-panel-design-v2.html), [v1](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/iphone-glass-side-panel-design.html).

## User intent

Philip asked (2026-12-07) for a seamless, faded-glass side panel with fluid motion, in place of the chat list's dropdown, reaching what the desktop has (the Git page, connectors, settings and the rest), with Bots to take Automations' place when they ship. Connecting a service on the phone should feel like a good phone setup sheet: what it lets Nekko do, then one Connect button.

## What the user sees

- **Opening it.** The chat list's leading button (only the three lines and the computers' state dot, with no name and no "N of N online" line; its accessibility label still names the state) `[2026-12-07, #4387]` opens the panel. So does a swipe from the left edge of the chat list (not on pushed screens, where that swipe is Back). On an open folding phone or iPad the same button opens it over the panes.
- **Swiping a chat right** `[2026-12-11, #4684]` has two stages. The row follows the finger and shows what letting go does in the gap it leaves: **Menu** from 48pt, which opens the panel, then **Pin** (or Unpin) from 136pt, which pins the chat and leaves the panel closed. Reaching the first stage gives a light haptic and the second a firmer one; swiping back undoes a stage. A quick flick opens the panel and never pins. Swiping right anywhere else on the list (headings, sub-agents, the space below) opens the panel with the finger. Pin is also on touch and hold and a VoiceOver action. This replaces the swipe that only pinned (Philip, 2026-12-11: opening the panel should be easier). It needs iOS 18; on iOS 17 the button and the left edge open the panel.
- **The surface.** Frosted glass, lightly tinted with the theme's paper, with a faint glow of its accent. One even tint covers the whole screen, edge to edge: an earlier sideways fade read as a vertical line (Philip, 2026-12-07). The screen underneath slides 64pt right, dims and blurs into soft colour (Philip, 2026-12-07: the colour of what is behind still shows, but nothing is readable or distracting); the blur follows the finger, and Reduce Motion drops it.
- **Icons** `[2026-12-07]`: colourful, never system symbols. Agents is the pixel Nekko, the desktop's mascot; Code is Gentleface's code glyph in purple (#9333ea); Files is Gentleface's folder glyph in amber; Library, Git, Connectors, Automations (two blocks joined by two lines since 2026-12-25, #5830), Models and the Settings cog are the desktop rail's own colour icons; Extras is four coloured dots in a diamond; Computers, This iPhone, Logs, Send feedback, Profile, Customization and Usage are Gentleface glyphs in colour; Search and New are the desktop's line glyphs. Connectors show each service's own logo. Sources in ASSETS.md.
- **Motion.** It follows the finger; letting go past halfway or flinging right opens it, flinging left closes it. It settles with a critically damped spring (0.42s open, 0.32s close, no overshoot), and the big rows arrive one after another, 14pt from the left. Code and Extras open as one section: it unrolls from under its head in the account row's spring (0.34s, no overshoot) while everything below moves down with it, and rolls back up the same way. Its rows do not fade or arrive one by one. Reduce Motion: a 0.15s fade only. Pressing a row scales it slightly and paints nothing behind it. `[2026-12-11, #4684]` A light haptic when it opens. Reduce Motion keeps only the fades.
- **Closing it.** A tap beside it, a swipe left, Escape (VoiceOver's two-finger scrub), or choosing anything in it. The screen underneath is hidden from VoiceOver while it is open.
- **Top:** Search (opens the chat list's search) and New chat, a plus as on the desktop.
- **Big rows**, the places you go most: **Agents** (back to the list, which is called Agents now, as on the desktop), **Automations** (`panel.automations`, right after Agents since 2026-12-25, #5802; it was under Code), **Library** (files, identifier `panel.library`), **Code** and **Extras** (called More until 2026-12-11). The rows inside Code and Extras are indented to their head's title, so they read as nested.
- **Code** opens in place and is remembered: **Git** (pull requests from the selected git provider, naming it), **Logs** and **Files** (`computer.files`, after Logs). The Expanded and Collapsed values stay. `[2026-12-07, #4387]`
- **Extras** opens in place and is remembered: **Computers** (with how many are online when there are several), **Models on this iPhone** (when the phone can run chats), **Connectors** (naming the connected git provider) and **Send feedback**. When bots ship they are called **Kitts** (like kittens): a big row with a basket of kittens for its icon, then the Kitts list with each one's state, then Agents (design v3, frame 6). Automations keeps its own row: Kitts do not replace it (2026-12-25). `[Kitts: planned, not built]`
- **Show chats from** is not in the panel: it is in the Agents page's filter menu, beside Group by and Sort by, with more than one place (moved 2026-12-07).
- **Agents:** the 10 most recently active chats from where the list shows, with our working and needs-you glyphs (the glyph column appears only while one shows). **Show more** adds the next 10 in place, until there are no more; the panel starts at 10 again each time it opens. A tap opens the chat.
- **Foot:** the account row (the Nekko Cloud email and plan, or Sign in) and the Settings gear. Tapping the account lifts it onto a raised surface and its rows (Profile, Customization, Usage and limits) grow up out of it, scaling from its edge, in one spring with no overshoot; tapping again folds them back in (Philip, 2026-12-07: not a slide in from the bottom of the screen).

### Library `[2026-12-07, #4388, iPhone built, checked by CI only]`

The panel's **Library** row (`panel.library`) opens the artifacts the account's computers synced through Nekko Cloud; the file browser moved to **Files** under Code. The contract is [Phones: Library lists your artifacts](phone-library.md); this is what the iPhone does.

- **Reading.** `CloudSync` reads the `library` collection: a file, a thumbnail-only file, or a tombstone. A record is kept only when it opens, is version 1, has a known kind and an absolute path, a thumbnail that is a bounded PNG or WebP data URL, and hashes back to the object id it was filed under. Anything else is ignored. Each file's bytes go to disk as its record is applied, in app-private storage left out of backups (`LibraryFileStore`); the index the page observes holds metadata only, and thumbnails are read from disk when a row appears.
- **When it is read.** Only while `account.features["library-cloud"]` is true. Turning it off, signing out, forgetting everything and removal from sync remove the files and the index. A phone that passed these records before this version, or while the feature was off, pulls again from the start once (`libraryBackfilled`).
- **The page** is `LibraryGate` (NekkoKit, unit tested) drawn by `LibraryScreen`: the list, or what Library needs. The list shows a thumbnail (or the kind's glyph), the title and one line (computer, chat, date), with a kind filter (only kinds present, hidden for one), search over title, chat and computer, pull to refresh and the hairline skeleton while the first sync runs. The needs page leads with Nekko Cloud (an illustration that plays once, three short reasons and the one action the account needs) and names a server of your own in every state, as a **Run your own server** row that opens the artifact server's readme.
- **Store rules.** United States storefront only: the trial line with the number `GET /v1/billing/plans` answers (the call is 404 while billing is off, which reads as no offer), else **See plans at nekkoagent.com**. Every other or unknown storefront: no offer, no price, no call to buy, and the Account screen's neutral link. No number of days or price is written in the app.
- **Opening a file** is full screen and read-only, with Share (the system share sheet, for the file): images in the chat's zoomable image view, Markdown and text documents in the chat's Markdown renderer, pages and designs in an isolated web view (a non-persistent store, no script handlers, no network through the preview's rule list, every navigation away cancelled), diagrams in the Mermaid view, data as monospaced text, anything else (office files, PDFs) in Quick Look, and a thumbnail-only file shows its thumbnail and says which computer has it.
- **Tests.** `LibraryTests` in the Protocol package (records, refusals, gate and store rules, viewer choice, sync, backfill, sign-out); `LibraryTests` UI tests over a Debug fixture (`-uiTestLibrary`) for the list, the kind filter, three viewers and the needs pages.

Checked by CI only (unit tests and the fixture UI tests on the CI simulator, Native iOS run 48032365163); not run on a device or by a person on a Mac. Not done on the iPhone:

- The 500 MB cap and fetching a file again on open (`GET /v1/sync/objects/library/<id>`) are left out: files stay until the record is deleted or the phone signs out.
- A design's versions are listed as separate rows; data opens as text, not a table; links inside an opened page do nothing, instead of asking first.
- Your own artifact server is explained, not read.

### Connecting a service

Connect on the Connectors page opens a sheet: the service's mark, **Connect GitHub** (or the service), one line on what it is for, then what it lets Nekko do, each with a check (for a git provider: pull requests, checks, prompts in one tap; for a task tool: your open tasks). Then only the fields it needs (address, email) and its token, one **Connect** button that waits for a token, and where to get the token. A refusal shows the service's own words above the button. The close button reads Cancel to VoiceOver. Storage and checks are unchanged ([connectors](iphone-connectors-and-pull-requests.md)).

## Acceptance criteria

- The panel opens from the button and from the left edge of the chat list, and closes by a tap beside it (SidePanelTests).
- Search, New chat, Agents, Automations, Library, Code, Extras, the account and Settings are in it, in that order; Code holds Git, Logs and Files, and Extras holds Computers (SidePanelTests).
- A short swipe right on a chat opens the panel and pins nothing; a long one pins it and leaves the panel closed; swiping left still archives and the list still scrolls (SidePanelTests). The haptics need a device: not yet felt on one.
- The menu button shows no name and no count, and keeps `chats.menu` and its label (SidePanelTests, ChatStatusTests).
- Library opens the synced artifacts, or says what it needs, naming Nekko Cloud and a server of your own, with no price or offer outside the United States storefront (LibraryTests).
- Git opens Pull requests and closes the panel; Search opens the chat list's search (SidePanelTests).
- The connect sheet lists what the service lets Nekko do and keeps Connect off until a token is typed (SidePanelTests).
- The accessibility identifiers the older menu had (`chats.menu`, `chats.menu.search`, `chats.menu.settings`, `chats.menu.account`, `computer.logs`, `computer.feedback`, `chats.menu.pullRequests`) stay on the same destinations.

## Privacy and security

Nothing new is read or sent. The panel shows chats, computers and the account the app already holds, and opens existing screens. Exit actions (sign out, disconnect, forget) stay on Profile and each computer's page.
