---
title: "Managed dependency preparation"
area: code
---

# Managed dependency preparation

When a saved repository group uses a managed worktree, a user can ask the agent to read code without running the saved setup command. Setup belongs to the checkout, not to the act of opening a chat, restoring a branch, or including a package manifest. Existing legacy checkouts keep their previous behavior and cache locations.

In the internal macOS daemon pilot, the person reviews the saved commands, then asks to run them. Commands run in saved folder order and stop on cancellation or failure. Equivalent requests for the same checkout do not start duplicate processes. Read-only work can continue without preparation. A tool command that declares it needs the saved setup stops until setup succeeds. Success records the reviewed recipe for the current checkout and commit in this daemon, not verified installed artifacts. A restart or new checkout needs fresh confirmation; a failed setup can leave partial files for the user to inspect before retrying.

Repository groups organize work; they are not separate security domains. Managed built-in shell and background process tools use clean private npm, pnpm, uv, pip and Cargo caches, private install/build paths, and an offline shell. Existing approvals still apply. The pilot does not supply registry credentials, enable lifecycle scripts, use a compiler cache server, download tools, copy existing warm caches, or fall back to a host process when the managed shell cannot start. Local tools must already be installed. Cold offline misses stop; there is no automatic retry with network access.

Not shipped: a setup action in the UI, shared cache writes (including for a group that asks for project reuse), aggregate cache budgets and cleanup, external agent and interactive terminal launch support, and an enforced separate security domain. Package managers can still reject a checkout or command that needs unsupported configuration, a build, or external access. Cross-platform eligibility and performance have not been established.
