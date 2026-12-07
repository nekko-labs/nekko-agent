---
title: "Android: the glass side panel (2026-12-07)"
area: phone
---

# Android: the glass side panel (2026-12-07)

`[Implemented 2026-12-07 on Android (#4274); follow-ups (#4387) implemented 2026-12-07: plain menu button, Code, Files, groups open with motion. Checked by SidePanelDeviceTest on an Android 16 emulator, dark and light; ChatListViewTest and ChatSearchMessagesDeviceTest pass through it. Not yet tried on a device or before Android 12]` Design: [v2](../../nekko-designs/android-glass-side-panel-design-v2.html) (current), [v1](../../nekko-designs/android-glass-side-panel-design.html). The iPhone's panel, which this follows, is [iphone-glass-side-panel.md](iphone-glass-side-panel.md) (#4273, decision 0150).

## User intent

Philip asked (2026-12-07) to extend the iPhone's glass side panel design to Android.

## What the user sees

The same panel as the iPhone, with the same rows, order, words and colourful icons: Search and New (a plus) at the top; Chats, Library, Code and More; Code (a purple code glyph) holding Git, Automations, Logs and Files; More holding Computers, Models on this phone (while the phone runs chats), Connectors and Send feedback; Code and More each remembered open or closed; Show chats from with more than one place; Chats, 10 then Show more; and the account (Profile, Customization, Usage and limits) beside Settings. Kitts take a big row before Chats when they ship.

Where Android differs:

- **Opening it.** The top-left button opens it. It shows three lines and the computers' dot, nothing else (Philip, 2026-12-07: no name, no "N of N online"). Its label for TalkBack still says the name, the state and how many computers are online. It never opens from the left edge, which is Android's system Back gesture.
- **Closing it.** Back closes it; on Android 14 and later the panel follows the back gesture before letting go (predictive back). A drag left on the panel and a tap beside it close it too.
- **Chats and Agents.** The iPhone calls its chat list Agents. Android's list is still called Chats, so the first big row says Chats. Renaming it is a separate decision.
- **Files.** Files, under Code, opens the computer's file browser. Library is still that browser until the Library page lands (see Library below); then Library lists synced artifacts and Files stays here.
- **Motion in the groups** `[2026-12-07]`. Code and More grow open in place and their rows arrive one after another, about 30 ms apart, each with a short fade and an 8dp slide; closing folds them back. One spring with no overshoot, and the group is clipped while it grows. With animations removed in system settings the groups only fade. Their Expanded and Collapsed state descriptions are kept.
- **The glass.** Android 12 and later blur the chat list behind into soft colour (RenderEffect). Before Android 12 there is no blur: the glass is nearly opaque paper, still fading out to the right.
- **New chat.** The floating New chat button fades out as the panel opens, so it never blurs into a bright blob; New is the panel's plus.
- **The safety exits** (sign out, disconnect) leave the chat list's menu, as on the iPhone. They stay on the connection row's ⋮ and in Settings → This computer.
- **Icons** are vector drawables of the same marks (`res/drawable/panel_*.xml`, ASSETS.md).

## Acceptance criteria

- The button opens the panel with Search, New, Chats, Library, Code, More, the account and Settings (SidePanelDeviceTest).
- The button shows no name and no online count, and its label still says the state (ListsAndControlsTest, SidePanelEvidenceTest).
- Code opens in place, is kept on this phone, and holds Git (`chats.menu.pullRequests`), Automations, Logs and Files (`computer.files`, opens the file browser); More no longer holds Automations or Logs (SidePanelDeviceTest).
- Code and More grow open with staggered rows (recorded on an emulator; not asserted by a test).
- More opens in place and is kept on this phone; the account opens its three rows; Connectors opens its route and closes the panel (SidePanelDeviceTest).
- Back closes it, and so does a tap beside it (SidePanelDeviceTest).
- Chats lists 10, then Show more lists the rest (SidePanelDeviceTest).
- The old menu's test tags (`chats.menu`, `chats.menu.search`, `chats.menu.pullRequests`, `chats.from.*`) stay on the same actions. The big Library row is `panel.library`.

## Privacy and security

Nothing new is read or sent. The panel shows chats, places and the account the app already holds, and opens existing screens.
