---
status: accepted
date: 2026-12-09
---

# 0164. Developer tools are a Settings page, in every build

## Context

Issue #4404 asks for a place to replay setup, flip feature flags and reach hard-to-reach states. Three designs were mocked: (A) a Settings > Developer page, (B) a title bar popover, (C) a docked drawer with tabs. B, in `npm run dev` only, was chosen first (2026-12-08). On 2026-12-09 the team chose A instead and asked for it in every build, releases included.

## Decision

- **A, a Settings > Developer page**, last in the Settings rail, for everyone in every build. No dev-server gate, no switch to show it.
- **One page for developer settings.** It holds Setup (replay from a page, reset), the Experimental flags (the existing `EXPERIMENTAL_FLAGS` registry), Open a state, and the switches that were under System > Developer. System no longer has a Developer or Experimental section, so there is one flag list, not two.
- **A title bar pill only while a state is open.** Open a state takes you off the page, so the pill ("Simulating First chat · Restore") is the way back. Changed flags get no pill: anyone who turned on Memory or Profiles would see it for good.
- **Open a state and its pill come second.** The first layer ships Setup, Experimental and the switches; Open a state and the pill are planned, not built.
- **No shortcut.** ⇧⌘D opened the popover; over setup, Settings is covered anyway.

## Consequences

- Anyone can replay or reset setup, and, once Open a state lands, open the first-chat or first-model screens. Each writes only local settings or window state, as Settings already does, and Reset has Undo.
- Docs and specs that said Settings > System > Developer or Settings > Experimental now say Settings > Developer.
- States go in one by one, each where a single read point can fake it; the rest wait for #4453.
