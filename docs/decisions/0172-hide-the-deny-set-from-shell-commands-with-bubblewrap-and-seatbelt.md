---
status: proposed
date: 2026-12-10
---

# 0172. Hide the deny set from shell commands with bubblewrap on Linux and Seatbelt on macOS

## Context

Profiles ([spec](../../spec/platform/profiles.md), [decision 0078](0078-profiles-are-a-scope-below-the-data-folder.md)) give each chat a deny set: other profiles' folders and data, refused by every file tool in every sandbox mode. `bash` and `start_process` run as the OS user, so the deny set only reaches them through a check on the command text, which a script, an interpreter or a path assembled at run time gets past. The spec named Landlock for Linux.

The OS sandbox must hide a few folders (the deny set) from a process tree and leave everything else as it is: a chat's folder can be the home folder that holds another profile's folder, and agent commands use the user's toolchains, caches and config wherever they are.

## Options considered

1. **Landlock (Linux).** In the kernel since 5.13, no setuid helper or user namespace. But it only grants: a ruleset lists what may be reached, and nothing can take a folder back out of a granted one. Hiding `~/work` while allowing `~` means granting every sibling of every ancestor, which breaks on anything created after the command starts and on very wide trees.
2. **bubblewrap (Linux).** Mount namespaces: bind the host as it is, put an empty read-only tmpfs over each denied folder and `/dev/null` over each denied file, and give the command its own PID namespace and `/proc` so `/proc/<pid>/root` of an outside process cannot reach around the mounts. Expresses "everything but these" directly. Needs `bwrap` installed and unprivileged user namespaces (or a setuid `bwrap`), which some distributions turn off (Ubuntu 24.04 restricts them through AppArmor).
3. **Seatbelt (`sandbox-exec`, macOS).** A profile that allows by default and denies `file-read*` and `file-write*` on each denied path. Present on every macOS; `sandbox-exec` is marked deprecated but still ships and is what other agent tools use.
4. **Run commands as another OS user or in a container.** Strong, but the command loses the user's toolchains, credentials and file ownership, which is the point of running agent commands locally.

## Decision

Options 2 and 3, generated per command from the deny set, in `crates/nekko-tools/src/sandbox/os.rs`. Both hide exactly the deny set and leave the rest of the machine as it is, so confinement changes nothing for a chat with an empty deny set and nothing outside other profiles' content for the rest. Where neither can start, commands run under the guardrail alone and the daemon says so once; the spec states the limit.

## Consequences

- Linux users without bubblewrap, or with user namespaces off, are not confined; a Settings row can say so from `confinement_support()`. We do not install bubblewrap.
- A denied root that does not exist when a command starts is not mounted over on Linux (bubblewrap would create it on the host); the guardrail covers it.
- Windows has no equivalent yet (#4592).
- We will know this was wrong if bubblewrap's absence or namespace restrictions leave most Linux users unconfined; Landlock's grant-only model could then cover the common case (a chat folder that does not hold other profiles' folders) as a second path.
