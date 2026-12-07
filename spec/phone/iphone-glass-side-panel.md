---
title: "iPhone: the glass side panel (2026-12-07)"
area: phone
---

# iPhone: the glass side panel (2026-12-07)

`[Implemented 2026-12-07 on iPhone (#4273). Checked by SidePanelTests on an iOS simulator over the seeded chat list, in dark and light. Not yet tried on a device. Android: #4274]` Design: [v2](../../nekko-designs/iphone-glass-side-panel-design-v2.html) (current), [v1](../../nekko-designs/iphone-glass-side-panel-design.html).

## User intent

Philip asked (2026-12-07) for a seamless, faded-glass side panel with fluid motion, in place of the chat list's dropdown, reaching what the desktop has (the Git page, connectors, settings and the rest), with Bots to take Automations' place when they ship. Connecting a service on the phone should feel like a good phone setup sheet: what it lets Nekko do, then one Connect button.

## What the user sees

- **Opening it.** The chat list's leading button (three lines, the computers' dot and name) opens the panel. So does a swipe from the left edge of the chat list (not on pushed screens, where that swipe is Back). On an open folding phone or iPad the same button opens it over the panes.
- **The surface.** Frosted glass, lightly tinted with the theme's paper, with a faint glow of its accent. It fades out to the right with no edge. The screen underneath slides 64pt right, dims and blurs into soft colour (Philip, 2026-12-07: the colour of what is behind still shows, but nothing is readable or distracting); the blur follows the finger, and Reduce Motion drops it.
- **Icons** `[2026-12-07]`: colourful, never system symbols. Chats is the Nekko head; Library, Git, Connectors, Automations, Models and the Settings cog are the desktop rail's own colour icons; More is four coloured dots; Computers, This iPhone, Logs, Send feedback, Profile, Customization and Usage are Gentleface glyphs in colour; Search and New are the desktop's line glyphs. Connectors show each service's own logo. Sources in ASSETS.md.
- **Motion.** It follows the finger; letting go past halfway or flinging right opens it, flinging left closes it. It settles with a critically damped spring (0.42s open, 0.32s close, no overshoot), and the big rows arrive one after another, 14pt from the left. A light haptic when it opens. Reduce Motion keeps only the fades.
- **Closing it.** A tap beside it, a swipe left, Escape (VoiceOver's two-finger scrub), or choosing anything in it. The screen underneath is hidden from VoiceOver while it is open.
- **Top:** Search (opens the chat list's search) and New chat, a plus as on the desktop.
- **Big rows**, the places you go most: **Chats** (back to the list), **Library** (files), **Git** (pull requests from the selected git provider), and **More**.
- **More** opens in place and is remembered: **Computers** (with how many are online when there are several), **Models on this iPhone** (when the phone can run chats), **Connectors** (naming the connected git provider), **Automations**, **Logs** and **Send feedback**. When bots ship they are called **Kitts** (like kittens): a big row with a basket of kittens for its icon, then the Kitts list with each one's state, then Chats; Automations leaves More (design v2, frame 4). `[Kitts: planned, not built]`
- **Show chats from**, only with more than one place: All computers, each computer with its dot (and its state in words unless it is online), and This iPhone. The chosen one has a check; choosing one closes the panel and shows the list.
- **Chats:** the 10 most recently active chats from where the list shows, with our working and needs-you glyphs (the glyph column appears only while one shows). **Show more** adds the next 10 in place, until there are no more; the panel starts at 10 again each time it opens. A tap opens the chat.
- **Foot:** the account row (the Nekko Cloud email and plan, or Sign in) opens Profile, Customization and Usage and limits in place; the gear opens Settings.

### Connecting a service

Connect on the Connectors page opens a sheet: the service's mark, **Connect GitHub** (or the service), one line on what it is for, then what it lets Nekko do, each with a check (for a git provider: pull requests, checks, prompts in one tap; for a task tool: your open tasks). Then only the fields it needs (address, email) and its token, one **Connect** button that waits for a token, and where to get the token. A refusal shows the service's own words above the button. The close button reads Cancel to VoiceOver. Storage and checks are unchanged ([connectors](iphone-connectors-and-pull-requests.md)).

## Acceptance criteria

- The panel opens from the button and from the left edge of the chat list, and closes by a tap beside it (SidePanelTests).
- Search, New chat, Chats, Library, Git, More, the account and Settings are in it; More holds Computers, Connectors, Automations and Logs (SidePanelTests).
- Git opens Pull requests and closes the panel; Search opens the chat list's search (SidePanelTests).
- The connect sheet lists what the service lets Nekko do and keeps Connect off until a token is typed (SidePanelTests).
- The accessibility identifiers the older menu had (`chats.menu`, `chats.menu.search`, `chats.menu.settings`, `chats.menu.account`, `computer.files`, `computer.logs`, `computer.feedback`, `chats.menu.pullRequests`) stay on the same destinations.

## Privacy and security

Nothing new is read or sent. The panel shows chats, computers and the account the app already holds, and opens existing screens. Exit actions (sign out, disconnect, forget) stay on Profile and each computer's page.
