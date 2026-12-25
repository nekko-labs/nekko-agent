---
title: "Managed Rust dependency warming"
area: code
---

# Managed Rust dependency warming

A person preparing a trusted Rust project should be able to approve local compilation before they need it, without sharing writable build directories or affecting ordinary chats. Choosing **Reuse within this project** does not authorize a build. Private worktrees, legacy checkouts, and separate security domains cannot use this pilot. A repository group is not a security domain.

## Acceptance criteria

- Nothing starts on checkout, restore, startup, retry, or because a Cargo manifest exists. An explicit local approval binds a recipe and separately authorizes compilation, cache reuse, and prewarming as applicable. A changed revision, scope, or approval ends the job.
- Prewarming runs only while idle and yields to foreground work. The same approved concurrent request shares one job. Other requests are not queued. Cancellation ends the compiler and cache-server groups and discards the job's writable outputs.
- The pilot compiles tests without running them, downloading sources, loading host credentials, using a remote cache, or running build scripts or procedural macros. Existing Cargo configuration that would change the recipe is unsupported. No host fallback.
- Only eligible compiler artifacts may be reused in an opted-in scope. Project membership, trust, toolchain and source context are checked independently of display names. Targets, generated files and incremental state are never shared. Opting out does not set a global wrapper or change ordinary Rust builds.

## Status

**Implemented, not exposed:** an internal macOS daemon runner for a fixed offline recipe and an optional local sccache server. It uses a separately approved immutable source export, rejects custom build scripts and proc macros, and deletes its checkout-specific scratch tree. The runner is not wired to approval, worktree admission, setup, arbitrary foreground Cargo commands, or any app control on its own. The desktop [Dependencies panel](managed-dependency-preparation.md#desktop-controls) only offers this pilot if the daemon reports it eligible and a person separately confirms it. Linux, Windows, hosted and security-domain routes remain disabled.

**Before a pilot:** wire the authenticated approval and export lifetimes, foreground pressure and shutdown hooks, and cache lifecycle/reclamation. Prove correctness and end-to-end benefit on representative projects before enabling. See [the daemon integration contract](../../docs/build-storage.md#internal-managed-rust-compiler-pilot).
