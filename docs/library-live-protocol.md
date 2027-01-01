# Live editing protocol (v1)

How apps edit one shared Library file together ([#2751](https://github.com/nekko-labs/nekko-agent/issues/2751)). This is the contract between Nekko Cloud and every app. What people see is in the [Library spec](../spec/platform/library-on-nekko-cloud.md#multiplayer-2751).

| Part | Where |
| --- | --- |
| Room on Nekko Cloud | `apps/nekko-agent-api/src/share-live.ts` |
| Client for the desktop app and the web page | `packages/shared/src/live-share.ts` |
| The desktop editor: room, disk and stored versions | `apps/desktop/src/renderer/liveFile.ts` |
| The web page, watching only | `apps/website/live.js`, with the client bundled by `scripts/build-live-share.mjs` |
| Protocol tests (both together) | `apps/nekko-agent-api/src/share-live.test.ts` |
| Android: the text, the client, and the open file | `apps/android/protocol/src/main/kotlin/com/nekko/protocol/LiveText.kt`, `LiveShare.kt`, `LiveFile.kt` |
| iPhone: the text, the client, the open file, and its page | `apps/ios/Protocol/Sources/NekkoKit/LiveText.swift`, `LiveShare.swift`, `LiveFile.swift`, `LiveEditing.swift` |
| Test vector for other apps | `scripts/fixtures/live-share-v1-vector.json` |
| Text vectors: typing by several people at once, made by Yjs, and the same made by each phone | `scripts/fixtures/live-text-vectors.json` (written by `scripts/live-text-vectors.mjs`), `scripts/fixtures/live-text-android.json`, `scripts/fixtures/live-text-ios.json` |

It is behind the `library-multiplayer` switch, off by default. While it is off for the share's **owner**, no answer mentions live editing and `POST /v1/s/:id/live` answers 404.

## Who can read what

- The service passes on sealed frames. It never has the key, so it can't read the text, an edit or a cursor's place.
- The service does see who is connected, their role, when they send, how big each frame is, and which kind of frame it is.
- **The service decides who may write.** Everyone who can open the file holds the same key, so the key can't tell a viewer from an editor. A viewer's frames are refused by the service.
- A dishonest service could hold back or replay sealed frames, or let a viewer write. It could not read them or make up its own.

## Joining

An answer from `GET /v1/s/:id` (or the owner's `GET /v1/shares/:id`) has `live: true` when this file can be edited together. An app that has not just read the file can ask with step 1 instead: 404 means it is off.

1. `POST /v1/s/:id/live` with `Authorization: Bearer <account token or visitor token>` and optionally `{"view": true, "resume": {"epoch", "seq"}}`. `view` asks to only watch.
2. The answer is `201 {ticket, url, protocol, role}`. The ticket works once, for 60 seconds.
3. Open a WebSocket to `url` with two subprotocols, in this order: `nekko-live.v1`, `ticket.<ticket>`. The ticket is never put in the URL.

| Answer | Meaning | Do |
| --- | --- | --- |
| 401 | Not signed in | Stop |
| 403 | Not allowed to open the file | Stop |
| 404 | Off, or no such file | Stop, and use ordinary saving |
| 410 | No longer shared | Stop |
| 503 | Busy | Try again later |

A visitor token (`visitor_...`) always joins as a viewer.

## Messages

Every message is JSON text. `data` is a sealed frame in base64url without padding. `id` is a number the sender picks, so it can match the answer.

From the service:

| Message | Meaning |
| --- | --- |
| `{t:"welcome", me, epoch, role, revision, seq, resumed, keeper, peers}` | First. `epoch` names this room's log. `revision` is the stored version. |
| `{t:"update", seq, from, data}` | A change to the text. Also how the log is replayed after `welcome`. |
| `{t:"ready", seq}` | The replay is over. `seq: 0` means the room is empty. |
| `{t:"cursor", from, data}` | Where an editor is. |
| `{t:"peers", keeper, peers:[{id, person, name, role}]}` | Everyone here, whenever that changes. `person` is the same on all of one person's connections. Names come from the service, never from an app. |
| `{t:"ack", id, seq}` | Your frame is in the log. |
| `{t:"refused", error, id?}` | Your frame was not taken: `view-only`, `seeded`, `not-seeded`, `too-large`, `full` or `stale`. |
| `{t:"role", role}` | Your role changed. |
| `{t:"compact"}` | Send a `snapshot`. |
| `{t:"saved", revision, live}` | A new version is stored. `live` is true when it came from this room. |
| `{t:"ping"}` | Sent every 25 seconds. Treat 60 seconds of silence as a lost connection. |

From an app. Only editors may send these:

| Message | Meaning |
| --- | --- |
| `{t:"seed", id, data}` | The whole text, for an empty room. The first one wins. |
| `{t:"update", id, data}` | A change. |
| `{t:"cursor", data}` | Your selection. Not kept in the log. |
| `{t:"snapshot", id, upto, data}` | The whole text including everything up to `upto`, replacing that part of the log. |

Anyone may send `{t:"pong"}`. The service also uses WebSocket pings; answering those is what keeps a connection alive.

Close codes: `4400` bad message, `4401` ticket or sign-in, `4403` no access, `4404` off, `4410` no longer shared, `4429` too fast, `1013` busy. Try again after `4401` (with a new ticket), `4429`, `1013` or any other close. Stop after the rest.

## Sealing

- **Key**: HKDF-SHA256 over the 32-byte key from the link, salt = the share id as text, info = `nekko-live-v1`, giving 32 bytes for AES-256-GCM.
- **Frame**: 12-byte random nonce, then the ciphertext with its 16-byte tag.
- **Associated data**: `nekko-live-v1:<kind>:<share id>:<epoch>`. The kind is `cursor` for cursors and `doc` for everything else. A frame can't be passed off as another kind, or moved to another file or room.
- **Inside a `doc` frame**: 16 bytes of lineage, then a Yjs update (v1 encoding).
- **Inside a `cursor` frame**: `{"a", "h"}`, the anchor and head as Yjs relative positions in base64url.

Skip a frame that doesn't open or apply, and carry on.

## The text

- One Yjs document with one `Y.Text` named `text`. No formatting or embeds.
- Line endings are `\n` in the room. Each app writes its own file back with the endings that file had.
- **Positions count UTF-16 units.** With `yrs`, set `OffsetKind::Utf16`.

**Lineage** is 16 random bytes made with a new Yjs document. Two documents made separately from the same text share no history, and merging them would double the text. So:

- The first `doc` frame's lineage is the room's. Ignore frames with any other.
- If the room's lineage is yours, apply the frames to your document.
- If it isn't, start a new document from the room. Put back what you had typed and not sent with a three-way merge by line.

## Reconnecting

- Keep every update until its `ack`. Send it again after a reconnect: applying one twice changes nothing.
- Send `resume` with the last `epoch` and `seq`. With `resumed: true`, only what you missed follows. Otherwise the whole log follows.
- When the whole log followed and it lacks something you have, send the difference.
- A new `epoch` means the service restarted or the room was empty for 10 minutes. If `ready` says `seq: 0`, an editor seeds it with the document they already have, keeping its lineage.
- If your seed is refused as `seeded`, someone else's arrived first and is already on its way to you. Treat it like any room you join.

## Saving

The room is not storage. The **keeper**, the editor who has been there longest, saves for everyone with the ordinary `PUT /v1/shares/:id`, adding `"live": "<epoch>"`. The others don't save to Nekko Cloud while connected. If a `saved` message has `live: false`, someone saved from outside the room: the keeper reads that version and merges it in.

The desktop keeper saves 10 seconds after the last change, at most a minute after the first unsaved one, when someone presses Save, and when it leaves. If a newer version is there, it merges that in by line and saves again.

## What each app does the same way

- **Before joining**, send what is unsent and take in the newest stored version. Pause ordinary saving to Nekko Cloud until you leave.
- **Colours** are not on the wire. Sort the different `person` values of everyone here, yourself included, and use the place in that list.
- **Names** come only from `peers`. A caret's name fades about 2.6 seconds after that person last moved.
- **A key can land on older text** than the room has. Move the change to where it belongs in the newer text; never replace the whole text.
- **Changes never split a character** made of two UTF-16 units.
- **No room for 60 seconds:** leave, and go back to ordinary saving.
- **Losing Can edit** when every change has its `ack`: nothing is left to send, so don't say it is unsent.

## When access changes

The service reads everyone's access again:

- before answering the owner's change to people, general access or sharing;
- every 15 seconds, for anything changed elsewhere: sign-out, plan, the switch, membership in an org.

Someone who lost access is disconnected. An editor who became a viewer gets `role`, and their next frame is refused. If the check can't be made three times in a row, the connection closes.

## Limits

| Limit | Value |
| --- | --- |
| People in one room | 32 |
| Connections on the service | 200 |
| One text frame | 2 MB of base64url |
| One cursor frame | 1 KB |
| One room's log | 6 MB |
| All logs | 48 MB |
| Messages | 50 a second, 120 at once |

Send typing in batches of about 40 ms, and cursors at most every 60 ms.

Rooms live in one process's memory. When Nekko Cloud runs on two machines, only the leader serves rooms (`src/leader.ts`); if it stops, clients reconnect and the other machine opens the room again from the database. Serving rooms from both at once needs shared rooms first.
