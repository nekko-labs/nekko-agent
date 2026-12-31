---
title: "iPhone + menu: larger rows, Mode at the bottom, and Files"
area: phone
---

# iPhone + menu: larger rows, Mode at the bottom, and Files (2026-12-09)

**Status `[implemented 2026-12-09; iPhone built and UI-tested in the simulator; a real file sent to a paired computer from the iPhone is not yet verified; Android keeps the old menu]`.**

> **2026-12-22:** on iPhone the Mode row left this menu for the mode chip beside + ([#5417](https://github.com/nekko-labs/nekko-agent/issues/5417), [spec](phone-composer-matches-the-desktop.md)).

> **2026-12-29:** Photos became **Photos and videos** ([#6089](https://github.com/nekko-labs/nekko-agent/issues/6089)). See [Videos](#videos).

Philip asked (2026-12-09), looking at New chat's + menu on his iPhone: use larger, richer items; move Agent / Photo / Video into a Mode row with a submenu, with a nice Apple animation, at the bottom; and support file attachments. Design: [composer-add-menu-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/composer-add-menu-design.html). This reorders the + menu in [phone composer panel and create menu](phone-composer-panel-and-create-menu.md).

## The menu

+ opens one floating surface of large rows (56 pt), each a symbol, a title and a faint second line. What to attach comes first, the chat's own tools next, and the kind of chat last:

| Row | New chat | In a chat |
| --- | --- | --- |
| Photos and videos | From your library | From your library. **Photos** where files can't go: a Voice or Photo chat (**Photos to edit** there), a saved chat, a chat on this iPhone |
| Files | Any file up to 50 MB | Same; not in an image chat or a saved chat |
| Paste image | Only when the clipboard holds one | Same |
| Add repository, Terminal | | When they apply, as before |
| Saved prompts, Skills | | Rows that open in place into the list |
| **Mode** (New chat) / **New chat** (in a chat) | Opens in place into Agent, Photo, Video; the current one has a check | Opens into Agent, Photo, Video, each starting a new chat |

Rows that don't apply are gone, not greyed. A row that opens in place turns its chevron down and its rows fade in under it (0.26 s, no overshoot; Reduce Motion keeps the fade). Tapping + puts the keyboard away first, as Messages does, so the menu has room: in New chat it opens below the +, in a chat above it.

## Files

A picked file goes to the computer over `attachment:upload`, the channel Android already uses for video clips (#2777): 3 MB pieces in order, at most 50 MB, at most 256 files a chat. The computer puts it in the chat's attachments folder and attaches it, so the next message reads it as the desktop's attached files are read. No new phone permission: the phone names a chat and a file name, never a path.

- **In a chat:** the file starts at once. Its chip shows name and size, a bar while it goes, or why it failed with **Try again**. Send waits while one is going. Files alone send "Attached *name*". A file that arrived can't be taken back from the phone (detaching is a desktop call), so its chip has no remove button.
- **New chat:** files wait on the phone (a copy, since the picker's access ends) and go right after the chat is created, before the first message. If one fails, the first message is not sent: it waits in the chat's box with why.
- Files never wait in the outbox: offline, the phone says to reconnect.
- Not offered in an image chat or a chat running on this iPhone.

## Videos

`[implemented 2026-12-29, [#6089](https://github.com/nekko-labs/nekko-agent/issues/6089); picked and shown in New chat in the simulator; a real video from an iPhone to a paired computer is not yet verified]`

Philip (2026-12-29) wanted to show a recording of the app and "noticed I can't add videos to the chat". The library picker takes photos and videos together, four at most. A video goes as a file does: up to 50 MB, a chip with its name and size, sent to the computer in pieces. A photo still goes in the message. A Live Photo counts as a photo. Picking only videos leaves the photos already in the box alone.

New chat's open composer on the phone shows the files and videos waiting with the message, and why one was left out. Until this change it kept them but showed nothing, so a picked file looked lost.

Not built: making a video over 50 MB smaller on the phone. It is refused with why.

## Acceptance

- New chat's +: Photos, Files, (Paste image), then Mode; Mode opens into the three kinds with the current one checked (`ComposerEvidenceTests`).
- A chat's +: Photos, Files, the chat's tools, then New chat opening into the three kinds.
- A video picked in New chat shows as a chip above the message, beside a photo already there (`NewChatVideoTests`, run by hand: it needs a video in the simulator's library).
- `FileTrayTests`: pieces go in order with one upload id and the right offsets and total; the computer's refusal keeps the file to try again; empty files are left out with why.

## Android

Android still has the old order and no Files row ([#4540](https://github.com/nekko-labs/nekko-agent/issues/4540)); gap row in [ios-and-android-stay-in-step](ios-and-android-stay-in-step.md).
