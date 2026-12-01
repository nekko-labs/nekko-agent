---
status: accepted
date: 2026-12-01
---

# 0133. A paired phone may list the computer's connected repositories and clone one onto it

## Context

On the desktop and in the Local Web UI, a chat's **Environment** lists the repositories the connected GitHub or GitLab account can reach. Picking one clones it onto the computer, or reuses a copy already there, and adds it to the chat (#2404, #2561). The agent's `ask_user` questions can also offer **connectRepo**, which opens that list.

The iPhone and Android apps can add and remove saved folders (`workspace:addByPath`, `workspace:remove`, proof-checked Change calls), but the phone gate refused `repos:list` and `repos:clone`. So a phone showed connectRepo options as plain answers and had no repository list (#2415).

Cloning from a phone means the computer uses its own connector token, at a phone's request, to download code onto its own drive and widen the folders its agents can reach.

## Options considered

1. **Keep both refused.** Phones stay a step behind the desktop, and a question that offers "Add it from GitHub" does nothing on a phone.
2. **Allow both, with the same classes as folder management.** `repos:list` is read-class, because it only shows names the connected account can already see. `repos:clone` is change-class: Change on, a fresh signed proof each call, and an entry in the device's activity.
3. **Send the token or the clone to the phone.** Rejected: a phone never holds a computer's credentials (decision 0016).

## Decision

Option 2. Davide Ghezzo and Philip Ermish agreed on it on 2026-12-01.

- `repos:list [search?]`: read-class. An optional search of up to 200 characters, without NUL. The reply is the daemon's own: repository names, descriptions, URLs and each provider's error, and never a token.
- `repos:clone [repo, { sessionId }?]`: change-class, proof per call, logged. The gate accepts only `repos:list`'s fields: `provider` (`github` or `gitlab`), `fullName` (at least two plain path segments, with no `.`, `..`, whitespace or backslash), an `https://` `cloneUrl`, and bounded `id`, `webUrl`, `defaultBranch`, `description`, `updatedAt` and boolean `private`. The second argument may only carry `sessionId`. Anything else is refused before dispatch.
- The daemon's checks still apply, whoever asks. The clone address must be the connected provider's https address for that repository, so the token goes to no other host (`crates/nekkod/src/repos.rs`). A copy already on the computer is reused. A sandbox chat keeps a repository that is not here in its sandbox. With no repositories folder chosen yet, the reply is `needsFolder`, and nothing is cloned.
- **Paired computers do not inherit `repos:clone`**, for the same reason they do not get `workspace:addByPath`: a computer signs without a presence check (decision 0040).
- **Choosing the repositories folder stays on the computer.** `settings.repoCloneDir` is not phone-settable. A phone that gets `needsFolder` tells the person to choose it on the computer first.

## Consequences

- Confirming a clone on the phone grants folder access, as adding a folder does. It downloads code onto the computer and starts indexing it. The proof prompt and the activity entry say so.
- A clone can take minutes and use disk space on the computer. The daemon's 15-minute cap applies.
- The phone apps' Environment section and question actions come in their own PRs (#2415). This record covers only the gate.
