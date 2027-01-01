---
title: "Managed dependency preparation"
area: code
---

# Managed dependency preparation

When a saved repository group uses a managed worktree, a user can ask the agent to read code without running the saved setup command. Setup belongs to the checkout, not to the act of opening a chat, restoring a branch, or including a package manifest. Existing legacy checkouts keep their previous behavior and cache locations.

In the internal macOS daemon pilot, the person reviews the saved commands, then asks to run them. Commands run in saved folder order and stop on cancellation or failure. Equivalent requests for the same checkout do not start duplicate processes. Read-only work can continue without preparation. A tool command that declares it needs the saved setup stops until setup succeeds. Success records the reviewed recipe for the current checkout and commit in this daemon, not verified installed artifacts. A restart or new checkout needs fresh confirmation; a failed setup can leave partial files for the user to inspect before retrying.

Repository groups organize work; they are not separate security domains. Managed built-in shell and background process tools use clean private npm, pnpm, uv, pip and Cargo caches, private install/build paths, and an offline shell. Existing approvals still apply. Ordinary managed commands do not receive registry credentials, enable lifecycle scripts, use a compiler cache server, download tools, import host caches, or fall back to a host process when the managed shell cannot start. Local tools must already be installed. Cold offline misses stop; there is no automatic retry with network access.

## Desktop controls

- **Dependencies** in the chat header is for a local, daemon-managed worktree in the active profile. Ordinary checkouts, incognito, and remote chats do not offer it. A restored checkout may need to be opened by a read-only project tool first. Every folder in a managed chat must belong to the same saved repository project. If that project spans several managed checkouts, choose one; folders in the same checkout share one ordered recipe.
- The panel shows the exact saved commands and working directories returned by the daemon. **Run saved setup** confirms that recipe for this profile, chat, and selected workspace only. Loading the panel, opening a chat, checkout, restore, and failure never run it. **Cancel setup** is available while the daemon reports a run; failure or cancellation may leave partial files. If the recipe changes, review it again before running. Changing the authorized scope or switching profiles cancels a running setup and invalidates the prior review. A chat cannot move profiles while dependency work is running. Completion is not artifact verification.
- **Manage cache** reports logical bytes and the cache budget for the selected checkout's authorized cache scope. Changing the budget and clearing idle entries each need explicit confirmation. Saving a lower budget can evict idle entries; neither action removes active entries or worktree files. Clearing is not reversible, does not touch active caches or worktree files, and does not promise that the same number of physical bytes is reclaimed.
- **Experimental project reuse** is off for private worktrees. In a trusted project with reuse requested, only daemon-eligible snapshot restore, snapshot seed, or Rust warming are offered; a person must confirm each action against its own recipe. Verified pilots can be slower than private setup. Nothing starts automatically or falls back to the host. A project group is not a security domain.

**Status:** Desktop controls implemented for daemon setup, storage and pilot contracts; not shipped. External agents and interactive terminals are not supported; cross-platform eligibility and performance have not been established.

### Opt-in project reuse and cache storage

The macOS daemon can reuse verified npm package tarballs when the person explicitly selected **Reuse within this project** for a trusted repository group. The pilot requires a clean, non-stacked checkout at the saved source branch tip, a committed npm v3 lockfile for a single root package, and SHA-512-pinned tarballs from the public npm registry. Dirty, detached, unsupported or unverified inputs do not read or publish project cache entries. Reuse is scoped to the local OS user, profile, project, canonical repository, trusted revision and registry context. Private worktrees cannot read or contribute to the project cache. A repository group still is not a security domain. See [decision 0197](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0197-separate-project-organization-from-enforced-isolation.md).

Only a successful, explicitly approved setup can publish, and only if the daemon verifies all required tarball bytes against the committed lockfile. A cold checkout needs already available offline inputs, for example explicitly prepared local tarballs; neither opting in nor a cache miss allows a download. The daemon leases the owned cache while it copies verified bytes. Package managers and their descendants see only independent checkout-local copies; installs, lifecycle policy, npm metadata and the other managers' caches stay private. A warm entry does not itself run setup or mark a checkout ready.

The daemon reports logical bytes and a persistent budget for owned project cache entries. Changing the budget or clearing idle entries requires confirmation. Budget and disk reserve control publication; cleanup only removes idle owned entries, never actively leased entries, worktree files or checkout-local copies. Private worktree caches are not metered or removed by these project controls.

Not supported: project reuse for pnpm, Python or Cargo, private registries, on-demand downloads or automatic prewarming, external agent and interactive terminal launch support, and an enforced separate security domain. Cross-platform eligibility and any performance benefit remain unverified.

## Internal opt-in experiments

The local daemon can offer separate snapshot seed, snapshot restore, and Rust warming actions for a validated, operator-pinned revision in a trusted same-project group. These actions are off by default. A local request can read the current recipe identifier and eligible options without writing or launching a package manager. To start work, the person must confirm one exact option and the current recipe. An opt-in to reuse does not approve any of the three actions. Private, legacy, remote, restored follow-up, and separate-domain checkouts do not qualify. A changed recipe, revision, membership, isolation capability, or scope stops the action. The same dependency preparation route can cancel it; foreground work preempts it.

A seed comes from a bounded clean commit export, not the live checkout, and runs locked and offline without lifecycle scripts. A verified restore activates a checkout-local `node_modules` only at an empty target. A snapshot miss does not run an install, and a hit does not mark saved setup ready. See [the internal operator contract](../../docs/build-storage.md#internal-dependency-pilot-requests).

**Implemented for internal verification, off by default:** the local request path, clean export, temporary storage reservation, scoped cache managers, and foreground/cancel hooks. No cross-project reuse, private registries, hosted routes, download, configured lifecycle execution, aggregate storage/cleanup surface, external agent or interactive terminal launch support, or separate security-domain claim. Cross-platform eligibility, native package readiness, and end-to-end performance are unverified.

**Verified on Apple Silicon macOS 27.2.1:** a confirmed live seed and restore passed through the local daemon with installed npm 11 and an empty offline cache. The synthetic fixture restored a local npm workspace link and kept lifecycle scripts and the saved setup command from running. This does not verify native package readiness, public tarball provisioning through this route, or a performance benefit.
