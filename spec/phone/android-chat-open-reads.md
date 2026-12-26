---
title: "Android: fewer reads when a chat is open and re-read (2026-11-26)"
area: phone
---

# Android: fewer reads when a chat is open and re-read (#3415)

`[implemented; verified on Android 36.1 for a short final page]` From the phone apps performance audit, item 10. Matches the iPhone ([iphone-chat-open-reads.md](iphone-chat-open-reads.md), #3388).

## User intent

Opening a chat, and the chat catching up after a turn, should not make the computer send 300 messages and answer four or five more questions every time.

## Implemented

- A chat re-read (`ChatController.reload`) reads the runnable skills only when it is the first read of that screen, the connection came back, or no earlier read succeeded. The turn ending, a card answered and a setting change re-read the chat, its pending cards and its context (and its watches or sub-agents when it delegates), but not the skills, which none of those can change.

## Paged open

The [computer contract](../desktop/connected-computers.md#what-a-computer-may-do) is negotiated per connection. Only a welcome listing `session:page` enables it. Otherwise the chat still calls `session:get`, without probing an unsupported channel.

- Opening reads `session:page [id]` (about 40 messages, subject to the byte limit). Saved copies remain read-only until a live response arrives.
- Scrolling to the top or choosing **Load earlier messages** asks for `[id, firstMessageId, 40]`. A failed read offers a retry. The earlier page has to end at the current boundary.
- A turn refresh reads the newest page. Longer turns can request additional pages while fewer than 300 messages have arrived. Previously shown messages are kept only when the same id meets the new page at the same position. The offline copy saves the recent read rather than the entire scrollback.
- The first retained message replaces the loading button as the scroll anchor. One short final reply reserves the button height. Verify that the visible row stays in place as older messages arrive, including while streaming and on reconnect.

## Acceptance

- One open and four re-reads make one `skills:runnable` call; a reconnect, or an earlier failed read, reads them again (unit test).
