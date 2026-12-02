# 0138 - Chat pins sync across all devices

**Date:** 2026-12-02
**Status:** Accepted
**Amends:** [0112](0112-each-chat-belongs-to-the-computer-that-started-it.md)

## Context

Decision 0112 made pin, order and archive per-computer: `KEPT_HERE` in
`crates/nekko-cloud/src/records.rs` preserves them from the local copy when a
newer foreign copy arrives, and only the home computer pushes a chat record, so
a pin set on any computer could never reach other devices.

Philip asked to sync pins across devices so the same chats are pinned on every
computer and phone.

## Decision

Pins sync via a **per-device pins record** in the `pins` collection. Each
computer holds its own sealed record (local id `pins-<deviceId>`) carrying the
pin state it knows for every chat:

```json
{ "v": 1, "deviceId": "<id>", "pins": { "<chatId>": { "pinned": true, "at": 1748000000000.0 } } }
```

**Merge.** On each pull, every device's pins record is merged last-writer-wins
per chat id: the entry with the largest `at` wins; when two entries share the
same `at` the lexicographically larger `deviceId` wins as a deterministic
tiebreak.

**Apply.** The merged result is applied to local chat files after each pull:
- Own chats: via `apply_synced_pin` / `apply_synced_pin` (bumps `updatedAt` so
  the chat record is pushed, keeping phones and pre-pins-record builds in step).
- Foreign copies: via `put_synced` (preserves `updatedAt`; the home computer
  owns the record).
- Tombstoned chats are pruned from the pins record at apply time.

**`pinChangedAt`.** A new `pinChangedAt` field on chat files records when
`set_options` last changed `pinned`; it is used as the `at` timestamp in the
pins record so LWW ordering survives a later apply on another device.

**Key rotation.** Pins records are re-sealed like other per-device records when
the epoch advances.

**`KEPT_HERE` narrowed.** `"pinned"` is removed from `KEPT_HERE`; `"order"` and
`"archivedAt"` stay per-computer.

**Phones.** The `pins` collection is handled in iOS `CloudSync.swift` and
Android `CloudSync.kt`: each device stores other devices' pins JSON in
`state.devicePins`, and after each pull `applyMergedPins` applies the LWW
result. Phone pins writes still go through the owning computer via
`store.setPinned`.

## Reasons

1. **Per-device record, not a shared record.** Only the owning device writes its
   pins record; there is no conflict to resolve server-side, matching the design
   of `library` (0108) and `reach` (0128) records.
2. **LWW per chat id keeps pins independent.** Pinning on computer A and
   unpinning on computer B settle to whichever happened last, without merging
   whole records.
3. **`pinChangedAt` separates the pin timestamp from `updatedAt`.** Using
   `updatedAt` as `at` would corrupt LWW ordering when a home computer bumps
   `updatedAt` after applying a merged pin.
4. **Own chats bump `updatedAt`.** Phones and older builds that only read chat
   records see the merged pin without needing to understand the `pins`
   collection.

## Alternatives considered

- **Store pins in the chat record itself.** Only the home computer pushes a
  chat record, so a pin on a foreign copy could never reach other devices.
- **Shared pins record per account.** Requires conflict resolution on the server
  or a push-and-merge loop; the per-device pattern avoids both.
- **Keep pins per-computer.** The original design; superseded by this decision.
