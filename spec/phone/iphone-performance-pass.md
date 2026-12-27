---
title: "iPhone performance pass: photo thumbnails, quieter refreshes, off-main writes (2026-11-26)"
area: phone
---

# iPhone performance pass (2026-11-26)

`[implemented per section below; unit-tested in NekkoKit; not profiled on a device]` From the phone apps performance audit (`reports/2026-11-26-phone-apps-performance.md`). No screen changes: this is how the iPhone spends its main thread and its reads.

## User intent

Scrolling a chat, streaming a reply and opening a chat should not hitch, and the phone should not ask the computer for things it already has.

## Prompt photo thumbnails (#3383)

- The small copies of a prompt's photos (`PhotoStrip`) are decoded with ImageIO thumbnailing (longest side 240 px, orientation applied) on a background task, never in a view's `body`.
- Decoded thumbnails are kept in `PhotoThumbnails.shared` (`NekkoKit`), a bounded `NSCache`: 200 images or 24 MB. A photo that cannot be shown (withheld by the computer, unreadable) is remembered too, so it is not decoded again. A row scrolling back into view reads the cache; until a decode finishes the strip shows a plain tile of the same size.
- The message box's and the on-this-iPhone chat's photo previews use the same cache.
- Android already did this (`PromptPhotos.kt`: off the main thread, downsampled, 16 MB LRU).

## Returning to Agents from a running chat (#5957)

Back should leave the agent running and the list ready for the next tap, including New chat. Each render uses one current set of summaries and activity for all visible computers and this iPhone. Rows, group headings, search results and the Needs you section share it. Grouping by status already includes Needs you, and search does not add a second list. Nothing is sent to another device for this. Since #5956 (next section) the answers are also kept between renders until something in them changes. Android already shares the list activity. Implemented on iPhone; end-to-end tap latency on a physical phone remains unverified.

## Agents and New chat with thousands of chats (#5956)

`[implemented 2026-12-27; unit-tested and measured in NekkoKit on a Mac, run in a simulator over 4,500 synthetic chats; not measured on a physical iPhone]` Philip reported (2026-12-27) a wait before New chat opened, pauses of about two seconds while typing, and a slow effort slider.

- Opening New chat, typing in it and moving the effort do not take longer because the paired computers hold many chats. Agents stays under the open composer, so what it does on a change counts too.
- What every computer lists together (the chats, what runs or needs you, which computer has a chat) is worked out once per change, however many rows ask (`FleetMemo`). A change on any computer still shows at once.
- Agents' groups, and each provider's list in the model picker, are made again only when something in them changed (`LastAnswer`).
- The pause-in-typing save of drafts, photos included, is encoded and written on a background queue. Attaching a photo, clearing a draft and leaving the app still save before going on, and every later read or write waits for the ones before it.
- Android already builds its combined list once per change.
