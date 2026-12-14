---
status: accepted
date: 2026-12-14
---

# 0182. Expand Code and Extras in the rail

## Context

[0180](0180-rail-groups-slide-out-and-a-chat-swipes-in-two-stages.md) used a side panel to avoid a choppy expansion. It covers the work beside the rail and makes people reopen a group each time they switch pages (#4833).

## Decision

Keep [each group's pages](../../spec/desktop/rail-code-and-more-groups.md) under its heading. Expand one block rather than animating individual rows. This supersedes only the desktop flyout in 0180, not phone gestures, names or ordering.

## Consequences

Both groups can stay open without pinning the wide rail. Short windows scroll the destinations. No new preference or migration is needed.
