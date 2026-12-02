---
status: accepted
date: 2026-11-30
---

# 0131. Each profile has its own Nekko Cloud sign-in and computers, and agents from every profile share the wall

## Context

[Decision 0078](0078-profiles-are-a-scope-below-the-data-folder.md) designed profiles as a scope below the data folder, with one Nekko account owning every profile and the whole window switching between profiles. Nothing was built. On 2026-11-29 Philip revised the design:

- The profile control sits in the rail **right above** Send feedback, and opens a rich window for fast switching and customizing.
- A profile has an **icon** (simple cats, or a picture the user uploads) and a **colour**, not a coloured square with an initial.
- People run personal and work agents at the same time. Agents from different profiles can sit **side by side on the wall**, with a view option that groups or filters the wall by profile.
- **Nekko Cloud and connected computers are separate per profile**, like permissions and settings. A work profile signs in to the work account.

## Options considered

1. **Keep 0078 as written**: the whole window switches, and one account owns every profile. This is the simplest way to keep content apart on screen, but it does not match how people work, and a work account and a personal account cannot both be signed in.
2. **A window per profile**, like browser profiles. The separation is clean, but this means multi-window work in the desktop app and nothing at all for the Local Web UI.
3. **A mixed wall with a per-profile Cloud sign-in.** Every chat carries its profile. The wall shows any mix of profiles, and a view option groups or filters them. The rail's profile is the *active* profile: new chats go there, and it decides which settings screen you see. Each profile signs in to its own Nekko account (or none), and its computers, runners and phones come from that account.

## Decision

Option 3. It supersedes these parts of 0078: the whole-window switch, "one account owns every profile", and the switcher sitting under Send feedback. Everything else in 0078 still stands: the `profiles/<id>/` storage, `ProfileScope`, the deny set, the separate processes and context assembly.

Delivery is in slices behind the **Experimental** setting. Nothing is announced until the isolation slice lands, so the app never claims a boundary it does not enforce:

1. Profiles with their icon and colour, the rail switcher and its window, and each chat tagged with a profile (`profileId`; sub-agents and forks inherit it, and a new chat takes the active profile).
2. The mixed wall: a profile mark on each window, and an All / Grouped / one-profile view.
3. Isolation: per-profile settings, permissions, stores and tool roots (0078's phases 1 to 3).
4. Per-profile Nekko Cloud sign-in, computers and sync.

The built-in icons are 18 single-colour cat faces from MIT, ISC and Apache-2.0 icon sets, tinted with the profile's colour (credited in ASSETS.md). An uploaded picture is cropped to a square, resized to 160 px and stored with the profile.

## Consequences

- Until slice 3 lands, a profile organizes chats but does not isolate them: models in one profile can still reach another profile's folders and settings. The spec and the Experimental label say so.
- Until slice 3, the profile list lives in `settings.json` (`profiles`, `activeProfileId`), and an uploaded picture is a data URL inside it (about 10 KB). Slice 3 moves the list to the machine-level `profiles.json`, as 0078 says.
- A chat with no `profileId` belongs to the first profile, so existing chats need no migration in slice 1.
- Per-profile Cloud sign-in means one computer can be linked to two Nekko accounts. The account APIs, sync keys and relay rooms are keyed by profile in slice 4.
