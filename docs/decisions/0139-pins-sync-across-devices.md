# 0139. Chat pins sync across devices

Date: 2026-12-02. Status: accepted. Issue: #3917. Amends [0112](0112-each-chat-belongs-to-the-computer-that-started-it.md).

## Context

Decision 0112 kept pinned, order and archived as each computer's own on a copy of another computer's chat (`KEPT_HERE`), and only a chat's home computer pushes its record. So a pin set anywhere but the home computer, including from a phone through that computer, never reached the other devices. Philip asked for pins to sync across devices.

## Decision

- **Each device pushes its own `pins` record.** Local id `pins-<deviceId>`, sealed like every record: `{ "v": 1, "deviceId", "pins": { "<chatId>": { "pinned", "at" } } }`. It lists every chat whose pin this device has a time for, pins and unpins alike. Only that device writes it, so nothing conflicts.
- **A chat records when its pin changed.** Setting `pinned` stamps `pinChangedAt`; that is the `at` the record carries. `updatedAt` can't serve: applying a pin bumps it.
- **Newest wins, per chat.** After a pull every device merges all pins records: the largest `at` wins, and on a tie the larger device id. The result is applied to this computer's own chats (saved, so the chat record goes up carrying the pin, which phones and older builds read) and to copies of other computers' chats (written in place, keeping their `updatedAt`, since only the home pushes them). Each device then republishes what it holds, so the records converge.
- **A newer copy doesn't undo a local pin.** When a newer copy of another computer's chat arrives before this device has pushed a pin it just set, the copy keeps the local pin when its `pinChangedAt` is later.
- **Order and archived stay per computer**, as 0112 has them.
- **Phones read the records.** The iPhone and Android merge the same way over the chats they pull. A phone still pins through the computer it is connected to.

## Alternatives not taken

- **Pins in the chat record.** Only the home computer pushes it, so a pin on any other device could never travel.
- **One shared pins record per account.** Every device would write it, needing a merge-and-retry loop on conflicts; per-device records need none, like `library` (0108) and `reach` (0128).
- **Keep pins per computer.** What 0112 did; Philip asked for the opposite.

## Consequences

- A chat pinned or unpinned on another device moves up the home computer's recent list, as a local pin does: saving the pin bumps `updatedAt`.
- Clocks decide close calls: two devices changing one chat's pin within a clock skew of each other may settle on either.
- A pin set before this change has no `pinChangedAt` and is in no pins record. On a copy of another computer's chat, the home computer's pin replaces it when a newer copy arrives; pinning or unpinning the chat again syncs it.
