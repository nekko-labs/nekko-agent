---
title: "Phone access classes and relay replay protection"
area: phone
---

# Phone access classes and relay replay protection

`[implemented 2026-10-22; Rust, TS, Swift (`swift test`) and Android protocol and app unit tests pass, plus the daemon's end-to-end relay test; not yet run on a device, against the managed relay]` Decided by Philip on 2026-10-22 after a security review of the phone path. Decision record: [docs/decisions/0012-phone-access-classes-and-relay-replay-protection.md](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0012-phone-access-classes-and-relay-replay-protection.md). Builds on *Full phone access, the foundation (IO-33)* in [native-ios-app.md](native-ios-app.md) and *What a paired phone may do* in [how-its-built-the-window-and-the-engine-daemon.md](../platform/how-its-built-the-window-and-the-engine-daemon.md).

## User intent

The *Read* and *Change* switches under *Remote access → What phones can do* mean what they say for everything a phone does, not only for files, git and terminals. A phone with Change off can watch but cannot make the agent do anything; a phone with Read off sees nothing. Letting a chat run with fewer approvals (Guardrails or YOLO) from a phone is confirmed on the phone like saving a file. And someone who can see the relay's traffic (the managed relay, or a LAN relay that is plain `ws://`) can't record a phone's frames and play them back later to act as that phone.

## What changed for the owner

- **Every phone channel has a class, and a channel with none is refused.** Before, about 30 channels (sending prompts, approving tools, answering questions, running automations, changing settings and chat options, reading chats) were in no class, so neither switch applied to them. Now:
  - **Read** (`read-off` when off): the chat list and a chat (`sessions:summaries`, `session:get`, `chat:pending`), changes, settings, providers, models, skills, tasks, workflows, usage, limits, PR status, voice status and saved folders, plus the git, files, logs and terminal reads that already were.
  - **Change, no proof per call** (`change-off` when off; `PHONE_AGENT_CHANNELS`): `chat:send`, `chat:queue`, `chat:steer`, `chat:interruptQueued`, `chat:editQueued`, `chat:abort`, `chat:answer`, `tool:approve`, `session:create`, `session:delete`, `session:fork`, `session:truncate` (Edit message, since 2026-12-24), `session:setOptions`, `settings:update`, `task:runNow`, `workflow:run`, `voice:transcribe`. Each call is written to the phone's activity, allowed or refused, like the proof-checked changes.
  - **Change with a proof** (unchanged): file saves, git and PR actions, opening terminals and SSH.
  - **Change automations, with a proof and the owner's yes** (#5832, `PHONE_AUTOMATION_CHANNELS`): `workflow:create`, `workflow:update`, `workflow:delete`, `workflow:cancel`, `task:create`, `task:update`, `task:delete`, and since #5806 `workflow:answer`. Without the yes for that phone: `automations-ask`, or `automations-refused` for a while after a no. Read-class calls go with them: `automations:access`, `automations:flow`, `automations:waiting` and `automations:file`. Rules: [What a phone may change](../automation/automations-made-by-asking.md#what-a-phone-may-change-5832) and [Answering from a phone](../automation/automations-made-by-asking.md#answering-from-a-phone-5806).
  - **Open to any paired phone:** `app:info` only.
  - A channel on the allowlist in no class is refused with `channel-denied` (fail closed), so a future channel added without a class never reaches the computer unchecked.
- **Raising a chat's mode needs Face ID.** `session:setOptions` setting `mode`, and `settings:update` setting `defaultChatMode`, to a more permissive mode than the current one (Ask, then Guardrails, then YOLO; a chat's current mode is its own, else the computer's default, else Guardrails) needs the same signed Change proof as saving a file, and is refused `proof-required` without one. Lowering or keeping the mode needs none. A phone may still pick YOLO; it just confirms it.
- **The iPhone** tries a mode change as a plain call and, when the computer answers `proof-required`, signs it with Face ID or the passcode and sends it again. A prompt queued offline for a new chat whose mode can't be raised from the queue goes out under the computer's default mode instead, with a note on the item. Refusals from the computer (`read-off`, `change-off`, ...) are shown as plain sentences where a send, an approval, an answer or an automation run fails.
- **Android** has no Change signer yet (AN-30), so raising a mode there is refused with a message to change it on the computer; the switch shows the old mode. Its refusals are also shown as plain sentences.
- **The desktop** words the switches accordingly (Read: see chats, files, git, logs and boards; Change: send prompts, approve tools, run automations, edit files, commit and push, type in terminals) and labels a phone still on an older app.

## Relay replay protection (phone protocol 4)

The relay only ever sees ciphertext, but before this a sealed HELLO was welcomed on its device id alone and requests carried no counter, so a recorded HELLO and its requests could be replayed into a new connection or repeated on a live one. Now:

1. When the relay announces a connection (`client-open`), the agent seals it a random challenge: `{type:'challenge', challenge}`, 18 random bytes in base64.
2. A phone on protocol 4 waits for the challenge and answers it in its sealed HELLO (`protocol: 4, challenge`). The agent keeps one outstanding challenge per connection and uses it once: a HELLO with a missing, wrong or already used challenge is never checked against the registry, and the connection gets a fresh challenge.
3. Every request after the welcome carries the same challenge and a `seq`, 1 for the first request after each welcome and rising. A request with a `seq` not above the last one, or another connection's challenge, is dropped without an answer and the connection goes back to the handshake with a new challenge (the phone says hello again on its own; it is not kicked, so nothing on the phone reads as unpaired).
4. The protocol version is 4 on the computer, the iPhone and Android (the welcome's version drives the phone's *update* banner as before).
5. The shared vector `crates/nekko-remote/tests/golden/relay-handshake.json` (key, sealed challenge, the exact HELLO and first two requests, the legacy HELLO) is checked by the Rust golden test, the iPhone's `RelayHandshakeTests` and Android's `RelayClientTest`.

Not done: the agent's own replies and events carry no counter the phone checks. Events are sealed once for every connected phone, so binding them to one connection means sealing per connection; the requests, where a replay makes the computer act, are covered.

**Compatibility.** Since protocol 6 (decision [0041](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0041-a-computer-proves-itself-and-every-connection-has-its-own-key.md)) there are no legacy phones: a HELLO that isn't sealed under the connection's own key is refused with `update-required`, whatever it claims. `acceptLegacyPhones` in `remote.json` no longer does anything.

## Acceptance criteria

- With Change off, every agent-class and change-class call is refused `change-off` before the computer runs anything, and is in the activity; reads still work.
- With Read off, every read-class call is refused `read-off`; `app:info` and Change calls still work.
- A channel in the allowlist but in no class is refused `channel-denied` (Rust test `an_unclassed_channel_fails_closed`, TS `fails closed`).
- Raising a mode without a proof is refused `proof-required` and runs nothing; with a valid proof it runs; the same proof again is `proof-replayed`; lowering needs no proof.
- A HELLO that declares protocol 4 is welcomed only with the connection's outstanding challenge, once; a replayed request is dropped and re-challenged; the daemon's end-to-end test replays a request byte for byte and sees the challenge.
- At most 64 connections wait for a HELLO; the oldest waiting one is forgotten first, a welcomed one never.
- A HELLO from an app below protocol 6 is refused `update-required`.

## Security boundaries

`[added 2026-10-24, decision 0016]` Three provider channels joined the classes: `providers:sealKey` (read: the computer's P-256 sealing key, public half only) and `providers:saveSealed` and `providers:setEnabled` (change, a signed proof each). A sealed save carries the provider without its key and the key sealed to that one computer (`nekko-provider-key-v1`); the gate checks its shape before the computer is asked (`PHONE_PROVIDER_SAVE_KEYS`, `PHONE_PROVIDER_KINDS`, an https base URL for a cloud kind, a base64url blob of at most 8 KB) and the answer is reduced to `ok`, a message and the saved provider's models. `providers:save`, `providers:remove` and `providers:importCliAuth` stay in `PHONE_DENIED_FOREVER`.

`[added 2026-10-26, issue #1095, proposed decision 0025]` Two read-class channels open what the agent linked in a chat: `artifact:read [sessionId, path]` (a file linked in that chat's assistant messages, or an asset in a linked HTML page's own folder; real path re-checked after symlinks; secret files refused; text up to 1 MiB, other files up to 4 MiB) and `preview:fetch [sessionId, url, { method: GET | HEAD }]` (a loopback origin linked in that chat, fetched over 127.0.0.1 or ::1 only, no DNS, no proxy, no phone headers or cookies, redirects only within the origin, 15 s, 4 MiB). The gate screens the arguments (`option-denied` on any other option, `value-invalid` on a relative path, a non-loopback URL or a secret file) and projects the results; the computer checks the chat's links. Being read class, the Read switch turns them off and they are not written to the activity list. Details: [agent-linked-files-and-previews-on-the-phone.md](agent-linked-files-and-previews-on-the-phone.md).

The computer decides; neither phone app is trusted to class its own calls. The challenge and counter sit inside the sealed frames, so the relay can neither forge nor strip them; it can still drop or delay frames, which is a denial of service, not an action. Proof-checked changes keep their own replay check (the proof fingerprint) on top.

## Saved-folder management for iOS

`[implemented in the host/shared policy and Rust gate; native iOS UI and live device/relay verification are outside this change]` User intent: a paired iPhone can add a known folder on its paired computer and revoke saved folder access without returning to the desktop.

- `workspace:addByPath` takes `[path]`, a host filesystem path string, not a phone path or `{ path }` object. It returns the full saved-folder array (`id`, `name`, `path`, `addedAt`), reuses an equivalent saved path, and schedules indexing for a new entry. The existing daemon does not check that the path exists or is a directory; this change does not add filesystem validation or a remote folder picker.
- `workspace:remove` takes `[workspaceId]`, not a path or `{ id }` object, and returns the remaining saved-folder array. It revokes references in affected chats and forgets the index; it never deletes the folder or its files. A running affected chat prevents revocation.
- Both require Change enabled and a fresh signed Change proof, and are activity-logged, including refusals. Read alone cannot manage folders. The gate accepts exactly one non-blank string without NUL; malformed values and extra arguments are refused before dispatch. It forwards valid strings unchanged, preserving host path semantics.
- **Privacy boundary:** adding a path intentionally expands the computer's saved folder scope and starts indexing. Unlike file operations rooted in an already saved folder, this call can name a new host path. A successful management reply exposes the same saved-folder names and host paths as `workspace:list`, even when Read is off (Change responses are not Read calls). Confirming the Change action must be treated as granting folder access, not merely editing a label. This does not permit arbitrary `settings.workspaces` patches, `dir:list`, raw `file:read` / `file:write`, or native dialogs; file reads keep their existing root and secret-file protections.
- Acceptance: shared and Rust gates allow both channels only in the proof-checked Change class; valid positional arguments and list results keep their existing semantics; malformed calls never dispatch; Change-off, missing-proof and replayed-proof calls never reach the host. Native iOS interaction and live relay behavior remain unverified here.

## Repositories from a phone

`[gate implemented 2026-12-01, #2415, decision 0136; shared and Rust unit-tested; phone UI not built yet]` User intent: from a paired phone, add a GitHub or GitLab repository to a chat's environment, as the desktop's **Add repository…** and the agent's **connectRepo** question option do.

- `repos:list [search?]` is read-class: an optional search of up to 200 characters without NUL. The reply is the daemon's (`repos`, `providers` with any error), and never a token.
- `repos:clone [repo, { sessionId }?]` is change-class: Change on, a fresh signed proof per call, logged. `repo` may carry only `repos:list`'s fields: `provider` `github` or `gitlab`, `fullName` of two or more plain segments (no `.`, `..`, whitespace or backslash), an `https://` `cloneUrl` of up to 2,048 characters, bounded string `id`, `webUrl`, `defaultBranch`, `description` and `updatedAt`, and a boolean `private`. The options object may carry only `sessionId`. Anything else is refused before dispatch (`option-denied` for an unknown key, `value-invalid` otherwise).
- The daemon still pins the clone URL to the connected provider's https origin for that repository, reuses a copy already on the computer, keeps a sandbox chat's repository in its sandbox, and answers `needsFolder` while no repositories folder is chosen. `repoCloneDir` is not phone-settable, so the folder is chosen on the computer.
- **Privacy boundary:** a clone downloads code onto the computer and saves it as a folder, so confirming it grants folder access as `workspace:addByPath` does. Paired computers may call both since 2026-12-30, with Change on and a signed proof ([decision 0204](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0204-connected-computers-add-folders-and-repositories.md)).

## Saved modes from a phone

`[gate and daemon implemented 2026-12-17, issue #5135, decision 0187; shared, Rust gate and daemon tested; phone UI not built yet]` User intent: a paired phone shows the mode line and a Mode sheet from the computer's one list of modes, applies one to a chat even while a reply runs, and edits the list, without ever assembling a mode's settings itself.

- **Reading.** `settings:get` (and the reply of `settings:update`) carries `savedModes`, the effective list in the stored order (the starters until the first write, `[]` once a person deletes them all), each as `{ id, name, icon, options }` with only the mode's own option keys (`PHONE_SAVED_MODES.optionKeys`; the retired `workMode` and anything unknown stay on the computer), and `defaultSavedModeId` when a mode is starred (absent otherwise). A chat's `savedModeId` is already part of `session:get` and `sessions:summaries`. A phone still cannot write either key with `settings:update`.
- `savedModes:apply [chatId, modeId]` is agent-class (Change on, logged). The computer builds the chat's settings from its own list as the desktop Mode panel's `applyMode` does and writes them in one `session:setOptions`, `savedModeId` included. It returns the updated chat as `session:get` shows it, plus optional notes: `needsComputer: "sandbox"` when the mode moves the chat into Sandbox (the desktop opens a setup dialog, a phone cannot, so every other setting still applies and the execution mode, Git isolation and approvals are left as they are), and `skipped`, a list of `executionMode` (a chat with messages, or a reply running, cannot change where it runs), `offline` (a cloud model is never taken offline) or `cloudOnly` (a local model is never made cloud only). A running reply keeps the settings it started with.
- **Proof.** An apply needs a fresh signed Change proof when it would raise the chat's approvals (the chat's mode, else the computer's `defaultChatMode`) or change the value of a guarded chat option (`guardedOptionKeys`: where it runs, Git isolation, offline, incognito, cloud only, tools, MCP servers, connectors, memory, guidance). The computer judges this on the resulting changes (`dryRun`), so applying a mode that changes none of them needs no proof, and a proof sent anyway is ignored. A phone that signs every apply is always accepted. The computer also refuses a mode that needed a proof when the gate did not verify one. No step-up (`security.json`) is added for these two channels: the phones' step-up set is unchanged.
- `savedModes:edit [op]` is agent-class and **always** needs a fresh signed Change proof, because the starred mode decides what every new chat may do. `op.kind` is one of `saveFromChat { chatId, name, star? }` (a new mode at the top of the list, icon `sparkle`, options from the chat; the chat's `savedModeId` becomes it; `star: true` also stars it), `updateFromChat { chatId, modeId }`, `rename { modeId, name }`, `duplicate { modeId }` (named "<name> copy", right after the original), `delete { modeId }` (deleting the starred mode clears the star) and `star { modeId | null }` (`null` clears). It returns `{ savedModes, defaultSavedModeId? }`, the same view as `settings:get`. The first edit while no list is saved stores the starters together with the change; the edit runs under the settings lock, so the saved-mode sync (`reusable`, including `default:mode`) sees it as any other change.
- **Checks.** Names are trimmed, 1 to 32 UTF-16 units, no control characters; chat ids up to 128 characters; mode ids up to 128 of letters, digits, `-`, `_`, `.`; new ids come from the name (`newSavedModeId`). An unknown kind is `value-invalid` (`kind`), an unknown key `option-denied`, a bad value `value-invalid`, an extra argument `option-denied`. Edits to a mode or chat that does not exist fail with the computer's message.
- Acceptance: the shared and Rust gates classify and screen the two channels identically (`phone-saved-modes.test.ts`, `phone.rs` tests, `phone-access.json`); the daemon test `a_phone_applies_and_edits_saved_modes_through_the_daemon` covers apply (including the Sandbox and skipped notes), the proof flags, starters stored on the first edit, a new mode at the top, `savedModeId` set, and the star cleared on delete.

## Plugins are desktop only

`[reversed 2026-12-15, decision 0185; the phone gate refuses every plugin channel]` User intent: plugins are desktop only. A phone has no plugin list, no on/off switch and no plugin themes, and no plugin colours. Decision 0179 (#4340, #4341) had let phones do the first three; that part is removed.

- `plugins:list`, `plugins:setEnabled` and `plugins:contributions` are not phone channels. A phone's call is refused as `channel-denied`, and `phoneChannelAllowed` is false for each.
- `plugins:changed` is not relayed to phones. The phone's `PHONE_PLUGIN_VIEW` and `PHONE_PLUGIN_THEME_VIEW` are gone from `phone-access.json`.
- `appearance:updated` may still name a plugin theme (`<plugin id>:<theme id>`). The iPhone's `Appearance.from` drops that id, so Match my computer draws the phone's default, and no plugin colours reach a phone.
- A paired computer is still refused `plugins:setEnabled` (`COMPUTER_ACCESS.refused`).

## Paired model changes

Implemented in the shared policy and daemon; live paired-device verification pending.
Paired clients, including laptops, can switch models without leaving the chat.
Under existing session change permissions, manual and Auto picks can clear
fusionPrimary with null. A Fusion pick can set exactly two nonblank string IDs,
providerId and modelId. Malformed pairs or extra fields reject the whole update.
