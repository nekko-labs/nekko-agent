---
title: "iPhone: the glass side panel (2026-12-07)"
area: phone
---

# iPhone: the glass side panel (2026-12-07)

`[Implemented 2026-12-07 on iPhone (#4273). Checked by SidePanelTests on an iOS simulator over the seeded chat list, in dark and light. Not yet tried on a device. Android: #4274]` Design: [v3](../../nekko-designs/iphone-glass-side-panel-design-v3.html) (current), [v2](../../nekko-designs/iphone-glass-side-panel-design-v2.html), [v1](../../nekko-designs/iphone-glass-side-panel-design.html).

## User intent

Philip asked (2026-12-07) for a seamless, faded-glass side panel with fluid motion, in place of the chat list's dropdown, reaching what the desktop has (the Git page, connectors, settings and the rest), with Bots to take Automations' place when they ship. Connecting a service on the phone should feel like a good phone setup sheet: what it lets Nekko do, then one Connect button.

## What the user sees

- **Opening it.** The chat list's leading button (only the three lines and the computers' state dot, with no name and no "N of N online" line; its accessibility label still names the state) `[2026-12-07, #4387]` opens the panel. So does a swipe from the left edge of the chat list (not on pushed screens, where that swipe is Back). On an open folding phone or iPad the same button opens it over the panes.
- **The surface.** Frosted glass, lightly tinted with the theme's paper, with a faint glow of its accent. One even tint covers the whole screen, edge to edge: an earlier sideways fade read as a vertical line (Philip, 2026-12-07). The screen underneath slides 64pt right, dims and blurs into soft colour (Philip, 2026-12-07: the colour of what is behind still shows, but nothing is readable or distracting); the blur follows the finger, and Reduce Motion drops it.
- **Icons** `[2026-12-07]`: colourful, never system symbols. Agents is the pixel Nekko, the desktop's mascot; Code is Gentleface's code glyph in purple (#9333ea); Files is Gentleface's folder glyph in amber; Library, Git, Connectors, Automations, Models and the Settings cog are the desktop rail's own colour icons; More is four coloured dots in a diamond; Computers, This iPhone, Logs, Send feedback, Profile, Customization and Usage are Gentleface glyphs in colour; Search and New are the desktop's line glyphs. Connectors show each service's own logo. Sources in ASSETS.md.
- **Motion.** It follows the finger; letting go past halfway or flinging right opens it, flinging left closes it. It settles with a critically damped spring (0.42s open, 0.32s close, no overshoot), and the big rows arrive one after another, 14pt from the left. Code and More grow open in place in the account row's spring (0.34s, no overshoot), clipped so rows never overlap what is below, and their rows arrive about 30 ms apart with a short fade and an 8pt slide; closing folds them back. Reduce Motion: a 0.15s fade only. `[2026-12-07, #4387]` A light haptic when it opens. Reduce Motion keeps only the fades.
- **Closing it.** A tap beside it, a swipe left, Escape (VoiceOver's two-finger scrub), or choosing anything in it. The screen underneath is hidden from VoiceOver while it is open.
- **Top:** Search (opens the chat list's search) and New chat, a plus as on the desktop.
- **Big rows**, the places you go most: **Agents** (back to the list, which is called Agents now, as on the desktop), **Library** (files, identifier `panel.library`), **Code** and **More**.
- **Code** opens in place and is remembered: **Git** (pull requests from the selected git provider, naming it), **Automations**, **Logs** and **Files** (`computer.files`, after Logs). The Expanded and Collapsed values stay. `[2026-12-07, #4387]`
- **More** opens in place and is remembered: **Computers** (with how many are online when there are several), **Models on this iPhone** (when the phone can run chats), **Connectors** (naming the connected git provider) and **Send feedback**. When bots ship they are called **Kitts** (like kittens): a big row with a basket of kittens for its icon, then the Kitts list with each one's state, then Agents; Automations leaves Code (design v3, frame 6). `[Kitts: planned, not built]`
- **Show chats from** is not in the panel: it is in the Agents page's filter menu, beside Group by and Sort by, with more than one place (moved 2026-12-07).
- **Agents:** the 10 most recently active chats from where the list shows, with our working and needs-you glyphs (the glyph column appears only while one shows). **Show more** adds the next 10 in place, until there are no more; the panel starts at 10 again each time it opens. A tap opens the chat.
- **Foot:** the account row (the Nekko Cloud email and plan, or Sign in) and the Settings gear. Tapping the account lifts it onto a raised surface and its rows (Profile, Customization, Usage and limits) grow up out of it, scaling from its edge, in one spring with no overshoot; tapping again folds them back in (Philip, 2026-12-07: not a slide in from the bottom of the screen).

### Connecting a service

Connect on the Connectors page opens a sheet: the service's mark, **Connect GitHub** (or the service), one line on what it is for, then what it lets Nekko do, each with a check (for a git provider: pull requests, checks, prompts in one tap; for a task tool: your open tasks). Then only the fields it needs (address, email) and its token, one **Connect** button that waits for a token, and where to get the token. A refusal shows the service's own words above the button. The close button reads Cancel to VoiceOver. Storage and checks are unchanged ([connectors](iphone-connectors-and-pull-requests.md)).

## Acceptance criteria

- The panel opens from the button and from the left edge of the chat list, and closes by a tap beside it (SidePanelTests).
- Search, New chat, Agents, Library, Code, More, the account and Settings are in it; Code holds Git, Automations, Logs and Files, and More holds Computers (SidePanelTests).
- The menu button shows no name and no count, and keeps `chats.menu` and its label (SidePanelTests, ChatStatusTests).
- Git opens Pull requests and closes the panel; Search opens the chat list's search (SidePanelTests).
- The connect sheet lists what the service lets Nekko do and keeps Connect off until a token is typed (SidePanelTests).
- The accessibility identifiers the older menu had (`chats.menu`, `chats.menu.search`, `chats.menu.settings`, `chats.menu.account`, `computer.logs`, `computer.feedback`, `chats.menu.pullRequests`) stay on the same destinations.

## Privacy and security

Nothing new is read or sent. The panel shows chats, computers and the account the app already holds, and opens existing screens. Exit actions (sign out, disconnect, forget) stay on Profile and each computer's page.
