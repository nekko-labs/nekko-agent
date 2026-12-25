---
title: "Managed dependency preparation"
area: code
---

# Managed dependency preparation

When a saved repository group uses a managed worktree, a user can ask the agent to read code without running the saved setup command. Setup belongs to the checkout, not to the act of opening a chat, restoring a branch, or including a package manifest. Existing legacy checkouts keep their previous behavior and cache locations.

In the internal macOS daemon pilot, the person reviews the saved commands, then asks to run them. Commands run in saved folder order and stop on cancellation or failure. Equivalent requests for the same checkout do not start duplicate processes. Read-only work can continue without preparation. A tool command that declares it needs the saved setup stops until setup succeeds. Success records the reviewed recipe for the current checkout and commit in this daemon, not verified installed artifacts. A restart or new checkout needs fresh confirmation; a failed setup can leave partial files for the user to inspect before retrying.

Repository groups organize work; they are not separate security domains. Managed built-in shell and background process tools use clean private npm, pnpm, uv, pip and Cargo caches, private install/build paths, and an offline shell. Existing approvals still apply. The pilot does not supply registry credentials, enable lifecycle scripts, use a compiler cache server, download tools, copy existing warm caches, or fall back to a host process when the managed shell cannot start. Local tools must already be installed. Cold offline misses stop; there is no automatic retry with network access.

## Desktop controls

- **Dependencies** in the chat header is for a local, daemon-managed worktree in the active profile. Ordinary checkouts, incognito, and remote chats do not offer it. A restored checkout may need to be opened by a read-only project tool first. If the chat has several managed checkouts, choose one; folders in the same checkout share one ordered recipe.
- The panel shows the exact saved commands and working directories returned by the daemon. **Run saved setup** confirms that recipe for this checkout only. Loading the panel, opening a chat, checkout, restore, and failure never run it. **Cancel setup** is available while the daemon reports a run; failure or cancellation may leave partial files. If the recipe changes, review it again before running. Completion is not artifact verification.
- **Manage cache** reports logical bytes and the cache budget for the selected checkout's authorized cache scope. Changing the budget and clearing idle entries each need explicit confirmation. Clearing is not reversible, does not touch active caches or worktree files, and does not promise that the same number of physical bytes is reclaimed.
- **Experimental project reuse** is off for private worktrees. In a trusted project with reuse requested, only daemon-eligible snapshot restore, snapshot seed, or Rust warming are offered; a person must confirm each action against its own recipe. Verified pilots can be slower than private setup. Nothing starts automatically or falls back to the host. A project group is not a security domain.

**Status:** Desktop controls implemented for daemon setup, storage and pilot contracts; not shipped. Cache and pilot execution require their daemon integration. External agents and interactive terminals are not supported; cross-platform eligibility and performance have not been established.
