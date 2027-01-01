---
title: "Repository projects and separation"
area: code
---

# Repository projects and separation

A profile can organize its saved folders into projects without changing its sign-ins, preferences, permissions or connected computers. A repository group is not a security boundary, and existing folders and worktrees are not moved, made isolated or opted into dependency sharing.

## Project setup

- **Settings > Git > Repository projects > New project** asks **How should this project be separated?** No choice is preselected.
- **Group repositories** organizes the chosen saved folders in the active profile. It does not grant new access or prevent tools and code from reaching files they can already access. Name the project and select one or more saved folders not already in a project. Before creating a group, acknowledge that new chats using those folders currently require a local macOS worktree and the built-in tools. External agents and interactive terminals are not supported, and grouping mixed managed and legacy folders into one chat is not supported. Cancel and leave folders ungrouped if you still need a different route. Existing checkouts stay as they are; Settings cannot edit or remove a group yet. A removed or reassigned folder loses its old membership; a different folder cannot inherit it by taking the same ID.
- **Separate security domain** would separate code, credentials and activity. Setup and builds can be slower and use more storage. No computer and tool combination currently enforces that project-wide boundary. Setup explains that this choice is unavailable and the daemon rejects it even if requested directly. It does not substitute a group. A future implementation must stop when enforcement is unavailable, not run in a wider scope.
- **Private to each worktree** is the default dependency preference for managed worktrees. Private caches are not a sandbox. **Reuse within this project** requires explicit confirmation that the selected repositories and their package registries are trusted. Untrusted refs, unknown trust and ephemeral work must not reuse project dependencies. The preference does not grant access or enable cache sharing: runtime eligibility and enforcement are separate.

## Acceptance and scope

The project setup labels and the explanation for unavailable isolation are translated in the six bundled non-English languages. The desktop and Local Web UI use the same daemon service. Only those local app surfaces can create records. The daemon checks current-profile membership and the saved paths the person selected, mints an opaque ID and appends one record atomically to its profile settings. Generic settings patches cannot create, change or erase the records. A settings reset keeps project records but revokes membership for the saved folders it clears. A full data wipe still removes projects. A profile awaiting separation from a legacy shared settings layout cannot set up projects until the existing migration completes. Creating projects does not change profile behavior or migrate users into projects.

Implemented: grouped project setup, saved folder membership, persisted dependency preference and denial of unsupported isolation. The [managed dependency pilot](managed-dependency-preparation.md) defines which new chat routes can start with those folders. Separate-domain enforcement, cross-project assistant routing, and project editing and removal are not implemented. This is not a performance claim.
