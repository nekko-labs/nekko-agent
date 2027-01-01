---
title: "Chats of a computer that is offline: read them, and carry them on (2026-12-16)"
area: desktop
---

# Chats of a computer that is offline (2026-12-16)

Issue: [#5097](https://github.com/nekko-labs/nekko-agent/issues/5097). Builds on [connected computers](connected-computers.md) and the phones' saved copies ([iPhone](../phone/native-ios-app.md), [Android](../phone/native-android-app.md)).

## Intent

Philip, 2026-12-16: "I can't see chats from machines that are offline [...] We should be able to see chats and even continue them from other devices if the original device is offline. When the device is offline, the user should be able to type, but we should show the current device in the dropdown with an alert color and say it's offline (either send a message and wait for it to come back online or send from another machine)." The iPhone app also crashed opening a chat of a switched-off computer.

A chat belongs to the computer that runs it. A computer being asleep or switched off should not hide its chats from the owner's other devices, nor stop them carrying one on.

## Reading the chat while its computer is away

`[implemented 2026-12-16 on the desktop; nekkod unit tests and the chat pane's jsdom test; not yet between two real computers]`

- Each desktop keeps a **saved copy** of the chats of the computers it is connected to: a chat is saved whenever it is read from its computer, and while the computer is online its 12 most recently changed chats are brought up to date in the background, one at a time and only when changed.
- Opening one of those chats while its computer is offline, connecting or unreachable shows the saved copy at once, under *Saved copy from 10:42. It updates when MacBook Pro is back.* When the computer answers again, the live chat replaces the copy in place.
- **A background copy is trimmed before it is sent** `[implemented 2026-12-24; unit-tested, not yet between two real computers]`. This computer asks for a copy to keep (`session:get [id, { copy: true }]`), and the computer that has the chat applies the limits below first, without reading the chat's photos from disk. So a copy costs at most about 4 MB to send, before encryption, instead of up to 30 MB. An older version ignores the request and sends the chat as before; it is trimmed here on arrival. Opening a chat is unchanged.
- A chat that can't be read for its copy is asked for twice, then not again until it changes `[implemented 2026-12-24; unit-tested]`.
- A chat with no saved copy says *This chat isn't saved on this computer yet. It shows here once MacBook Pro is back online.* instead of loading forever (#4861).
- **What is kept.** At most 30 chats and 30 MB per computer, the least recently saved or opened out first; a chat over 4 MB keeps its newest messages, and the note counts the rest (*3 earlier messages are only on MacBook Pro.*), including those past the newest 300, which that computer never sends with a chat. Photos and screenshots are never kept, only how many a message had. Never an incognito chat: one that turns incognito loses its copy. A chat deleted on its computer, or deleted from here, loses its copy.
- **Where.** In the profile's folder, beside what it already keeps of each computer: `computers/<id>/chats/`, an `index.json` and one file per chat. Forgetting the computer deletes them. A computer of this Nekko Cloud account keeps copies too; signing out of the account (or locking it), or the computer leaving the account, deletes them. A computer of an organization's fleet keeps none: its chats are someone else's.
- Nothing leaves the computer for this: the copies are what this computer already received over its own link.

## A chat synced through Nekko Cloud, while its computer is away

`[implemented 2026-12-16; unit-tested (syncedComputers.test.ts); not yet between two real computers]`

- With sync on, this computer also holds a synced copy of the other computer's chat (#3143). While that computer is online, the chat is listed and opened live, so a reply runs there. While it is offline or still connecting, the synced copy is listed and opened instead. It holds the whole transcript and offers **Continue here**. The live entry is hidden, so the chat is listed once either way.
- **A short drop changes nothing on screen** `[implemented 2026-12-24; unit-tested, not yet between two real computers]`. A link that was online and is redialling still counts as online for 10 seconds, so the list doesn't swap every row for its synced copy and back. A message sent meanwhile waits for the link. A computer the relay says is gone shows as offline at once.
- **Why this was broken (regression from #4107, 2026-12-04).** Once the desktop connected live to the account's other computers, a synced copy was hidden whenever the computer listed the chat live, and opening one jumped to the live chat. Neither check looked at whether the computer was online. A computer that went offline kept its chats listed live from memory, so they opened onto a transcript it could not send, while the synced copy that had it stayed hidden.

## Typing while its computer is away

`[planned: next PR of #5097]`

- The message box stays open while the chat's computer is offline. Its computer chip shows that computer in the alert colour, marked *Offline*.
- Sending offers two choices: **send when it's back** (the message waits on this computer and goes once that computer answers), or **send from another computer**, which carries the chat on there as a new chat with the saved transcript.

## Phones

`[planned: later PRs of #5097]`

- iPhone: opening a chat of a switched-off computer must not crash; it shows the saved copy or says it isn't saved yet, as Android does.
- iPhone and Android: next to the outbox's *send when it's back*, offer *send from another computer*.

## Not yet

- An account computer's chat list is not kept past a restart (its links are made again from the account), so after a restart an offline account computer lists no chats until it answers. Paired computers keep theirs.

## Continue here starts from this computer's defaults (#5848)

`[implemented 2026-12-25; daemon test with a synced copy, renderer unit tests; not yet between two real computers]`

User intent (Philip): pressing **Continue here** on the laptop, on a chat from the desktop, "needs to switch models to our default one and other defaults like workspace folder, configuration, etc."

- **Kept from the chat:** its title, the whole transcript, its kind (chat, image, ...), and what protects it: incognito, local only, cloud only, sync off, its privacy choices and **Read other chats** when it was off.
- **Taken from this computer, as any new chat:** the model and account, the starred folders and repositories (the first is the main one; with none starred, the last folder used here), the approval mode, the starred saved mode, effort, tools and connectors. The other computer's folder ids, accounts and saved modes mean nothing here. Before, they were copied, and the first message failed with *A Claude subscription chat needs a workspace folder to run in*.
- The same holds for a chat imported from another app. Forking a chat of this computer still copies its settings.
- The daemon does this in `session:fork` (`fork_here`), so a phone that starts from the copy gets it too.
