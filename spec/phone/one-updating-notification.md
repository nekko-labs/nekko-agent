---
title: One updating notification for finished chats
area: phone
---

# One updating notification for finished chats

`[implemented 2026-12-31; computer, relay, NekkoKit and Android unit tested, the Android notification checked on an emulator; the relay is not deployed and no real push has been seen on an iPhone]`

Design: [phone-notifications-and-live-card-design-v2.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-notifications-and-live-card-design-v2.html), Part 1 (option A). Reasons and the parts still to come: [the design report](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/phone-notifications-and-voice-design-2026-12-27.md).

## User intent

An evening of work left a pile of "Your task finished" on the Lock Screen, none saying which chat, and an approval would have landed in the same pile. Finished work never makes a pile, and anything that needs a person is impossible to miss.

## What the phone shows

| What happened | Notification | Phone |
| --- | --- | --- |
| A chat finished, others still work | The one entry updates: "7 chats finished, 1 stopped with an error" | Silent |
| A chat stopped with an error | The one entry updates | Lights up, no sound |
| Nothing has worked or waited for 60 seconds | The one entry: "All done. 7 chats finished, 1 stopped with an error" | Lights up, with sound |
| An approval or a question | The computer's one needs-you notification, which counts the chats and automations that wait ([details](mobile-attention-notifications.md)) | Lights up, with sound |

- It counts chats, not runs: a chat that finishes three times is one, as it last ended.
- Each paired computer has its own entry.
- Opening the app clears the entry and starts the count again.
- With several chats a tap opens the chat list. A notification the phone made itself names the chat, and opens it, while there is only one.
- **Finished replies** and **Failed replies** in Settings keep their meaning: only the kinds that are on are counted.

## What never counts

- Sub-agents, scheduled tasks and training runs: the chats the phone's own list leaves out.
- A chat that still watches something (a pull request, a background job), until it stops watching. If the watch wakes it, that run says how it ended.
- A chat already on its next message.

Nor do chats another program started through the API server. Approvals and questions are told for every chat the phone lists, including a sub-agent's.

## How it works

- **Computer** (`crates/nekko-remote/src/finishes.rs`): a finish waits for the chat list, which says whether the chat is listed and still watching. If the list has not come in 5 seconds, or lacks the chat, the notification goes out anyway.
- **Relay** (`apps/relay-server`): counts opaque chat tags per phone since it last connected (at most 4,096), and sends every update with one `apns-collapse-id` per room, a hash of the room code. The words are the relay's own, from counts only: it never learns a chat's name.
- **iPhone**: its own notifications use the same id (`E2E.finishedId`), so a local one and a pushed one replace each other.
- **Android** has no push: its local notifications share one tag, and only the first makes a sound until it is dismissed or the app is opened. It has no "All done".

**Old and new together.** The relay tells each computer `{ type:'relay', features:['idle'] }`. Only then does the computer mark its finishes `quiet` and send `{ type:'notify', kind:'idle' }`. An older computer's finishes still share one entry, with a sound each time; an older relay keeps sending one per run. Installed iPhone apps get the single entry without an update; clearing it on open needs the new app.

A relay restart starts the count again.

## With the card

While a Live Activity card is up on the iPhone, a quiet finish only updates the card: [one headline](live-card-status-dashboard.md).

## Not built yet

The card's microphone: Part 5 of the design report. Siri and the Side button: [native iOS](native-ios-app.md).
