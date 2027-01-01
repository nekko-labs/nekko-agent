---
title: "Phones: an offline computer shows as offline at once (2026-12-24)"
area: phone
---

# Phones: an offline computer shows as offline at once (2026-12-24)

`[implemented 2026-12-24: relay route unit-tested (vitest); iPhone NekkoProtocol unit-tested on Linux Swift 6.2; Android protocol unit-tested on the JVM; not tried on a device or against the deployed relay, which needs a manual Deploy cloud run (relay) before phones get the presence answer]`

## User intent

Philip opened a chat on his iPhone while his MacBook was offline, and it took about 15 seconds to sync. The phone was waiting for the Mac to answer instead of showing what it already had. The relay already knows which computers are connected, so the phone shouldn't have to find out by waiting: it should show the saved and synced chats at once, and connect when the relay says the computer is back.

## What the user sees

- A chat on an offline computer opens from its saved copy with *Computer offline* straight away, not after a wait. Reads fail at once with *Your computer is offline.*; prompts written meanwhile wait in the outbox as before.
- The computer's dot stays amber (offline) while the phone keeps checking. It no longer flips back to *connecting* (a *syncing* chat) every 15 seconds.
- When the computer comes back, the relay says so and the phone connects and re-reads the open chat by itself.

## How it works

- **The relay's word ends the wait.** The relay sends `agent-offline` when a phone joins a room whose computer isn't connected (and when it leaves). Where that word can be trusted (the hosted relay, a tailnet or loopback address, or any route after a welcome; never a plain LAN address before one), the phone treats offline as settled: calls stop waiting for the handshake (`handshakeTimeout`, 15 s) and fail at once. Redials stay offline until the relay says `agent-online` or the computer welcomes the phone.
- **Room presence while dialing direct addresses.** A pairing code can carry the computer's LAN and tailnet addresses before Nekko Cloud Relay. While the phone dials one of those, it asks the hosted relay `GET /room-presence?room=…` with the room credential (`relayAuth`, never the pairing secret) in a header. The relay answers one boolean. Offline: the phone shows offline at once and, if the direct socket hasn't opened, moves straight to the hosted relay to hear the computer come back, without waiting out the LAN and tailnet dials (4 s each). A direct socket that already opened is kept (the computer can be on the Wi-Fi with its internet down). Online, no answer, or a relay without the route: nothing changes.
- The skipped routes don't cool down: once the computer is back, the phone probes them and moves back up as before.

## Privacy and security

- `/room-presence` uses the same credential a phone joins the room with and says only whether the computer is connected: no device counts, routes or times. A held room with another key is 401, as the socket's close already says; a room the relay doesn't hold is offline.
- An offline answer only moves the phone to the hosted relay and changes what it shows. It can't stand in for the computer: every frame after the handshake is still sealed, and a forged `agent-online` only starts a handshake that needs the computer's pinned key.

## Acceptance

- With the computer asleep and the phone paired over Tailscale and Nekko Cloud Relay, opening a chat shows the saved copy and *offline* within a second.
- Waking the computer connects the phone without a tap, and the open chat refreshes.
- Unit tests: relay `/room-presence` (`apps/relay-server/src/relay.test.ts`); iPhone `RelayPresenceTests.swift` (`RelayClientTests`, `RoomPresenceTests`); Android protocol tests for the same cases.
