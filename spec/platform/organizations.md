---
title: Organizations and the shared computer fleet
area: platform
status: in-progress
---

# Organizations and the shared computer fleet

Tracking: umbrella [#2585](https://github.com/nekko-labs/nekko-agent/issues/2585); Cloud API [#2586](https://github.com/nekko-labs/nekko-agent/issues/2586), engine [#2587](https://github.com/nekko-labs/nekko-agent/issues/2587), desktop [#2588](https://github.com/nekko-labs/nekko-agent/issues/2588). Decisions: [0086](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0086-organizations-own-the-computer-fleet.md), and [0102](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0102-fleet-links-open-on-the-account-keys.md) for opening a listed computer ([#2799](https://github.com/nekko-labs/nekko-agent/issues/2799)). Builds on the [account-synced computer fleet](../phone/account-synced-computer-fleet.md).

## Goal

A team in Nekko Cloud. Philip creates the organization "Nekko Labs", this Windows PC shares itself with it, and his laptop, signed in to the same account and unlocked once (recovery key or approval), lists the PC under Nekko Labs > Computers with its name, OS, online or offline state and the local models it can serve. No pairing code, QR or link. Then, from the laptop, he opens a chat on the PC and sends it prompts, still with no code: a computer of **your own account** in the list can be opened (decision 0102). Another member's computer is listed but can't be opened.

## Acceptance criteria

- Signed out: nothing new. Signed in but locked: the Organization section says to unlock the account on this computer first.
- A Pro or Enterprise account can create an organization and becomes its owner. Any account whose email is proven can be invited by it, accept, and read the org and its roster.
- Owners and admins invite, revoke invites, rename and advance the key; only owners delete the org. Any member can leave; the last owner cannot. When someone leaves or is removed, the open invites they made end too.
- Sharing a computer with an org is a per-org switch, **off by default**, separate from chat sync consent. It lists the computer and its local models for that org's members, uploads no chats and lets no one run anything.
- A member sees only computers sealed under the org's current key, published by current members from live, unrevoked devices. Removing a member or revoking a device makes their computers disappear. A non-member cannot tell whether an org exists.
- The server never holds key material or readable descriptors.
- Opening a chat on a listed computer: only for a computer of your own account that is online, shares with that org, has remote access on and is verified against the account record. No code. Its relay details are sealed under the account keyring, so other members never see them. The computer lets the device in only while both hold the account's current keys, the device is in the account record and sharing stays on; when any of that changes, the live connection is cut within 15 seconds, not only the listing. Nothing is added to the computer's paired devices, and nothing about the link is saved on either side.

## Fleet creation in Settings (#3216)

On desktop and in the Local Web UI, an unlocked account can choose **Create a fleet** in Settings > Account > Fleet (**New fleet**, at the top right beside **Open Fleet**, once there is one), whether the list is empty or already has fleets. A failed lookup of one fleet does not hide the list, invitations, or the create action. If the list itself cannot load, the panel explains that and offers **Try again**, rather than treating it as an empty list. The form keeps the name if creation fails and selects the new fleet on success. A fleet is still an organization; creation does not share this computer or any chats. The hosted feature flag, plan and allowlist are unchanged. Production fleet creation is not verified.

The Fleet page has the same fleet on its **Team** tab, and **My team or company** in its setup makes one without opening Settings (#5928, [connected computers](../desktop/connected-computers.md)).

## Asking to add this computer (#6266)

`[built; checked in the real app with stand-in data, not against Nekko Cloud]` On desktop and in the Local Web UI, a signed-in, unlocked account is asked **Add this computer to {organization}?** once per organization on each computer: after making an organization, after joining one, and after signing in on another computer. The question says members will see the computer's name, whether it is online and its local models, and that nobody else can open or use it.

- Nothing is shared until **Add this computer**. It opens with **Not now** focused, so typing on never says yes.
- With several organizations it lists them, none picked. One computer can be in all of them, some or none.
- **Not now**, and turning the switch off in Settings, are kept on that computer for that account and organization. The switch stays in Settings > Account > Fleet.
- Escape acts like **Not now** only while the prompt is idle. While Add is in progress, both answers and Escape are disabled. An Add that fails is not a No: it says why, goes away, and asks again the next time the app opens. If the computer is added but its details have not reached the organization yet, it says so and the daemon keeps trying.
- However many organizations it lists, the answers stay in view and the list scrolls.
- It waits for setup, the updates offer and the network question.
- It never asks when adding would fail. A member whose account has no organization key yet (see the hand-off under Planned, [#5858](https://github.com/nekko-labs/nekko-agent/issues/5858)) is asked once the key arrives.
- Phones don't ask: a phone is not a fleet computer.

Code: `fleetAsk.ts` and `components/fleet/AddComputerAsk.tsx` in the renderer; it uses the same `fleet:setSharing` as the switch.

## Every organization's computers at once (#6343)

`[built; unit-tested and checked in the layout fixture with made-up data, not against Nekko Cloud or two real organizations]` Step 2 of [one computer, several organizations](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0208-work-belongs-to-one-organization-computers-to-many.md) ([screens](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/one-computer-many-organizations-design.html)). Fleet > Computers, on desktop and in the Local Web UI, lists the connected computers and then the ones only an organization lists. There is no organization to switch the app into.

- A computer shows once, matched by account device id, and names every organization it is in. One that is also paired with a code is matched too: the engine matches its room and pinned host against the account's `reach` records or verified same-account organization connection records. Its row keeps the resulting `deviceId` in memory only while there is a match and the account is unlocked. A code pairing can therefore still match when code-free account access is off.
- **Filter:** All, each organization, and Just me (your own computers, shared or not). It is there only for someone in two or more organizations, only narrows the list, and is not kept.
- *Only you* shows once every organization has answered, never while one is unread.
- A computer only an organization lists has no Allocation and can't be picked for Pause: Fleet doesn't send work to it. It reads *Online*, *Working* (a CI job, decision 0064) or when it was last seen, never *Free*, because organizations aren't told.
- Each organization is read by itself. One that fails says so with **Try again** and keeps its last computers through a temporary outage, but clears them on access denial, including a missing current key or lost membership. One that is slow holds up no other. They are read every 15 seconds while the tab shows, or every minute with more than four.
- With an organization chosen that this computer isn't in, one line says so, and **Add it** asks the same question as above. One whose key this computer lacks says that instead.
- **Privacy:** the lists are joined only in the window. Nothing new is published, and an organization's sealed descriptions still carry no other organization.
- Not built: whom work is for and rules per organization (step 3), teammates' computers for members without the key (#5858), and the phones ([#6344](https://github.com/nekko-labs/nekko-agent/issues/6344)).

Code: `components/fleet/orgComputers.ts` and `FleetComputers.tsx` in the renderer.

## Implemented: Cloud API slice (#2586)

`apps/nekko-agent-api/src/orgs.ts` and migration `0015_orgs.sql`. Routes exist only with `NEKKO_ORGS_ENABLED=1` (always on in `npm run dev:local`), independent of `NEKKO_FLEET_ENABLED`. `NEKKO_ORGS_ALLOWED_EMAILS` (comma-separated, compared lower-case; unset allows everyone) limits who may create orgs, accept invites or call org fleet routes (`403 {"error":"orgs-not-available"}`). Withdrawing one's own computer is never blocked by the allowlist. Routes, wire shapes and tables are in the [API README](../../apps/nekko-agent-api/README.md).

- Limits: 20 orgs per user, 5,000 members (open invites count) and 5,000 computers per org (`NEKKO_ORG_MAX_MEMBERS` and `NEKKO_ORG_MAX_COMPUTERS` change them for a deployment, #5857), descriptors 305 to 16,384 bytes, presence lease 90 seconds, kept in the API's memory (a heartbeat does not write the database: the stored last-seen is refreshed when a computer comes online and at most once an hour, and the heartbeat's membership and key checks are remembered for five minutes and dropped when membership, devices or keys change; after an API restart a last-seen from the past hour counts as online for 90 seconds). Members and computers are read in pages of up to 1,000; a page of computers carries no sealed descriptions, and the engine asks for (and opens) only those it hasn't seen at their current revision. An app from before pages still gets a list: everyone, and the first 100 computers with its own account's first. In Settings a list longer than 50 rows gets a find field and shows 50 at a time. A heartbeat that runs the full checks shares the org's lock and takes one statement, so thousands of computers coming back after a restart do not queue behind each other. Load-tested at 5,000 members with a computer each against an in-memory database (`npm run probe:orgs`, [performance history](../../docs/perf-history.md)); not against production Postgres. One API process only: scaling out needs a shared store or relay presence first. When the API is given the relay's presence endpoint (`NEKKO_RELAY_PRESENCE_URL` and `NEKKO_RELAY_PRESENCE_SECRET`), the list also counts a computer online when the relay has its device online (asked once per list read for the members' opaque account hashes, remembered 5 seconds, ignored when the relay does not answer), which is what lets clients stop heartbeating the API.
- The org key epoch is a number on the org. It advances by exactly one, by an unlocked owner or admin. Descriptors of an older epoch are hidden until republished.
- Org fleet routes need membership and an unlocked device (the same check as the account fleet). Publishing and heartbeat need Pro or Enterprise; reading, membership and withdrawal work on any plan.
- Deleting an account deletes the orgs it alone owns; its other memberships and computers go with it. Sync deletion and device revocation remove that device's org computers.
- Tested with Fastify and PGlite request tests using synthetic envelopes. They check server policy, not encryption, key handling, UI or real-device behavior.

## Implemented: opening your own listed computer, engine (#2799)

Decision 0102. `crates/nekko-sync/src/fleet_link.rs` (the two sealed envelopes), `crates/nekko-cloud/src/fleet_link.rs` (the connect block in the descriptor, the HELLO proof, the computer's check and catch-up), `crates/nekko-remote/src/fleet.rs` and `service.rs` (fleet admission beside the paired registry, recheck and kick), `crates/nekkod/src/fleet.rs` (the wiring, the 15-second recheck) and `computers:connectFleet [orgId, deviceId]` in `crates/nekkod/src/computers.rs`, which opens an in-memory link that the Computers list, chats and the Model Server provider treat like a paired computer.

- `fleet:list` rows carry `reach`: `ready`, `you`, `other-account`, `unverified`, `no-remote` (remote access off there, or an older build) or `locked`.
- Refusals the desktop shows: `fleet-off` (sharing off there), `fleet-locked` (signed out or locked there), `fleet-epoch` / `fleet-device` (that computer hasn't caught up with this device yet: it reads the account again and the desktop retries once after 3 seconds), `fleet-account`.
- The sealed connect block carries the configured relay address and, when it matches this desktop’s running relay and LAN sharing is on, private addresses that listener actually bound. Account reach records gain the same aliases. Desktop clients try LAN before tailnet and internet; configured fallbacks retain their slots in the bounded record. This does not start a listener, authorize another device, turn on transcript sync, or guarantee zero internet traffic. Machine-wide isolation is tracked in #4518.
- Verified: unit tests for both envelopes, the descriptor field and the never-saved link; loopback tests of a real client and relay agent core with a stand-in gate; and `crates/nekko-cloud/tests/live_fleet_connect.rs` against `npm run dev:local`: two devices of one account, a chat turn through the link with a canned reply in place of a model, a replayed or misbound proof refused, and the live link cut when sharing goes off and when the connecting device is revoked. **Not verified:** the desktop UI (next PR), two real computers, a real model, production.

## Implemented: opening your own listed computer, desktop (#2799)

Settings > Account > Fleet > Computers: an online computer of your own account whose row says `reach: ready` has an **Open chat** row action (faint until hover or focus, as every row action). It calls `computers:connectFleet`, then `computers:createSession` on that computer, and opens the new chat. While it dials it reads *Connecting…*; a refusal shows its sentence on that row in the danger tone and no chat is made. An online row that can't be opened says why in one faint line: another member's (*Shared by …*), remote access off there, not verified, or this computer lacks the newest key. Offline rows and this computer say nothing more. The share switch explains that with Remote access on your own other computers can open chats on it. In Settings > Phone and computers a fleet link reads *Opened from your organization* and its action is **Disconnect**. Design: `nekko-designs/fleet-connect-design.html`. User guide: `docs/REMOTE.md` ("Your own computers, with no link"). Phones: not yet (iOS #2804, Android #2805).

## Planned

- **Engine (#2587):** the org keyring as an `org-key` sync record in the creator's account (synced even with chat sync off), descriptor sealing under the org keyring, the sharing switch, heartbeat and republish, rotation after a removal, and the `org:*` and `fleet:*` channels.
- **Desktop (#2588):** the Organization section, the Computers list and the sharing switch, following the design system.
- **Another member's account receives the org key:** designed in decision 0086 (a one-time code and a join wrap), not built. Until then a member without the key sees the roster but not the computers.
- **What each teammate may do with a shared computer's models ([#6153](https://github.com/nekko-labs/nekko-agent/issues/6153), [decision 0205](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0205-your-own-computers-models-are-managed-from-any-of-them.md)):** a person's role sets the default and the computer's own list per person has the last word; both must allow an action. Adding models is a standing permission per person, not an approval per download. Favorites are kept per person. Waits for the line above and the outside crypto review. Between computers of one account this is built ([connected computers](../desktop/connected-computers.md#managing-another-computers-models)).
- **Invite email** (Resend), role changes and ownership transfer.
- **Phones** open a listed computer with the same proof (separate issues per OS).
- **Android, protocol layer built (#2805, `[unit-tested; no UI]`).** `FleetLink` (`apps/android/protocol`) seals and opens the connect block and the HELLO proof in the record envelope under the account keyring, byte for byte as `nekko-sync` does (shared vectors, with the associated-data and tamper cases), reads a connect block only for its org, and `RelayConfig.fleetHello` adds the `fleet` object to the HELLO of one handshake (the link's device id is `fleet:<account device id>`, never saved; no proof is sent when locked). **Not built:** the Android app has no Nekko Cloud sign-in, account keyring unlock or org list yet, so nothing in the app opens a listed computer, and the five refusals have no screen. That groundwork is [#2835](https://github.com/nekko-labs/nekko-agent/issues/2835).
- Production: set `NEKKO_ORGS_ENABLED=1` and `NEKKO_ORGS_ALLOWED_EMAILS=philip@nekkolabs.com`. The external crypto review in `docs/SYNC-ENCRYPTION.md` still applies before any broader release.
- **Heartbeat off the fast path (2026-11-26, #3425; built, switched off, unit tested):** the design for a sharing computer that is on the Relay account channel is a heartbeat every 10 minutes (instead of 30 s), a descriptor published only when it changed (already so), and the Computers list refreshed on a `fleet` nudge or when a computer comes or goes on the channel, with a 60 s poll instead of 15 s. It needs the API's presence lease to be at least 12 minutes (the 10 minute beat plus 2 minutes of margin) for such computers; today it is 90 seconds, and a 10 minute beat against it would show every sharing computer offline. So both halves are behind switches that are off (`SLOW_HEARTBEAT_ENABLED` in `crates/nekko-cloud/src/orgs.rs`, `FLEET_FAST_PATH` in `orgModel.ts`), and the engine also stays at 30 s unless the API's heartbeat answer says `leaseSeconds` of at least 720. User-visible behaviour is unchanged until both are turned on together, after the API change is deployed. Planned: a model-set change is then published at the next beat, up to 10 minutes later.
