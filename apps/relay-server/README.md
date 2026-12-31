# relay-server (Relay)

The server behind **Relay**, part of Nekko Cloud (Fly app `nekko-agent-relay`).
Permissions and user auth for it are Nekko Cloud's, served by
[`apps/nekko-agent-api`](../nekko-agent-api) through `NEKKO_RELAY_AUTHZ_URL`.

A dumb, end-to-end-encrypted pipe that pairs remote devices (your phone) with a
local agent (your desktop) by room code, so a phone can drive your local model
with no inbound ports. The relay never sees conversation content, only the
routing envelope and content-free control frames.

v2 protocol: each device connection gets a `cid`; the relay tags device→agent
frames (`{type:'c', cid, data}`) and the agent unicasts back (`{type:'d', cid,
data}`), so no device ever receives another's traffic. The agent can `kick` a
cid (revocation). Device auth itself is end-to-end (the HELLO handshake rides
the ciphertext); the relay just enforces the room key, frame-size caps, a
per-connection rate limit, 600 connections a minute per address, and client/room limits. Full user-facing guide,
including self-hosting (Docker / Compose / Coolify / Fly): [docs/REMOTE.md](../../docs/REMOTE.md).

```bash
npm run build -w @nekko-agent/relay-server
npm run start -w @nekko-agent/relay-server      # ws://0.0.0.0:4400/relay

# or the container (build from the repo root)
docker build -f apps/relay-server/Dockerfile -t nekko-agent-relay .
docker run -p 4400:4400 nekko-agent-relay
```

Env: `NEKKO_RELAY_PORT` (4400), `NEKKO_RELAY_HOST` (0.0.0.0),
`NEKKO_RELAY_AUTHZ_URL` (optional: gate agent enrollment on a Nekko Cloud
account for managed hosting; agents then connect with `&access=<bearer>` and the
relay POSTs it to this URL, expecting `{ok:true}`),
`NEKKO_RELAY_TICKET_KEY` (Nekko Cloud Relay, decision 0116: the Cloud API's Ed25519
public key, 32 bytes base64url; the API README shows how to make the pair. Agents then present
`access=nkr1.…` tickets the relay checks itself, renew them with
`{type:'access'}`, and the account channel opens on `/account`),
`NEKKO_RELAY_PRESENCE_SECRET` (optional: turns on the internal `GET /presence`
below; unset, that route is 404).

**Liveness.** Every room socket and `/account` socket is pinged every 25 s.
One that sends nothing (no pong, no frame) for 55 s is terminated, within 60 s
at worst, so a sleeping laptop or a dropped network goes offline as on a clean
close: `agent-offline` to the room's phones, presence `online:false` to the
account's other devices. Browsers, `URLSession`, OkHttp and tungstenite answer
pings by themselves, so no client needs a change. Tests shorten the timings with
`buildRelay({ liveness: { pingMs, deadlineMs } })`.

**Room presence** (for paired phones): `GET /room-presence?room=<room>` with
`x-nekko-room-key: <relayAuth>` (the same room credential a client joins with,
in a header so it stays out of access logs) answers `{"online": true|false}`:
whether the room's computer is connected now. A room the relay doesn't hold is
`false`; a held room with another key is 401, as the socket's close says; a
missing room or key is 400. Phones ask it while they dial the computer's LAN
or tailnet address, so an asleep computer shows as offline at once instead of
after those dials time out. No device counts, routes or times.

**Internal presence** (for the Cloud API only, not for clients):
`GET /presence?acct=<hash>&acct=<hash>` (at most 100) with
`authorization: Bearer <NEKKO_RELAY_PRESENCE_SECRET>` answers
`{"online": {"<acctHash>": ["<devId>", ...]}}`, listing only accounts with a
device online. A wrong or missing secret is 401, more than 100 `acct` is 400.
It reads the account map the relay already keeps: no kinds, addresses or times.

The managed instance lives at `wss://nekko-agent-relay.fly.dev`
(`fly deploy -c apps/relay-server/fly.toml --dockerfile apps/relay-server/Dockerfile .` from
the repo root).

## Several machines

The relay can run in several regions of one Fly app and still act as one. Each room lives in
one machine's memory; every machine keeps a private socket (`/peer`) to the others and knows
which rooms and account devices they hold.

- **A computer or phone** connects to its nearest machine. If another machine holds the room, the
  relay answers with `fly-replay` before upgrading and Fly's proxy takes the connection there.
  A room stays where it is until nothing is left in it, so a phone and its computer always meet.
- **The account channel** stays on the machine it reached; presence, nudges and signals pass
  between machines. `GET /presence` answers for all of them.
- **A machine that is lost** keeps its rooms' place for 10 s, then its devices show offline and the
  others take its rooms as computers and phones dial again. As after any restart, phones are
  registered for alerts again when they reconnect.
- **Machines tell each other** room codes, whether a computer is connected, opaque account and device
  ids, how many chats wait on an answer and a hash of each iPhone's push token. Never a frame of a chat.

- **A machine that freezes** fails its health check, so new connections go to another one, and
  after about a minute it kills itself (`src/watchdog.ts`) so its computers dial again.

Set `NEKKO_RELAY_PEER_SECRET` (32 characters or more, the same on every machine) and
`NEKKO_RELAY_HOST=::` before adding the second machine. Without the secret, or off Fly, a relay
runs alone: do not run two that way.

## Remote push (optional)

When a desktop finishes a run, it sends a content-free `notify` control frame.
If the paired phone is **offline**, the relay sends it a push notification using
the token the phone registered (`register-push` frame). Configure APNs:

| Env var | What |
| --- | --- |
| `APNS_KEY_P8` | Contents of the APNs auth key `.p8` (PEM, with newlines) |
| `APNS_KEY_ID` | The key's 10-char Key ID |
| `APNS_TEAM_ID` | Apple Team ID |
| `APNS_BUNDLE_ID` | App bundle id (default `dev.nekkolabs.nekkoagent`) |
| `APNS_EXTRA_BUNDLE_IDS` | Other iPhone apps the same key may push to, comma-separated, chosen by the phone's `app` field (none by default; the native iPhone app uses `APNS_BUNDLE_ID`) |
| `APNS_PRODUCTION` | `1` for the production APNs host (default: sandbox) |

**Android (FCM)**: set `FCM_SERVICE_ACCOUNT` to the full service-account JSON
(with `client_email`, `private_key`, `project_id`). The relay mints an OAuth
token (RS256 assertion) and sends via FCM HTTP v1.

Without these the relay runs normally and just logs that push is disabled.

The privacy model holds: the push body is the relay's own words and counts ("7 chats
finished, 1 stopped with an error."); the relay only learns *that* a run completed, never
its contents or the chat's name.

Finished and failed chats share one notification per room (`apns-collapse-id`), replaced
each time. The relay counts distinct chat tags since the phone last connected. It tells each
agent `{type:'relay', features:['idle']}`; an agent that knows it marks these `notify`
frames `quiet` (no sound) and sends one `{type:'notify', kind:'idle'}` when all work has
stopped, which is the one with a sound. An approval or question replaces the same chat's
last one.

### Attention badges (iPhone)

The relay can attach an absolute `aps.badge` to ordinary alerts and dismissals,
and send a badge-only APNs alert without a banner or sound. The count is distinct
pending chats across rooms for the same APNs token and actual topic, not pushes
sent or unread replies. A resolving zero is included when authoritative.

Authority requires both integrations (legacy clients/agents deliberately receive no authoritative badge):

- The agent sends `{type:'attention-snapshot', tags:[...]}` with the complete
  pending-chat tag set on every agent connection, followed by ordered `notify`,
  `activity` and `dismiss` deltas. `{type:'attention-unknown'}` withdraws authority.
- Each iPhone `register-push` includes `badgeRooms`, the complete list of rooms
  contributing to that token/topic's needs-you badge on this relay. Every
  registration for the target must agree, including opted-out registrations.

Missing registrations, snapshots, conflicting manifests, disconnects, dropped
agent frames and overflow make the count unknown. The relay then omits the badge
while preserving ordinary notifications. It does not clear a badge just because a
room disappears. Registered offline rooms stay in memory, bounded by `maxRooms`.

Regular banners are suppressed per connected device, not because some other
client is connected. Badge reconciliation and dismissal still reach connected
iPhones. Per-kind preferences still apply; the explicit test remains per-device
and never changes a badge. The relay replaces ordinary agent-provided title/body
with generic text. Live Activity privacy levels are unchanged.

See the [attention specification](../../spec/phone/mobile-attention-notifications.md)
for limits, protocol examples, and required agent/iOS integration. Machines of one
relay add their counts together; independently hosted relays cannot;
do not enroll only a subset of an app-wide target's computers as if complete.

### Live Activities (iPhone)

The native iPhone app shows a running chat on the Lock Screen and in the
Dynamic Island. iOS suspends the app soon after it leaves the screen, so the
relay keeps those current:

- The phone sends `{type:'register-activity', deviceId, tag, token, app}`, with
  the Live Activity's ActivityKit push token. `tag` is the first 32 hex digits
  of sha256(`nekko-activity:` + session id), so the relay never learns which chat
  it is.
- The computer sends `{type:'activity', tag, phase, callId?, severity?}` when a
  chat starts, waits on an approval or a question, runs again, or ends.
- The relay answers with an APNs `liveactivity` push to
  `<bundle>.push-type.liveactivity`: an update, or an end for `done` / `failed`,
  after which the tag is forgotten. This happens whether or not the phone looks
  connected, because a suspended app's socket can linger.

The content state carries the phase only, plus an approval's opaque call id and
risk level so the Allow / Deny buttons work. It never carries text. A room keeps
at most 64 activities, each for at most 12 hours.

Newer apps show one card for all chats (`register-card`, and `card` /
`card-start` from the computer; the frames are described in
`packages/shared/src/remote.ts`). While a phone has a card up, a `quiet` finish
goes to the card only. Errors and "All done" still notify. If APNs says the card
is gone (410), the relay forgets its token, sends the one finished entry for what
it held back, and starts no new card until the phone registers again.
