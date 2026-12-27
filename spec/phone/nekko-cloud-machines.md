---
title: "Nekko Cloud machines: a sandboxed computer the phone pairs with (2026-10-24)"
area: phone
---

# Nekko Cloud machines: a sandboxed computer the phone pairs with (2026-10-24)

`[first build 2026-10-24: the Cloud API's machines routes with an in-memory driver and the Fly driver (tested), the relay-agent mode's preset pairing code and scope (shared TS), the daemon's relay access token and preset code (Rust, unit-tested), and the iPhone's Machines list, New chat → Nekko Cloud, and the machine's scope sections (NekkoKit tested against an in-memory Nekko Cloud; the screens build only on macOS CI); not deployed, never run against Fly; egress enforcement, memory copy-up and the GitHub App clone are still to do]` `[2026-11-06: idle stop, the 7-day delete and metering up to the host's stop time built and unit-tested; not yet run on Fly]` `[deployed 2026-11-26: the API with FLY_API_TOKEN and the digest-pinned image, the nekko-cloud-machines app, and nekko-agent-relay gated on machine tokens with relay tickets and presence on; invite-only (NEKKO_ACCOUNTS_ALLOWED_DOMAINS); no machine made from a phone yet]` **User intent:** use cloud models from the phone with no computer paired, on a sandboxed cloud machine, the way Claude Code on the web and Devin work; and **the phone restricts the data the cloud can see.** Decisions: [0017](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0017-nekko-cloud-machines-run-tools-in-a-per-user-jail.md) (the machine and its scope) and [0016](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0016-a-phone-carries-a-sealed-provider-key-and-never-holds-one.md) (its provider keys). Design and alternatives: [reports/ios-chat-modernization-2026-10-24.md](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/ios-chat-modernization-2026-10-24.md) §6.

## What the user sees

- **New chat → Runs on**, in the iOS #2053 source, can offer an existing paired cloud computer when the authenticated fleet is connected. It does not create a machine when none is available; it explains that an existing machine must be paired.
- **Computers**, in the iOS #2053 source, shows a separate Nekko Cloud group only when `CloudSync.fleetEnabled` is enabled, the user is authenticated, and the fleet fetch succeeds. It is off by default. The group lists fetched machines, with navigation and the connection toggle for machines paired on this iPhone; unavailable or unpaired machines show an explanation. Merely viewing or fetching the group never provisions or pairs a machine. Fleet visibility and encrypted chat sync are separate. Native build and visual verification are in progress; no live cloud was tested.
- The legacy **Settings → Nekko Cloud → Machines** entry uses the same gated group, rather than an unconditional account list. `[2026-11-27]` `fleetEnabled` follows the account's `cloud-machines` switch (Nekko Cloud's feature switches: off, Nekko team only, or everyone; available only while the service has the Fly machines driver). The phone reads it whenever it refreshes the account (sign-in, Settings → Nekko Cloud) and remembers it, so the screens show from launch.
- A cloud machine behaves as a computer in every chat screen: streaming, tool rows, approvals, questions, watches, files, git and pull requests, through the same end-to-end encrypted relay path.

## What the cloud may see (the scope)

Set from the phone per machine, minimal by default; the machine refuses what its scope does not grant and the page shows every item.

| Item | Default | Changing it |
| --- | --- | --- |
| Repositories the machine may clone | none | add by `owner/repo` through the GitHub App the user installs; remove any time |
| Model providers | none | keys arrive sealed to the machine (0016); never held by Nekko Labs |
| Privacy Shield on every cloud model request | on | turning it off needs Face ID |
| Memory, rules and saved prompts from the user's computers | off | a switch; when on, the phone copies the selected items up over the E2EE path, never the computer itself |
| Connectors (Gmail, Slack, Linear, …) | off, not offered in v1 | later, per connector |
| Network egress | github.com and the chosen providers' hosts | derived; shown read-only |
| Chat sync back to the account | on, end-to-end encrypted | a switch |

Boundaries: a cloud machine is never paired with the user's computers and never receives a computer's credentials, folders or terminal; the user's provider keys are sealed to the machine's device key; operators have no shell into a user's machine by policy; the machine holds no chat plaintext that sync has not already sealed.

## How it is built (planned)

- **The machine:** the repository's Docker image (nekkod and the Local Web UI, `NEKKO_SANDBOX=workspace-jail`) plus `git`, `gh`, Node, Python and the common toolchains, digest-pinned, started in relay-agent mode (`RELAY_URL`, `ROOM`, `PAIR_KEY`) on a Fly Machine in the user's region, no public IP, one size to start (2 vCPU, 4 GB, 20 GB disk). `[2026-11-07]` The disk is the machine's own encrypted 20 GB Fly volume mounted at `/data`, made with the machine and destroyed after it: Fly rebuilds a machine's root filesystem from the image on every start, so without it an idle stop would forget the paired phone. It meets the phone on the managed relay `wss://nekko-agent-relay.fly.dev`, which lets in only agents holding a live machine's token.
- **Nekko Cloud** (`apps/nekko-agent-api`): `POST /v1/machines` (region, size, scope), `GET /v1/machines`, `POST /v1/machines/:id/stop`, `DELETE /v1/machines/:id`, `PUT /v1/machines/:id/scope`; mints the room and pair key, authorizes the machine as a relay agent through `NEKKO_RELAY_AUTHZ_URL`, returns the pairing link to the phone, enforces the egress allowlist and the clone list outside the machine, meters machine hours. Pro and Enterprise. `[updated 2026-11-01]` Plan hours are per account per calendar month (UTC), across all of the account's machines, deleted ones included (`machine_usage`): running time is counted on every state change (stop, a self-stop seen on refresh, start, delete) and by a sweep every 10 minutes, which also stops the machines of an account that has used its hours; create and start answer 402 `hours-used` once the month's hours are gone, and `GET /v1/machines` reports `hoursUsed` for the account.
- **The phone:** pairs with the link as with any computer; `cloud:setScope` (change class, a signed proof) on the machine; the Runs-on picker, the machine page and the Machines list.
- **Lifecycle:** start on first chat; stop after 15 minutes idle (disk kept); delete after 7 days unused or on request. `[built 2026-11-06]`
  - **Idle stop.** In relay-agent mode a machine (`NEKKO_CLOUD_MACHINE` set) checks every minute whether any paired device is connected (`remote:status`) or any chat is running (`chat:running`). After 15 minutes of neither, it exits cleanly; Fly restarts only on failure, so the machine stays stopped with its disk. A check that fails counts as busy. Scheduled tasks do not keep it awake.
  - **Metering.** Every 10 minutes Nekko Cloud asks Fly about each machine it thinks is running. One that stopped itself has its time counted up to Fly's newest exit or stop event (or now, when Fly gives none), and that becomes its last use. Opening the machine on the phone does the same.
  - **Unused delete.** Every hour Nekko Cloud deletes machines that are not running and were last used (started, stopped, enrolled on the relay, or seen stopping) more than 7 days ago. A machine Fly will not destroy is kept and tried again next hour, so no disk is left behind.

## Built so far (2026-10-24) and still to do

- **Built:** `apps/nekko-agent-api/src/machines.ts` and `fly.ts` (routes, scope checks, egress host derivation, the Fly Machines driver, a memory driver for tests; migration `0006_cloud_machines.sql`); `apps/local-web-ui/src/relay-agent.ts` takes `NEKKO_PAIR_CODE` (the code Nekko Cloud minted) and `NEKKO_CLOUD_SCOPE` (Privacy Shield pinned on unless the scope turns it off); `nekko-remote`'s `remote:pair` takes a preset code and nekkod sends `NEKKO_RELAY_ACCESS` to the relay's enrolment gate; the Docker image carries `git` and `gh`; the iPhone's `CloudSync` gains `machines`, `createMachine` (pairs the returned link like any computer and remembers which computer the machine is), `setScope`, `stopMachine`, `startMachine`, `deleteMachine`; Settings → Nekko Cloud → **Machines**, New chat → **Nekko Cloud**, and the computer page's *Nekko Cloud machine* and *What the cloud may see* sections.
- **Limits:** create, start and scope changes answer 404 while the `cloud-machines` switch is off for the account (listing, stopping and deleting keep working); three machines per account, also when requests arrive together; 20 creates and 20 starts a minute per device.
- **Still to do:** egress enforcement outside the machine (Fly has no per-machine firewall: a proxy sidecar or Fly's private networking plus an allow-listing egress proxy); cloning the scope's repositories at boot through the GitHub App; the memory copy-up; Android; a run against a real machine.

## Acceptance (to verify when built)

- A chat started with *Runs on: Nekko Cloud* streams, runs tools in the jail, opens a PR on an allowed repository, and never reaches a paired computer.
- A repository not in the scope cannot be cloned; a host not in the egress list is unreachable from the machine; with Privacy Shield on, the provider's request body holds placeholders.
- The machine's disk and Nekko Cloud's database hold no provider key and no chat plaintext.
- Stopping keeps the chat readable on the phone from the synced copy; deleting removes the machine, its disk and its pairing.
