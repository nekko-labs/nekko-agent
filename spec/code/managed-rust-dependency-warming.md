---
title: "Managed Rust dependency warming"
area: code
---

# Managed Rust dependency warming

A person preparing a trusted Rust project should be able to approve local compilation before they need it, without sharing writable build directories or affecting ordinary chats. Choosing **Reuse within this project** does not authorize a build. Private worktrees, legacy checkouts, and separate security domains cannot use this pilot. A repository group is not a security domain.

## Acceptance criteria

- Nothing starts on checkout, restore, startup, retry, or because a Cargo manifest exists. An explicit local approval binds a recipe and separately authorizes compilation, cache reuse, and prewarming as applicable. A changed revision, scope, or approval ends the job.
- Prewarming runs only while idle and yields to foreground work. The daemon admits at most one pilot job at a time. Concurrent requests cannot start duplicate work or queue another job. Cancellation ends the compiler and cache-server groups and discards the job's writable outputs.
- The pilot compiles tests without running them, downloading sources, loading host credentials, using a remote cache, or running build scripts or procedural macros. Existing Cargo configuration that would change the recipe is unsupported. No host fallback.
- Only eligible compiler artifacts may be reused in an opted-in scope. Project membership, trust, toolchain and source context are checked independently of display names. Targets, generated files and incremental state are never shared. Opting out does not set a global wrapper or change ordinary Rust builds.

## Status

**Implemented for internal verification, off by default:** the authenticated local dependency pilot can start the fixed macOS runner only for an operator-pinned trusted revision, a confirmed `warmRust` action, and an independently configured local sccache. It holds a clean revision export, does not install Cargo sources, and removes scratch output after the worker exits. It does not set a wrapper on ordinary builds, or accept arbitrary commands. Linux, Windows, hosted and separate security-domain routes remain disabled.

**Verified on Apple Silicon macOS 27.2.1:** two confirmed `warmRust` requests compiled a local two-crate fixture with the previously tested sccache 0.23.0. The live checkout was left without a target directory and its saved setup stayed pending. The repeat produced a new cache artifact, not evidence of a cache hit. Representative cache hits, foreground contention under load, and a repeat-edit or time-to-first-passing-test benefit remain unverified. See [the internal operator contract](../../docs/build-storage.md#internal-dependency-pilot-requests).
