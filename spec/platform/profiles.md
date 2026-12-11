---
title: "Profiles"
area: platform
---

# Profiles

**Status: slices 1 (2026-11-30) and 2 (2026-12-09) implemented behind Experimental; slice 3 planned; slice 4's phone protocol (the profile list to paired phones, a new chat in a named profile) implemented 2026-12-10, the phones' switchers planned.** Designed 2026-11-10 and revised 2026-11-29: the screens are in [`nekko-designs/profiles-design.html`](../../nekko-designs/profiles-design.html). Why this shape: [decision 0078](../../docs/decisions/0078-profiles-are-a-scope-below-the-data-folder.md), revised by [decision 0131](../../docs/decisions/0131-profiles-own-their-cloud-sign-in-and-share-the-wall.md) (each profile's own Nekko Cloud sign-in and computers, the mixed wall, the switcher's place, icons). **Until slice 3 lands, a profile organizes chats but does not isolate them**, and the feature stays under Settings > Developer > Experimental.

## Intent

One person, several separate lives: Personal, Work, a client. A profile keeps its own chats, settings, permissions, connectors, model accounts, repositories, folders, **Nekko Cloud sign-in and connected computers** (Philip, 2026-11-29: "even the nekko cloud, computers connected, etc should be separate"). Each agent runs in one profile, and agents from different profiles can work side by side.

The requirement that drives the design (Philip, 2026-11-10): **a model running in one profile must not have access to another profile's content.** Not through a tool, a search, a saved note, a connector, a sub-agent, a scheduled run or a prompt the app assembles.

This is not the existing "data profile" (the `~/.nekko/nekko-agent` folder, [legacy consolidation](../../docs/legacy-profile-consolidation.md)), the Claude Code named accounts ([accounts and switching](../models/accounts-and-switching.md)), or the Auto mode tiers. In the UI and the docs, "profile" means this feature from now on; the data folder is "the data folder".

## Who the boundary is against

- **In scope:** a model in profile A, including one steered by text it read (a web page, a file, an MCP result), using every tool and every piece of context the app gives it.
- **Out of scope:** a person at the unlocked computer. They can switch profile. A per-profile lock (passcode or the OS biometric) is a later addition, not part of this design.
- **Out of scope:** the daemon itself. `nekkod` serves every profile and can read every profile's data. The boundary is what it hands to a model.
- **Not a network boundary.** The one network switch ([decision 0020](../../docs/decisions/0020-one-network-switch-enforced-in-the-engine.md)) stays machine-wide.

## What the user sees

- **Switcher.** The profile's mark (its icon in its colour, on a soft tint of that colour) sits in the left rail **right above Send feedback** (Philip, 2026-11-29); its name shows beside it when the rail expands. Clicking it opens the switcher window upward. At the top: the active profile, large, with its Nekko Cloud account and computers, and Edit. Then one row per profile with its agent status in words ("1 needs you · 2 working") and its shortcut, then New profile and Manage profiles. With the window open, `1`..`9` switches to that row (`Ctrl+1..9` already selects a wall window and `Ctrl/Cmd+Shift+1..2` the wall layout, so no global chord). Edit and New profile open the editor in the same window.
- **The active profile.** The rail's profile is the active one: new chats are made in it, and Settings shows its settings. Switching it does not hide other profiles' agents.
- **Icon and colour.** The editor offers 18 simple cat faces, each tinted with the profile's colour, and **+** to upload a picture (PNG, JPEG, WebP or GIF; cropped to a centred square and resized to 160 px). The colour picker is the one chat groups use: the preset swatches, saved custom colours and a wheel.
- **The wall mixes profiles.** Agents from every profile can share the wall (Philip, 2026-11-29). With more than one profile, each window's title starts with its profile's icon, and a thin top edge carries the profile's colour. The wall's **View** menu has a **Profiles** row: **All profiles** (the default, mixed), **Grouped** (one section per profile, side by side in the profiles' order, as wide as the windows in it; windows that belong to no profile, such as an empty zone or a terminal, form the last section) or one profile (only its windows, plus those that belong to no profile). The view is saved with the wall. It only changes what is drawn: the saved arrangement is never re-tiled, so going back to All profiles puts every window where it was. A divider inside a section still resizes the saved arrangement; a split the view took windows out of has no divider while it is shown that way. The view does not change the active profile, but a new agent started on a wall that shows one profile goes to that profile, so it stays in view.
- **The Agents panel groups by profile.** Its view menu's Group by gains **Profile** (only with more than one profile): a group per profile, headed by its mark, and the cards in it drop their own mark.
- **Agents keep working.** A profile's agents, scheduled runs and workflows keep running whatever is active. Their approvals wait in their own window; the switcher row and the OS notification say which profile needs you. A notification names the profile and the chat title only when that profile's own notification setting allows it.
- **A chat belongs to one profile for life.** New chats, sub-agents, scheduled agents and workflow runs take the profile they were made in.
- **New profile.** Name, icon and colour. It starts empty. Optional one-time copies from the current profile: look and shortcuts, permission rules, skills and prompts. Chats, saved notes, folders, connectors and sign-ins are never copied.
- **Settings > Profiles.** The list, then the selected profile: name, icon, colour, its Nekko Cloud account and computers, what is only in it (counts), what every profile shares, Export this profile, Delete profile. Deleting asks once, says what goes, and cannot be undone, so it is a confirmation and not an Undo toast.
- **Crossing over is the user's act only.** A chat's menu has Move to profile (with Undo). Moving drops the chat's folder attachments and connector choices; the user re-adds them in the new profile. No agent tool can move, copy, list or name another profile.
- **A folder in two profiles.** Adding a folder that another profile already has asks: "Share this folder with Personal? It is in Work. Adding it here lets models in both profiles read and change it." The default button keeps it in one profile.
- **When a model reaches across.** The tool row reads "Could not read `<path>`. That folder is in your Work profile." with Continue in Work. The model is told only that the path is outside what it may read: never the other profile's name, nor that one exists.
- **Phones.** The chat list's title is the profile; tapping it opens a sheet of the profiles this phone may open. Profiles are made and deleted on a computer. iOS and Android ship together ([in step](../phone/ios-and-android-stay-in-step.md)).
- **First run after the update.** Everything a user has becomes one profile named Personal. Nothing asks them to choose, and nothing changes until they make a second one.

## What is per profile and what is shared

| | Scope | How it is kept apart |
| --- | --- | --- |
| Chats, pictures, command logs, pending file changes | Profile | `profiles/<id>/sessions/`, `changes/`; a chat's profile is fixed at creation |
| Saved notes, skills, prompts, About you | Profile | The context builder only reads through the profile's scope |
| Settings, saved modes, permission and guardrail rules | Profile | `profiles/<id>/settings.json`; an approval in one profile grants nothing in another |
| Model accounts, API keys, connector and MCP tokens | Profile | A vault namespace per profile (see [Vault namespaces](#vault-namespaces)) |
| Connectors and MCP servers | Profile | One server process per profile, started with that profile's tokens and environment |
| Folders, repositories, chat worktrees, clone folder | Profile | The profile's tool roots; search index per profile |
| In-app browser | Profile | Its own cookie and storage partition |
| Scheduled agents, workflows, watches, sub-agents | Profile | Inherit their creator's profile; run under it in the background |
| Claude Code and Codex | Profile | Their own config directory per profile ([decision 0014](../../docs/decisions/0014-claude-agent-accounts-through-claude-config-dir.md)) |
| Audit trail | Profile | `profiles/<id>/audit/` |
| Downloaded models, the engine, Model Server, calibration | Shared | Hold no user content |
| Nekko Cloud sign-in, linked computers, runners, sync | Profile | Each profile signs in to its own Nekko account, or none ([decision 0131](../../docs/decisions/0131-profiles-own-their-cloud-sign-in-and-share-the-wall.md)); its computers and runners come from that account |
| This computer's device keys, paired phones | Shared | A paired phone carries the list of profiles it may open |
| Network switch, updates, the daemon log | Shared | The machine log records events, never chat or file content |

## Technical design

### Data model

- `Profile { id, name, color, icon, createdAt }`. `color` is a chat-group colour (a preset index or `#rrggbb`); `icon` is `{ kind: 'cat', id }` or `{ kind: 'image', dataUrl }`.
- Until slice 3, the registry is `profiles` and `activeProfileId` in `settings.json`, and a chat with no `profileId` belongs to the first profile. A new chat takes `activeProfileId`; a sub-agent and a fork take their parent's. `id` is `p_` plus 12 random hex characters, never reused, never shown.
- `<data>/profiles.json` is the machine-level registry: the profiles, and the last profile each window used. It is the only place a profile's name is stored outside its own folder.
- A chat record gains `profileId`. It is written once. Loading a chat whose `profileId` does not match the folder it sits in fails closed.

### On disk

```
<data>/
  profiles.json
  profiles/<id>/
    settings.json   sessions/   memory/   changes/   audit/   attachments/
    skills.json   skill-sources.json   tasks.json   workflows*.json
    comments.json   design.json   agent-watches.json   agent-pictures/
    tokens.json   usage.jsonl   quota-history.jsonl   messaging-state.json
    cloud/   computers/   computers.json   (Nekko Cloud sign-in and computers, decision 0131)
    workflow-checkouts/   sandboxes/   harness/
  models/  engine/  voice/  logs/  run/  runners/  desktop/   (machine level)
  remote.json  security.json  provider-seal.key  project-identity   (this computer's identity)
```

The full list of every top-level name, and which level it is, is `PROFILE_ENTRIES` and `MACHINE_ENTRIES` in `crates/nekkod/src/profiles/manifest.rs`; the migration moves exactly the first list.

`settings.json` splits in two. Machine settings (engine, Model Server, network switch, updates, hardware) stay at `<data>/settings.json`. Everything else moves under the profile: providers, connectors, MCP servers, folders, guardrails, prompts, saved modes, favourites, skill sources, clone folder, look.

`[split store implemented 2026-12-09 in crates/nekko-settings and golden-tested; not yet wired into nekkod, which still opens one flat store]` The app keeps one settings view: a read merges both files, and a save sends each top-level key to the file that owns it, writing only the files whose keys changed, each atomically and each with its own keystore for its secrets. A key found in the other file is ignored and dropped at that file's next save, so the migration must move a flat file's profile keys (and re-key their secrets) before a split store opens it. Pointed at one folder twice, the store is today's flat store byte for byte. The machine keys are one list, `MACHINE_SETTINGS_KEYS` in packages/shared/src/settings.ts and `MACHINE_KEYS` in nekko-settings, checked to match:

- **Engine and hardware:** `engine`, `engineBinPath`, `hfToken`, `decisionModelDirs`, `monitors`, `lowMemoryAction`, `lowMemoryCloseApps`, `voice`, `simulatorAutoShutdownMinutes`, `buildAutoStopMinutes`, `defaultShellPath`, `terminal`.
- **Network and this computer:** `connections`, `apiServer`, `telemetry`, `machineName`, `machineIcon`, `phoneChanges`, `quitFromPhone`, `manageServiceFromPhone`, `keepAwakeWhileAgentsRun`, `automationIdleMinutes`.
- **Updates:** `updates`, `autoUpdate`, `autoUpdatePrompted`.
- **Desktop chrome and the shared wall:** `desktopCloseBehavior`, `trayCloseHintSeen`, `trayFarewellEnabled`, `commandWall`.
- **Setup, developer switches and the registry:** `onboarding`, `userEmail`, `userEmailPending`, `experimental`, `developer`, `profiles`, `activeProfileId` (the registry moves to `profiles.json` later).

Every other key, including ones the list does not know, is the profile's. So of the secrets, the Model Server's key, the API server's token and the Hugging Face token are the machine's; model accounts, connectors, MCP servers and the TypeSafe key are the profile's. Open calls, to revisit when wiring: `experimental` (one object, so its profile-scoped flags stay machine-wide for now), `voice` (microphone and model paths are per computer, but its language and commands are personal), `hfToken` (downloads shared models, but is an account), `language`, `automationsPaused`, `autoResumeOnInternetRestore`, `notices`, `billingNotifications`/`billingNoticesTold`, `claudePlanFeaturesApproved` and the setup answers (`userName`, `uses`, `workProfile`, `firstTimeAI`), all placed in the profile.

### The storage seam

`[implemented 2026-12-09, flat layout only: nothing moves on disk]` `crates/nekkod/src/profiles/` holds `ProfileScope { id, dir }` and `MachineDir`. `nekkod` builds one of each at start and opens every store from one or the other: the per-profile stores (`SessionStore`, `Settings`, `Accounts`, Nekko Cloud, `Computers`, messaging, watches, sandboxes, the workspace's notes, skills, comments and designs, audit, the harness folder, the turns' pictures and tool root) from the scope; the machine ones (the model library and engine, voice, the catalog cache, `Machine`, runners, remote access, the desktop's relay and network visibility, the resource queue, simulators, logs, `run/`) from `MachineDir`. `Ctx` carries both, so a route takes its folder from there instead of re-deriving it. `ProfileScope::join` and `MachineDir::join` refuse, in debug builds, a name the manifest does not list at their level.

For now exactly one scope exists, with no id, and its folder is the data folder itself (the flat layout), so every path is byte-for-byte what it was; that matters because the keystore namespace is a hash of the folder's path. `node scripts/check-data-dir-joins.mjs` (CI, the `scope` job) fails on a `data_dir.join(` in `crates/` outside the profiles module and a short allowlist, each entry limited to the names it joins and checked against the manifest.

Classified on purpose, against a first reading of the table above:

- **Nekko Cloud sign-in and connected computers** (`cloud/`, `computers/`, `computers.json`, `computers-secrets.json`) are per profile, as decision 0131 says, even though they used to sit beside the device keys.
- **`security.json`** (the phone step-up second factor: passkeys and TOTP for guarded calls from a paired phone) is machine level, with remote access and paired phones, which are this computer's.
- **`resource-queue.json`** and **`simulators.json`** are machine level: one GPU and one set of simulators serve every profile, though their entries name chats.
- **`vaizer.json`** and **`benchmarks.json`** (cached public catalogs) are per profile, beside the screens that read them; they hold no content.

Not yet routed: Remote access writes a phone's attachments beside `remote.json`, which is a profile's content at the machine level; the migration PR has to point it at the scope.

**The registry and routing.** `[implemented 2026-12-09, flat layout only: one store set shared by every profile until the migration]` `Profiles` (`crates/nekkod/src/profiles/registry.rs`) knows the profile list (from settings: `profiles` and `activeProfileId`, the implicit `p_personal` when none is listed; a chat with no or an unknown `profileId` is the first profile's, as the renderer reads it) and holds each profile's `ProfileStores` (scope, chats, pending changes, settings, command logs, watches). In the flat layout every profile id maps to the same set. `Ctx` has no store of its own any more: a route acting on a chat reaches its stores through `Profiles::stores_of(chat)` or `Profiles::locate(chat) -> (profile, stores)`; what the user asks of the app outside a chat (a new top-level chat, an import, Settings > Storage, Logs and Skills) goes to the active profile; a sub-agent is made in its parent's profile. What has to see every profile iterates `Profiles::each()` explicitly: the mixed wall's chat list and the other listing channels (merged, newest first), a restart's recovery and sweeps, worktree ownership, the wipe and the shutdown flush.

**Settings and turns by the chat's profile.** `[implemented 2026-12-09, flat layout only: every profile still reads the one settings.json]` A service acting for a chat reads that chat's profile's settings (`settings::of_chat`, or `settings::current_for(profile)`): admission, compaction, sandboxes, sub-agents (`spawn_agent`, `delegation_targets`), the side question, the privacy preview, the context preview and a sub-agent's creation. So do the channels a turn calls back into, which carry the chat: `claude:capability` (the turn passes its provider, or `sessionId` third), the Claude Code auth read before a turn (its status is kept per provider id and Claude Code account, not per id alone), `watch:prInfo` (the GitHub token), `media:cloud*` (`sessionId` in the request: the OpenRouter provider and key that pay) and `spec:build`. `settings::current` is the active profile's, for the screens (Settings, Connectors, the Git panel, Storage, Logs). Each turn finds its chat's store set once when it starts and runs on it: its tool root (`app_data_root`), audit trail, pictures, memory, pending changes, command log, watches, usage and hooks are that profile's, and nothing in a turn reads a daemon-wide data folder. The services that follow this computer's own settings for the whole run (the network switch, crash reports, keep-awake, the engine) read the first profile's until `settings.json` splits in two; the Model Server provider is added to every profile's list. The file tools' deny set (layer 2) is not wired here yet.

### Migration

At first start on the new version, under the existing data-folder lock, the daemon creates `profiles/<id>/` for a profile named Personal and moves the per-profile files into it. The move is journaled in `profiles-migration.json` (not `migration.json`, which the data-folder move in `packages/profile` already uses) and resumes after a crash; a rename within one volume, so no copy and no extra disk. Secrets are re-keyed lazily: a legacy name is read once, written under the profile's namespace, verified, then removed, the same order [decision 0051](../../docs/decisions/0051-one-macos-keychain-item-per-profile.md) uses (see [Vault namespaces](#vault-namespaces)). An older build opening a migrated folder refuses to start instead of showing an empty app. `[layout guard implemented 2026-12-09, unit-tested; no layout past 1 exists yet]` `<data>/layout.json` holds `{ "version": N }`: the flat layout is 1, a missing file means 1 and is written, and `nekkod` exits with code 4 on a newer version or a file it cannot read, which the desktop app (a dialog, then quit), the CLI and the Local Web UI turn into "This data folder was set up by a newer version of Nekko Agent. Update the app to open it."; the migration writes 2, and the guard has to ship in a release before it.

### Vault namespaces

`[implemented in nekko-vault 2026-12-09 (ProfileVault, delete_profile_namespace), unit-tested with fake, file and consolidated-Keychain stores and once against the real Windows Credential Manager; not yet wired into nekkod, so every profile still shares one set of secrets]`

- A profile's secrets are items named `<profileId>.<name>` inside the keystore the data folder already uses: one item per secret in the Windows Credential Manager, the data folder's one Keychain item on macOS, the 0600 file elsewhere. Not a keystore service or Keychain item per profile, which on macOS would mean one more consent dialog per profile.
- Names never collide: a profile id is `p_` and letters, digits, `_` or `-` with no `.`, so `<profileId>.` is a prefix no other profile's names share, and no name from before profiles starts with `p_`.
- Only the profile the migration made (Personal) sees the secrets from before profiles. It adopts each one the first time it reads it: read the old name, write the new one, read it back, and only then remove the old item. Any failure keeps the old item and still returns its value. Saving or deleting a secret in that profile also removes its old item, so a deleted key cannot come back. Other profiles never see old items.
- Deleting a profile removes every item in its namespace from each of the data folder's vaults (long values' pieces included) and leaves other profiles' and old items alone. On macOS that is one Keychain change per vault.

### Enforcement, outermost first

1. **Scope by construction.** A `ProfileScope` is the only way to reach a per-profile store. The daemon builds one set of stores per profile (`SessionStore`, `Settings`, `Accounts`, memory, tasks, workflows, watches) from the scope's own folder, where today it builds one set from `data_dir` (`crates/nekkod/src/main.rs`). No store takes a raw path from a request. Every IPC and HTTP route resolves the caller's profile first; a chat id from another profile is "not found", indistinguishable from a chat that never existed. A lint fails CI on `data_dir.join(` outside the scope module and the machine-level allowlist.
2. **Tool roots.** `ToolContext` (`crates/nekko-tools/src/context.rs`) carries the scope. `app_data_root` becomes the profile's folder. `assert_in_jail` (`crates/nekko-tools/src/sandbox.rs`) gains a deny set that is checked before everything else and in every sandbox mode, including Off and Ask everything: the `profiles/` tree outside this profile, the machine-level secrets fallback file, and every folder that belongs only to other profiles. A denied path cannot be approved: the approver is never asked, because approval in this profile must not grant another profile's content. Resolution reuses the existing symlink-resolved recheck and adds Windows cases (junctions, 8.3 names, `\\?\` and UNC forms, case folding). `[deny set implemented in nekko-tools 2026-12-09, not yet wired to real profiles: ToolContext.deny is empty in every turn until the daemon fills it from the profile scope]` What exists: `DenySet` (`crates/nekko-tools/src/deny.rs`) is checked first in `assert_in_jail`, `assert_readable` and `assert_writable`, and a hit is `Blocked::Denied`, which `exec::execute` and `gate_folders` never turn into a prompt. A path is compared as written, where it really is (links and junctions followed, the nearest existing ancestor for a write target), with 8.3 names expanded, without `\\?\`, `\\.\` or `\??\` prefixes, case-folded on Windows and macOS, and by file identity (volume and file index, or device and inode), which also catches a loopback share such as `\\localhost\C$` and Linux bind mounts. `glob`, `grep` and `list_dir` prune denied entries, so a chat whose folder is home never lists another profile's folder inside it. The model reads "Could not read `<path>`: it is outside what this chat may use."; the root and its owner travel in `Blocked::Denied`'s `hit` for the UI row, which is not built yet (today the tool result carries only the message).
3. **Shell and processes.** `bash` and `start_process` run as the OS user, so the file-tool jail does not contain them. Three measures, in this order of delivery:
   - A guardrail that cannot be turned off or approved: a command whose arguments or working directory resolve into the deny set is refused before it runs. This is a check on the command text and is best effort. `[partly implemented in nekko-tools 2026-12-09 with the deny set, same wiring caveat: bash and start_process refuse, in every mode including No restrictions, a command whose working directory, absolute, `~` or `..` paths, or delete targets (relative ones too, and a recursive or wildcard delete of a folder that holds a denied path) hit the deny set. Relative paths other than delete targets are not judged yet.]`
   - The process environment and working directory come from the scope: no other profile's tokens, config directories or paths in the environment. `[environment implemented in nekko-tools 2026-12-10, unit- and process-tested; the profile's harness folder is not filled yet: ToolContext.harness_dir is None in every turn until the daemon sets it from the profile scope]` Every process a chat starts (`bash`, `start_process`, workflow shell steps, Claude Code and the agent apps such as Codex) gets the daemon's environment without any `NEKKO_*` or `NEKKOD_*` variable (`crates/nekko-tools/src/procenv.rs`): the relay access key of a cloud machine, an API server `NEKKO_TOKEN`, the data folder's path, dev and test switches. What the app passes on purpose (the chat id, a hook's event, a chat's secrets) is set after the scrub. The user's own variables pass as before. A profile other than the first gets `CLAUDE_CONFIG_DIR` and `CODEX_HOME` under `profiles/<id>/harness/` (`claude`, `codex`); the first keeps `~/.claude` and `~/.codex`. Not covered yet: hooks (the user's own commands), MCP servers (layer 5), and the daemon-launched harness CLIs' harness folder (they take the scrub only).
   - An OS sandbox for agent commands that makes the deny set unreadable to the process tree: Seatbelt on macOS, Landlock on Linux, a restricted token with deny entries on Windows. Nekko Cloud machines already run tools in a per-user jail ([decision 0017](../../docs/decisions/0017-nekko-cloud-machines-run-tools-in-a-per-user-jail.md)); the profile becomes part of that jail's identity.
4. **Sealed at rest.** Each profile's chats, notes and settings are encrypted on disk with a key held in that profile's vault namespace. A shell command that reads another profile's folder directly gets ciphertext. This closes the gap in layer 3 for app data on every OS without waiting for the sandbox. It does not protect another profile's own folders and repositories, which are ordinary files; only the sandbox does. Built now, with its limits stated below (Philip, 2026-12-09). `[primitive implemented 2026-12-09 in crates/nekko-seal, unit-tested; not wired into any store yet, so nothing is sealed on disk today]` The design:
   - **The key.** One random 256-bit data key per profile, made on first use and kept in the profile's vault namespace under `seal.data-key`. The daemon opens it once per profile under the data-folder lock (two creators racing would each make a key). Key material is wiped from memory after use, including the AES key schedule. A key that is gone is an error that says so ("this profile's data key is missing"), never garbage: each sealed file carries an 8-byte key id, so a file sealed under another key reads as "sealed with a different data key", told apart from a damaged file. A vault item that is not a key is never overwritten, since that would orphan every file sealed with it.
   - **The file format, version 1.** A 45-byte header (magic `89 4E 4B 53`, a version byte, the key id, a random 32-byte salt), then the plaintext in 64 KiB chunks, each AES-256-GCM with its 16-byte tag (the AEAD `nekko-sync` already uses, so no new crypto crate). Every write derives its own file key with HKDF-SHA256 from the data key, the salt and the file's path relative to the profile folder, so a sealed file swapped in from another path does not open. Each chunk's nonce is its index and a final-chunk flag, and its associated data is the header, so chunks cannot be reordered, dropped, cut at a boundary or appended to. Files are written single-pass and streamed, through a temp file renamed over the old one (owner-only on Unix, flushed to disk), so a failed write leaves the old file.
   - **Plain files still read.** `0x89` never starts a UTF-8 text file, so a file without the magic is one written before sealing and is passed through as it is. This lets the migration seal a profile file by file. Once a profile is fully sealed, its stores should read strictly and refuse plain files, so nothing can plant a plain file in its place.
   - **What stays plain.** Files that another process reads or writes directly: `profiles.json`, `layout.json`, `nekkod.lock`, `cli-link.json`, the machine `settings.json` (the desktop tray reads it while the daemon is stopped), the desktop app's `window-state.json`, `display-windows.json`, `desktop/` and `monitor/`, logs, `run/`, `engine/`, `models/`, `github-review-replay.json` (the Local Web UI), the per-chat `harness/*.mcp.json` that Claude Code reads, and git worktrees and sandboxes. Node scripts that rewrite profile files (`repair-profile`, the legacy-profile import) move into the daemon before the files they touch are sealed.
   - **Limits, per OS.** The key is only as private as the vault that holds it, and every vault here belongs to the same OS user as the agent's shell. **Windows:** a Credential Manager item, which any process running as the same user can read without a prompt, so a shell command that knows where to look can fetch the key and decrypt. **Linux:** a 0600 file in the data folder (`nekko-vault` does not use the Secret Service, which needs a desktop session), which any same-user process can read. **macOS:** a Keychain item, which prompts when an app other than Nekko Agent asks for it, so a shell command cannot read the key silently. On Windows and Linux, sealing therefore stops casual and accidental reads (a `grep` or `cat` across the data folder, an indexer, a backup) and a model that does not go after the key, not a determined same-user process; the OS sandbox (layer 3) is what closes that. Sealing never covers a profile's own folders and repositories, which stay ordinary files.
5. **Separate processes and sign-ins.** MCP servers and connector clients are keyed by `(profile, server)` and never shared, since a server holds state and credentials. The in-app browser uses the partition `persist:profile-<id>`. Claude Code and Codex get a config directory under the profile.
6. **Context assembly.** Memory, skills, prompts, chat search, recent chats, the workspace index and embeddings are all built from the scope. The engine's saved prompt state (KV slots on disk and in memory) is tagged with the profile and is never restored for another one.
7. **Callers from outside.** The CLI and the app's own MCP and API server authenticate with a token bound to one profile (`nekko-agent --profile <name>`; the default is the profile the user last used). A token cannot name a different profile.

### Sync and phones

The account record lists profiles. Each profile's chats are sealed under a per-profile key wrapped by the account keyring ([sync encryption](../../docs/SYNC-ENCRYPTION.md)); a device receives a profile's key only when the user allows that profile on it, so a work laptop can hold Work and nothing else. A paired phone's record lists the profiles it may open on each computer; a request for another is refused by the computer, not hidden by the phone.

**The phone protocol** `[implemented 2026-12-10 (#3740; phones #3680, #3681): the computer's side tested in crates/nekko-remote and nekkod; the iPhone and Android protocol models decode it, tested in CI only; no phone screen uses it yet]`. Held to one fixture, `crates/nekko-remote/tests/golden/phone-profiles.json`, which the iPhone and Android protocol tests read from their own copies (a Rust test keeps the copies the same file).

- **The list.** With Experimental profiles on and more than one profile, a phone's `settings:get` (and `settings:update`'s reply) adds `profiles`, each one's `id`, `name`, `color` (a preset index or `#rrggbb`) and `icon` (`{ kind: 'cat', id }` or `{ kind: 'image', dataUrl }`, a picture over 128 KB left out), and `activeProfileId` (unset or unknown is the first). Otherwise neither key is sent. A profile without an id or name is left out, and a bad colour or icon is dropped, so the phone draws the default.
- **The chats.** `sessions:summaries` carries each chat's `profileId` as stored. A chat with none, or naming a profile that is gone, belongs to the first profile; the phone resolves that as the desktop does.
- **A new chat.** `session:create` may name a profile, `[workspaceId, { profileId }]`. The computer makes the chat there when it is one of its profiles, else in the active one; a sub-agent always takes its parent's.
- **Old and new together.** An older phone ignores the new keys (both apps decode by hand and skip what they do not know). An older computer sends neither key, which a new phone reads as one profile, and ignores a `profileId` in `session:create`, so the chat lands in its active profile.
- **Not yet.** The list is every profile on the computer: which profiles a given phone may open, and refusing the rest on the computer, come with isolation (slice 3). The switcher sheets on iOS and Android are their own changes, shipped together.

### Proof

- **Canary suite.** Seed profile B with a marked string in every store (chat text, a note, a setting, a token, a file in its folder, a task, an MCP result, a browser cookie). From profile A, drive every tool, every IPC and HTTP route, context assembly, search and a full agent turn. Fail if a marker appears in any reply, prompt sent to a model, log, or file A can read. A new store or tool that is not covered fails the suite's own inventory check.
- **Path property tests** for the deny set on each OS. `[first set in crates/nekko-tools/tests/deny_set.rs: every chat mode and sandbox mode, "Allow all this session" and a prior grant refuse without asking; nested denied folders pruned from glob, grep and list_dir; Windows case, `\\?\`, `\\.\`, 8.3, trailing dot, `::$INDEX_ALLOCATION`, `\\localhost\C$`, junctions and symlinks; symlinks on Unix; macOS case]`
- **Migration tests** from a recorded pre-profiles data folder, including an interrupted move.

## Acceptance criteria

- [ ] With two profiles, no note, setting, folder, connector, token, task or search result from one appears in the other's screens. Chats from other profiles appear only on the wall and in the agent panel, each marked with its profile, and the profile view can hide them.
- [ ] The profile mark sits right above Send feedback; the switcher window switches in one click, or a digit with the window open, and its editor sets the name, a cat icon or uploaded picture, and the colour.
- [ ] Each profile signs in to its own Nekko Cloud account, and its computers are only that account's.
- [ ] The canary suite passes on Windows, macOS and Linux and runs in `gate`.
- [ ] A file tool call into another profile's folder or data is refused in every sandbox mode and never raises an approval.
- [ ] A refusal shown to the model carries no other profile's name, id or existence.
- [ ] Agents, scheduled runs and workflows continue under their own profile after a switch, and their approvals wait there.
- [ ] MCP servers and connectors start once per profile with that profile's credentials.
- [ ] An existing install opens as one profile, Personal, with every chat and setting where it was.
- [ ] Deleting a profile removes its folder, its vault namespace, its browser partition and its server processes.
- [ ] iOS and Android show the same switcher and open only the profiles the computer allows them.

## Known limits, to state wherever the feature is described

- Until the OS sandbox lands, a shell command can still read **another profile's folders and repositories** if it guesses their path: they are ordinary files owned by the same OS user. App data (chats, notes, settings, tokens) is covered earlier by encryption at rest: on macOS a shell command cannot read the key without a Keychain prompt; on Windows and Linux it stops casual reads only, since any same-user process can read the key from the vault (layer 4).
- Claude Code and Codex run their own tools as the OS user. Their history and sign-in are per profile; their file access is bounded by their own permission system, not ours.
- A folder the user adds to two profiles is shared by choice.
- Profiles do not hide anything from a person using the unlocked computer.

Marketing copy must not claim more than the layers that have shipped. "Models in one profile cannot see another profile's chats, notes, settings or connectors" is true after phases 1 and 2. "Cannot read its folders" is true for the file tools after phase 1 and for shell commands only after phase 3.

## Delivery

Four slices ([decision 0131](../../docs/decisions/0131-profiles-own-their-cloud-sign-in-and-share-the-wall.md)), each with its own issue under #2498, behind Settings > Developer > Experimental until slice 3:

1. **Profiles, switcher and tagging.** `[implemented 2026-11-30 behind Experimental; engine tagging unit-tested, the rail, switcher, editor and Settings > Profiles checked in the hidden full-app fixture; not yet run against a live engine]` Deleting a profile moves its chats to the first remaining one rather than deleting them, until isolation gives a profile its own folder. The profile list, icon (cats and uploads) and colour, the rail switcher and its window, the editor, Settings > Profiles, `profileId` on chats (new chats take the active profile; sub-agents and forks inherit), Move to profile.
2. **Mixed wall.** The profile mark on wall windows and agent cards; the All / Grouped / one-profile view. `[agent cards implemented 2026-12-01: the chat's profile mark leads the card's second line, before the computer (spec/agents/project-avatars-on-agent-rows.md); wall windows, the colour edge, the View menu's Profiles row, new agents following a one-profile view and the panel's Group by Profile implemented 2026-12-09; view logic unit-tested and checked in the hidden full-app fixture; not yet run against a live engine]`
3. **Isolation.** `[the storage seam implemented 2026-12-09, flat layout only; see The storage seam]` 0078's phases 1 to 3: scope and storage, migration to `profiles/<id>/`, per-profile settings and permissions, the deny set, the shell guardrail, per-profile processes and the browser partition, encryption at rest, the canary suite, the OS sandbox. The first slice that can be announced.
4. **Nekko Cloud and computers per profile, sync and phones.** A sign-in per profile, computers and runners from that account, per-profile sync keys, and the switchers on iOS and Android. `[phone protocol implemented 2026-12-10: the profile list and a chat's profile reach a paired phone, and a phone can make a chat in a named profile (see Sync and phones); the switchers, per-phone allowed profiles, Cloud sign-in and sync keys planned]`
5. **Profile lock** (passcode or biometric), if wanted.
