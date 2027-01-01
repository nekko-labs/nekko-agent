---
title: "iPhone: fewer reads when a chat is open and re-read (2026-11-26)"
area: phone
---

# iPhone: fewer reads when a chat is open and re-read (#3388)

`[implemented; device scrolling unverified]` From the phone apps performance audit, item 10.

## User intent

Opening a chat, and the chat catching up after a turn, should not make the computer send 300 messages and answer four or five more questions every time.

## Implemented

- A chat re-read reads the runnable skills only when it is the first read of that screen, the connection came back, or no earlier read succeeded. The turn ending, a card answered and a setting change re-read the chat, its pending cards and its context (and its watches or sub-agents when it delegates), but not the skills, which none of those can change.

## Paged open

The [computer contract](../desktop/connected-computers.md#what-a-computer-may-do) is negotiated per connection. Only a welcome listing `session:page` enables it. Otherwise the chat still calls `session:get`, without probing an unsupported channel.

- Opening reads `session:page [id]` (about 40 messages, subject to the byte limit). Saved copies remain read-only until a live response arrives.
- Older messages load by themselves while scrolling back (when the button comes on screen), or with **Load earlier messages** `[2026-12-31 (#6223); simulator-tested, not on a physical phone]`:
  - One load asks for `[id, firstMessageId, 100]` and reads on until five more prompts are in, the chat starts, or it has read four times. A turn's tool steps are messages too and fold to a line, so one page alone can add nothing to read. The computer sends fewer at a time when messages are large.
  - Loading goes on while the reader is still at the top afterwards.
  - The reader's place is held by the first message drawn as itself. A steps line or a group of calls changes when earlier steps join it, so it cannot hold the place.
  - A failed read keeps what did arrive and offers a retry. A re-read of the chat meanwhile (a turn saving its steps) does not lose the load.
  - An earlier page has to end at the current boundary.
- A turn refresh reads the newest page. Longer turns can request additional pages while fewer than 300 messages have arrived. Previously shown messages are kept only when the same id meets the new page at the same position. The offline copy saves the recent read rather than the entire scrollback.
- Verify on device that the visible row stays in place as older messages arrive, including while streaming and on reconnect.
